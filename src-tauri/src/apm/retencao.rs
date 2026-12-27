//! Retenção de memória entre rotas.
//!
//! A primeira visita a cada rota vira a linha de base. Voltar à mesma rota
//! deveria devolver a memória a um patamar parecido — se ela ficou muito
//! acima, algo da navegação intermediária não foi liberado (listener sem
//! cleanup, cache sem teto, closure presa num timer). É um sinal para
//! investigar com o heap snapshot do DevTools, não um veredito: o cache do
//! TanStack Query (gcTime 30 min) cresce de propósito nas primeiras
//! navegações, por isso os limiares são folgados.

use std::collections::HashMap;

const MIB: i64 = 1024 * 1024;
pub const LIMIAR_HEAP_JS: i64 = 16 * MIB;
pub const LIMIAR_WEBVIEW: i64 = 64 * MIB;
pub const LIMIAR_RUST: i64 = 32 * MIB;
pub const LIMIAR_NOS_DOM: i64 = 1_500;
/// O app tem ~7 rotas; o teto só impede crescimento sem fim se o front
/// mandar algo inesperado.
const MAX_ROTAS: usize = 32;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Leitura {
    pub heap_js_bytes: Option<u64>,
    pub nos_dom: u32,
    pub rust_bytes: u64,
    pub webview_bytes: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Veredito {
    pub visita: u32,
    pub delta_heap_js: Option<i64>,
    pub delta_nos_dom: i64,
    pub delta_rust: i64,
    pub delta_webview: i64,
    pub retendo: bool,
}

struct LinhaDeBase {
    inicial: Leitura,
    base: Leitura,
    visitas: u32,
}

#[derive(Default)]
pub struct Retencao {
    linhas_de_base: HashMap<String, LinhaDeBase>,
}

impl Retencao {
    /// `None` na primeira visita (a leitura vira a linha de base); nas
    /// seguintes, o quanto cada medida subiu desde a base.
    pub fn avaliar(&mut self, rota: &str, atual: Leitura) -> Option<Veredito> {
        if !self.linhas_de_base.contains_key(rota) {
            if self.linhas_de_base.len() < MAX_ROTAS {
                self.linhas_de_base.insert(rota.to_owned(), LinhaDeBase { inicial: atual, base: atual, visitas: 1 });
            }
            return None;
        }
        let linha = self.linhas_de_base.get_mut(rota)?;
        linha.visitas += 1;
        let delta_heap_js = match (atual.heap_js_bytes, linha.base.heap_js_bytes) {
            (Some(agora), Some(antes)) => Some(delta(agora, antes)),
            _ => None,
        };
        let delta_nos_dom = i64::from(atual.nos_dom) - i64::from(linha.base.nos_dom);
        let delta_rust = delta(atual.rust_bytes, linha.base.rust_bytes);
        let delta_webview = delta(atual.webview_bytes, linha.base.webview_bytes);
        let retendo = delta_heap_js.is_some_and(|d| d > LIMIAR_HEAP_JS)
            || delta_nos_dom > LIMIAR_NOS_DOM
            || delta_rust > LIMIAR_RUST
            || delta_webview > LIMIAR_WEBVIEW;

        if !retendo {
            // Teto na deriva da EMA evita que vazamentos lineares contínuos
            // (<= LIMIAR / 4 por visita) arrastem a base infinitamente para cima.
            let teto_dom = u64::from(linha.inicial.nos_dom).saturating_add(LIMIAR_NOS_DOM as u64);
            linha.base.nos_dom =
                ((u64::from(linha.base.nos_dom) * 3 + u64::from(atual.nos_dom)) / 4).min(teto_dom) as u32;
            let teto_rust = linha.inicial.rust_bytes.saturating_add(LIMIAR_RUST as u64);
            linha.base.rust_bytes = ((linha.base.rust_bytes * 3 + atual.rust_bytes) / 4).min(teto_rust);
            let teto_webview = linha.inicial.webview_bytes.saturating_add(LIMIAR_WEBVIEW as u64);
            linha.base.webview_bytes = ((linha.base.webview_bytes * 3 + atual.webview_bytes) / 4).min(teto_webview);
            if let (Some(b_js), Some(a_js)) = (linha.base.heap_js_bytes, atual.heap_js_bytes) {
                let inicial_js = *linha.inicial.heap_js_bytes.get_or_insert(b_js);
                let teto_js = inicial_js.saturating_add(LIMIAR_HEAP_JS as u64);
                linha.base.heap_js_bytes = Some(((b_js * 3 + a_js) / 4).min(teto_js));
            } else if let Some(a_js) = atual.heap_js_bytes {
                linha.inicial.heap_js_bytes.get_or_insert(a_js);
                linha.base.heap_js_bytes = Some(a_js);
            }
        }

        Some(Veredito { visita: linha.visitas, delta_heap_js, delta_nos_dom, delta_rust, delta_webview, retendo })
    }
}

fn delta(agora: u64, antes: u64) -> i64 {
    i64::try_from(agora).unwrap_or(i64::MAX) - i64::try_from(antes).unwrap_or(i64::MAX)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn leitura(heap_mib: u64, nos: u32, rust_mib: u64, webview_mib: u64) -> Leitura {
        const M: u64 = 1024 * 1024;
        Leitura {
            heap_js_bytes: Some(heap_mib * M),
            nos_dom: nos,
            rust_bytes: rust_mib * M,
            webview_bytes: webview_mib * M,
        }
    }

    #[test]
    fn primeira_visita_vira_linha_de_base_sem_veredito() {
        let mut retencao = Retencao::default();

        assert_eq!(retencao.avaliar("/extrato", leitura(30, 900, 40, 200)), None);
    }

    #[test]
    fn revisita_dentro_dos_limiares_nao_acusa_retencao() {
        let mut retencao = Retencao::default();
        retencao.avaliar("/extrato", leitura(30, 900, 40, 200));

        let veredito = retencao.avaliar("/extrato", leitura(38, 950, 45, 230)).unwrap();

        assert_eq!(veredito.visita, 2);
        assert_eq!(veredito.delta_heap_js, Some(8 * MIB));
        assert_eq!(veredito.delta_nos_dom, 50);
        assert!(!veredito.retendo);
    }

    #[test]
    fn heap_js_acima_do_limiar_na_revisita_acusa_retencao() {
        let mut retencao = Retencao::default();
        retencao.avaliar("/carteira", leitura(30, 900, 40, 200));

        let veredito = retencao.avaliar("/carteira", leitura(47, 900, 40, 200)).unwrap();

        assert!(veredito.retendo);
    }

    #[test]
    fn cada_medida_isolada_acima_do_limiar_acusa_retencao() {
        let base = leitura(30, 900, 40, 200);
        let casos = [leitura(30, 900 + 1_501, 40, 200), leitura(30, 900, 40 + 33, 200), leitura(30, 900, 40, 200 + 65)];
        for atual in casos {
            let mut retencao = Retencao::default();
            retencao.avaliar("/", base);

            assert!(retencao.avaliar("/", atual).unwrap().retendo, "{atual:?}");
        }
    }

    #[test]
    fn memoria_que_caiu_da_delta_negativo_sem_acusar() {
        let mut retencao = Retencao::default();
        retencao.avaliar("/", leitura(30, 900, 40, 200));

        let veredito = retencao.avaliar("/", leitura(20, 800, 35, 150)).unwrap();

        assert_eq!(veredito.delta_rust, -5 * MIB);
        assert!(!veredito.retendo);
    }

    #[test]
    fn sem_heap_js_em_alguma_leitura_o_delta_de_heap_fica_ausente() {
        let mut retencao = Retencao::default();
        let sem_heap = Leitura { heap_js_bytes: None, ..leitura(0, 900, 40, 200) };
        retencao.avaliar("/", sem_heap);

        let veredito = retencao.avaliar("/", leitura(99, 900, 40, 200)).unwrap();

        assert_eq!(veredito.delta_heap_js, None);
        assert!(!veredito.retendo);
    }

    #[test]
    fn nao_guarda_linha_de_base_alem_do_teto_de_rotas() {
        let mut retencao = Retencao::default();
        for i in 0..MAX_ROTAS {
            retencao.avaliar(&format!("/r{i}"), leitura(1, 1, 1, 1));
        }

        retencao.avaliar("/excedente", leitura(1, 1, 1, 1));

        assert_eq!(retencao.avaliar("/excedente", leitura(1, 1, 1, 1)), None);
    }

    #[test]
    fn crescimento_saudavel_entre_revisitas_ajusta_base_sem_falso_positivo() {
        let mut retencao = Retencao::default();
        // Visita 1 (boot frio): 30 MB
        assert_eq!(retencao.avaliar("/extrato", leitura(30, 900, 40, 200)), None);

        // Visita 2: aquecimento inicial de cache (+8 MB): 38 MB
        let v2 = retencao.avaliar("/extrato", leitura(38, 950, 45, 230)).unwrap();
        assert!(!v2.retendo);

        // Visita 3: crescimento moderado adicional (+9 MB em relação a v2, total 47 MB)
        let v3 = retencao.avaliar("/extrato", leitura(47, 980, 48, 240)).unwrap();
        assert!(!v3.retendo, "Delta heap deve estar acomodado: {:?}", v3.delta_heap_js);
    }

    #[test]
    fn vazamento_linear_continuo_de_4_mib_por_visita_dispara_retencao() {
        let mut retencao = Retencao::default();
        let mut algum_reteve = false;
        for visita in 0..50u64 {
            if let Some(v) = retencao.avaliar("/extrato", leitura(30 + visita * 4, 900, 40, 200)) {
                if v.retendo {
                    algum_reteve = true;
                    break;
                }
            }
        }
        assert!(algum_reteve, "vazamento contínuo de +4 MiB/visita deveria disparar retenção");
    }
}
