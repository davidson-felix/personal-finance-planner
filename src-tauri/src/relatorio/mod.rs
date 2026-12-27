//! relatorio — exporta um resumo em texto do mês pra um arquivo escolhido
//! pelo usuário. Porte de `ipc-relatorio.js` (`relatorio:exportar`),
//! adaptado do mesmo jeito que `anotacoes_exportar_markdown` já fez: em vez
//! de um canal genérico que recebe texto pronto do renderer, o comando
//! monta o conteúdo aqui a partir do mesmo dado que `scan_month` expõe —
//! um lugar só sabendo o formato do relatório, testável sem UI.

use serde::Serialize;
use std::borrow::Cow;
use std::fmt::Write as _;
use std::path::PathBuf;
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;

use crate::contas::{esta_paga, valor_exibido, ContaSaida};
use crate::db::Db;

#[derive(Debug, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ExportarResultado {
    pub ok: bool,
    pub cancelado: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub erro: Option<String>,
}

fn formatar_centavos(centavos: Option<i64>) -> String {
    match centavos {
        None => "—".to_string(),
        Some(c) => {
            let negativo = c < 0;
            let c = c.unsigned_abs();
            format!("{}{},{:02}", if negativo { "-" } else { "" }, c / 100, c % 100)
        }
    }
}

/// Monta o texto do relatório — pura, sem diálogo nem I/O, para dar pra
/// testar sem Tauri (mesmo espírito de `statusBackupDe`/`resumoFalha` do
/// app antigo).
pub fn montar_relatorio(ano: &str, mes: &str, contas: &[ContaSaida], hoje: &str) -> String {
    let mut total = 0i64;
    let mut pago = 0i64;
    let mut pendentes = 0u32;

    let mut linhas = String::new();
    for c in contas {
        let valor = valor_exibido(c, hoje);
        if let Some(v) = valor {
            total = total.saturating_add(v);
            if esta_paga(c) {
                pago = pago.saturating_add(v);
            }
        }
        let eh_anulada = c.origem.as_deref() == Some("anulada");
        if (valor.is_none() || !esta_paga(c)) && !eh_anulada {
            pendentes += 1;
        }
        let status = if eh_anulada {
            "cancelada"
        } else if esta_paga(c) {
            "pago"
        } else {
            "pendente"
        };
        let nome_limpo = c.entidade_nome.replace(['\r', '\n'], " ");
        let _ = writeln!(
            linhas,
            "- {} | vencimento: {} | valor: {} | {}",
            nome_limpo.trim(),
            c.vencimento.as_deref().unwrap_or("—"),
            formatar_centavos(valor),
            status,
        );
    }

    format!(
        "Relatório de contas — {mes}/{ano}\n\
         \n\
         Total do mês: {}\n\
         Pago: {}\n\
         Pendente: {} conta(s)\n\
         \n\
         {}",
        formatar_centavos(Some(total)),
        formatar_centavos(Some(pago)),
        pendentes,
        linhas,
    )
}

/// Envolve em aspas e duplica aspas internas se o campo contiver `;`, `"`
/// ou quebra de linha — escape estilo RFC 4180.
/// Previne injeção de fórmulas iniciadas por `=`, `+`, `-` ou `@` prefixando com `'`.
pub(crate) fn escapar_csv(campo: &str) -> Cow<'_, str> {
    let precisa_prefixo = campo.starts_with(['=', '+', '-', '@']);
    let precisa_aspas = campo.contains([';', '"', '\n', '\r']);

    if !precisa_prefixo && !precisa_aspas {
        return Cow::Borrowed(campo);
    }

    let mut resultado = String::with_capacity(campo.len() + 4);
    if precisa_aspas {
        resultado.push('"');
    }
    if precisa_prefixo {
        resultado.push('\'');
    }
    if precisa_aspas {
        for ch in campo.chars() {
            if ch == '"' {
                resultado.push('"');
            }
            resultado.push(ch);
        }
        resultado.push('"');
    } else {
        resultado.push_str(campo);
    }

    Cow::Owned(resultado)
}

/// Monta o CSV do mês — pura, sem BOM (a escrita em disco decide o BOM,
/// não o conteúdo testável). Separador `;` porque é o que o Excel
/// brasileiro espera por padrão (vírgula já é o separador decimal).
pub fn montar_relatorio_csv(contas: &[ContaSaida], hoje: &str) -> String {
    let mut csv = String::from("Entidade;Vencimento;Valor;Status\n");
    for c in contas {
        let valor = valor_exibido(c, hoje);
        let status = if c.origem.as_deref() == Some("anulada") {
            "cancelada"
        } else if esta_paga(c) {
            "pago"
        } else {
            "pendente"
        };
        let _ = writeln!(
            csv,
            "{};{};{};{}",
            escapar_csv(&c.entidade_nome),
            c.vencimento.as_deref().unwrap_or("—"),
            formatar_centavos(valor),
            status,
        );
    }
    csv
}

fn formato_normalizado(formato: &str) -> &'static str {
    if formato == "csv" {
        "csv"
    } else {
        "txt"
    }
}

fn conteudo_exportacao(ano: &str, mes: &str, formato: &str, contas: &[ContaSaida], hoje: &str) -> String {
    if formato_normalizado(formato) == "csv" {
        let mut s = String::from("\u{FEFF}");
        s.push_str(&montar_relatorio_csv(contas, hoje));
        s
    } else {
        montar_relatorio(ano, mes, contas, hoje)
    }
}

async fn gravar_relatorio_em(caminho: PathBuf, conteudo: String) -> Result<(), String> {
    let destino = caminho.clone();
    crate::concorrencia::bloqueante_com_vaga(move || crate::gravacao::gravar_atomico(&destino, conteudo.as_bytes()))
        .await?
        .map_err(|e| format!("não foi possível gravar {}: {e}", caminho.display()))
}

/// Exporta o relatório do mês pedido — abre o diálogo nativo de "Salvar
/// como" e escreve o conteúdo no caminho escolhido. Nunca grava em
/// `raizDados`: é um documento avulso do usuário, mesmo motivo de
/// `arquivos::file_open` só abrir, nunca escrever, dentro do escopo de
/// documentos. `formato` desconhecido cai em `"txt"`, mesmo espírito de
/// `janela::tema_normalizado`.
#[tauri::command]
pub async fn relatorio_exportar_mes(
    app: AppHandle,
    db: State<'_, Db>,
    ano: String,
    mes: String,
    formato: String,
    pin: Option<crate::seguranca::Senha>,
) -> Result<ExportarResultado, String> {
    crate::seguranca::exigir_para_exportar(&db.0, pin).await.map_err(|falha| falha.mensagem())?;
    if !crate::scanner::ano_valido(&ano) || !crate::scanner::mes_valido(&mes) {
        return Err("ano ou mês inválido".to_string());
    }

    let formato = formato_normalizado(&formato);
    let (extensao, filtro) = if formato == "csv" { ("csv", "CSV") } else { ("txt", "Texto") };
    let nome_sugerido = format!("relatorio-{mes}-{ano}.{extensao}");

    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog().file().set_file_name(&nome_sugerido).add_filter(filtro, &[extensao]).save_file(move |p| {
        if tx.send(p).is_err() {
            tracing::debug!("diálogo de salvar respondeu depois do cancelamento");
        }
    });

    let Some(destino) = rx.await.map_err(|_| "o diálogo de salvar fechou sem resposta".to_string())? else {
        return Ok(ExportarResultado { ok: false, cancelado: true, erro: None });
    };
    let caminho = destino.into_path().map_err(|e| format!("caminho inválido: {e}"))?;

    let contas = crate::contas::escanear_mes_completo(&db.0, &ano, &mes).await?;
    let hoje = chrono::Local::now().date_naive().to_string();

    let conteudo = conteudo_exportacao(&ano, &mes, formato, &contas, &hoje);

    gravar_relatorio_em(caminho, conteudo).await?;

    Ok(ExportarResultado { ok: true, cancelado: false, erro: None })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::contas::ArquivoSaida;

    fn conta(nome: &str, valor: Option<i64>, status: Option<&str>) -> ContaSaida {
        ContaSaida {
            id: nome.to_string(),
            entidade_chave: None,
            entidade_nome: nome.to_string(),
            categoria: "outros".to_string(),
            competencia_ano: "2026".to_string(),
            competencia_mes: "SET".to_string(),
            competencia_origem: "pasta".to_string(),
            parcela: None,
            arquivos: Vec::<ArquivoSaida>::new(),
            valor_final: valor,
            previsto_centavos: None,
            vencimento: Some("2026-09-10".to_string()),
            desconto_valor: None,
            desconto_ate: None,
            faixas: None,
            data_pagamento: None,
            origem: None,
            consolidado: false,
            valores_divergentes: false,
            confianca_baixa: false,
            valor_confirmado: false,
            valor_manual: false,
            observacao: None,
            observacao_manual: None,
            status_manual: status.map(str::to_string),
            nao_classificado: false,
            avulso: false,
        }
    }

    #[test]
    fn formatar_centavos_trata_ausencia_negativo_e_zero() {
        assert_eq!(formatar_centavos(None), "—");
        assert_eq!(formatar_centavos(Some(0)), "0,00");
        assert_eq!(formatar_centavos(Some(12345)), "123,45");
        assert_eq!(formatar_centavos(Some(-500)), "-5,00");
    }

    #[test]
    fn esta_paga_aceita_variacao_de_caixa_e_espaco() {
        assert!(esta_paga(&conta("A", Some(100), Some("pago"))));
        assert!(esta_paga(&conta("A", Some(100), Some(" Pago "))));
        assert!(!esta_paga(&conta("A", Some(100), Some("pendente"))));
        assert!(!esta_paga(&conta("A", Some(100), None)));
    }

    #[test]
    fn montar_relatorio_soma_total_e_pago_separados_e_conta_pendentes() {
        let contas = vec![
            conta("Água", Some(10000), Some("pago")),
            conta("Luz", Some(20000), None),
            conta("Internet", None, None),
        ];
        let texto = montar_relatorio("2026", "SET", &contas, "2026-10-09");
        assert!(texto.contains("Total do mês: 300,00"));
        assert!(texto.contains("Pago: 100,00"));
        assert!(texto.contains("Pendente: 2 conta(s)"));
        assert!(texto.contains("Água"));
        assert!(texto.contains("Luz"));
        assert!(texto.contains("Internet"));
    }

    #[test]
    fn montar_relatorio_sem_contas_nao_lanca() {
        let texto = montar_relatorio("2026", "SET", &[], "2026-10-09");
        assert!(texto.contains("Total do mês: 0,00"));
        assert!(texto.contains("Pendente: 0 conta(s)"));
    }

    #[test]
    fn montar_relatorio_escapa_quebras_de_linha_no_nome_da_entidade_e_rotula_cancelada() {
        let c1 = conta("Energia\nEletrica", Some(10000), None);
        let mut c2 = conta("Fatura Anulada", Some(0), None);
        c2.origem = Some("anulada".to_string());

        let texto = montar_relatorio("2026", "SET", &[c1, c2], "2026-10-09");
        assert!(texto.contains("- Energia Eletrica | vencimento:"));
        assert!(texto.contains("- Fatura Anulada | vencimento: 2026-09-10 | valor: 0,00 | cancelada"));
        assert!(texto.contains("Pendente: 1 conta(s)"));
    }

    #[test]
    fn montar_relatorio_csv_tem_cabecalho_e_separador_ponto_e_virgula() {
        let contas = vec![conta("Água", Some(10000), Some("pago"))];
        let csv = montar_relatorio_csv(&contas, "2026-10-09");
        assert!(csv.starts_with("Entidade;Vencimento;Valor;Status\n"));
        assert!(csv.contains("Água;2026-09-10;100,00;pago\n"));
    }

    #[test]
    fn montar_relatorio_csv_escapa_ponto_e_virgula_dentro_de_nome_de_entidade() {
        let contas = vec![conta("Loja; Filial 2", Some(500), None)];
        let csv = montar_relatorio_csv(&contas, "2026-10-09");
        assert!(csv.contains("\"Loja; Filial 2\";"));
    }

    #[test]
    fn montar_relatorio_csv_escapa_aspas_duplicando_internamente() {
        let contas = vec![conta("Salão \"Beleza\"", Some(500), None)];
        let csv = montar_relatorio_csv(&contas, "2026-10-09");
        assert!(csv.contains("\"Salão \"\"Beleza\"\"\";"));
    }

    #[test]
    fn montar_relatorio_csv_sem_contas_gera_so_cabecalho() {
        let csv = montar_relatorio_csv(&[], "2026-10-09");
        assert_eq!(csv, "Entidade;Vencimento;Valor;Status\n");
    }

    #[test]
    fn formato_normalizado_aceita_csv_e_trata_qualquer_outra_coisa_como_txt() {
        assert_eq!(formato_normalizado("csv"), "csv");
        assert_eq!(formato_normalizado("txt"), "txt");
        assert_eq!(formato_normalizado("lixo"), "txt");
        assert_eq!(formato_normalizado(""), "txt");
    }

    #[test]
    fn montar_relatorio_soma_satura_em_vez_de_estourar() {
        let contas = vec![conta("Extremo", Some(i64::MAX), None), conta("Mais", Some(10), None)];
        let texto = montar_relatorio("2026", "SET", &contas, "2026-10-09");
        assert!(texto.contains(&format!("Total do mês: {}", formatar_centavos(Some(i64::MAX)))));
    }

    #[test]
    fn escapar_csv_evita_injecao_de_formulas_e_escapa_delimitadores() {
        assert_eq!(escapar_csv("=1+1"), "'=1+1");
        assert_eq!(escapar_csv("+1+1"), "'+1+1");
        assert_eq!(escapar_csv("-1+1"), "'-1+1");
        assert_eq!(escapar_csv("@cmd"), "'@cmd");
        assert_eq!(escapar_csv("=cmd;2"), "\"'=cmd;2\"");
        assert_eq!(escapar_csv("Normal"), "Normal");
    }

    #[test]
    fn montar_relatorio_usa_valor_devido_hoje_em_vez_de_valor_final() {
        let mut c = conta("Internet", Some(20000), None);
        c.faixas = Some(vec![
            crate::scanner::faixas::FaixaPagamento {
                ate: Some("2999-12-31".to_string()),
                valor_centavos: 19000,
                tipo: crate::scanner::faixas::TipoFaixa::Desconto,
                regra: None,
            },
            crate::scanner::faixas::FaixaPagamento {
                ate: None,
                valor_centavos: 20000,
                tipo: crate::scanner::faixas::TipoFaixa::Normal,
                regra: None,
            },
        ]);
        let texto = montar_relatorio("2026", "SET", &[c], "2026-10-09");
        let esperado_total = format!("Total do mês: {}", formatar_centavos(Some(19000)));
        let esperado_linha = format!("valor: {}", formatar_centavos(Some(19000)));
        assert!(texto.contains(&esperado_total));
        assert!(texto.contains(&esperado_linha));
    }

    #[test]
    fn montar_relatorio_conta_paga_de_mes_passado_fica_com_o_valor_pago() {
        let mut c = conta("Multa", Some(8000), Some("pago"));
        c.faixas = Some(vec![
            crate::scanner::faixas::FaixaPagamento {
                ate: Some("2026-05-20".to_string()),
                valor_centavos: 8000,
                tipo: crate::scanner::faixas::TipoFaixa::Normal,
                regra: None,
            },
            crate::scanner::faixas::FaixaPagamento {
                ate: None,
                valor_centavos: 10000,
                tipo: crate::scanner::faixas::TipoFaixa::Encargo,
                regra: None,
            },
        ]);
        let texto = montar_relatorio("2026", "JUN", std::slice::from_ref(&c), "2026-10-09");
        let csv = montar_relatorio_csv(&[c], "2026-10-09");
        assert!(texto.contains(&format!("Pago: {}", formatar_centavos(Some(8000)))), "{texto}");
        assert!(csv.contains(&format!(";{};pago", formatar_centavos(Some(8000)))), "{csv}");
    }

    #[test]
    fn montar_relatorio_csv_usa_valor_devido_hoje_em_vez_de_valor_final() {
        let mut c = conta("Internet", Some(20000), None);
        c.faixas = Some(vec![
            crate::scanner::faixas::FaixaPagamento {
                ate: Some("2999-12-31".to_string()),
                valor_centavos: 19000,
                tipo: crate::scanner::faixas::TipoFaixa::Desconto,
                regra: None,
            },
            crate::scanner::faixas::FaixaPagamento {
                ate: None,
                valor_centavos: 20000,
                tipo: crate::scanner::faixas::TipoFaixa::Normal,
                regra: None,
            },
        ]);
        let csv = montar_relatorio_csv(&[c], "2026-10-09");
        let esperado_linha = format!(";{};", formatar_centavos(Some(19000)));
        assert!(csv.contains(&esperado_linha));
    }

    #[test]
    fn propriedade_total_do_relatorio_texto_e_csv_fecham() {
        struct Rng(u64);
        impl Rng {
            fn next_u64(&mut self) -> u64 {
                let mut x = self.0;
                x ^= x << 13;
                x ^= x >> 7;
                x ^= x << 17;
                self.0 = x;
                x
            }
            fn gen_range(&mut self, min: i64, max: i64) -> i64 {
                let range = (max - min + 1) as u64;
                min + (self.next_u64() % range) as i64
            }
            fn gen_bool(&mut self) -> bool {
                (self.next_u64() & 1) == 1
            }
        }

        fn centavos_de_formatado(s: &str) -> Option<i64> {
            if s == "—" {
                return None;
            }
            let (negativo, num_str) = if let Some(resto) = s.strip_prefix('-') { (true, resto) } else { (false, s) };
            let (inteiros, decimais) = num_str.split_once(',')?;
            let inteiros: i64 = inteiros.parse().ok()?;
            let decimais: i64 = decimais.parse().ok()?;
            let c = inteiros * 100 + decimais;
            Some(if negativo { -c } else { c })
        }

        let mut rng = Rng(42);
        let hoje = "2026-10-09";

        for m in 0..1000 {
            let qtd = rng.gen_range(1, 20) as usize;
            let mut contas = Vec::with_capacity(qtd);
            for i in 0..qtd {
                let valor = if rng.gen_range(0, 4) == 0 { None } else { Some(rng.gen_range(0, 1_000_000_000)) };
                let status = if rng.gen_bool() { Some("pago") } else { None };
                let mut c = conta(&format!("Conta {i}"), valor, status);
                if rng.gen_bool() {
                    c.faixas = Some(vec![
                        crate::scanner::faixas::FaixaPagamento {
                            ate: Some("2026-10-15".to_string()),
                            valor_centavos: rng.gen_range(0, 1_000_000_000),
                            tipo: crate::scanner::faixas::TipoFaixa::Normal,
                            regra: None,
                        },
                        crate::scanner::faixas::FaixaPagamento {
                            ate: None,
                            valor_centavos: rng.gen_range(0, 1_000_000_000),
                            tipo: crate::scanner::faixas::TipoFaixa::Encargo,
                            regra: None,
                        },
                    ]);
                }
                contas.push(c);
            }

            let texto = montar_relatorio("2026", "OUT", &contas, hoje);
            let csv = montar_relatorio_csv(&contas, hoje);

            let mut soma_csv = 0i64;
            for linha in csv.lines().skip(1) {
                if linha.is_empty() {
                    continue;
                }
                let colunas: Vec<&str> = linha.split(';').collect();
                assert_eq!(colunas.len(), 4);
                if let Some(v) = centavos_de_formatado(colunas[2]) {
                    soma_csv = soma_csv.saturating_add(v);
                }
            }

            let linha_total = texto.lines().find(|l| l.starts_with("Total do mês: ")).unwrap();
            let valor_total_str = linha_total.strip_prefix("Total do mês: ").unwrap();
            let total_texto = centavos_de_formatado(valor_total_str).unwrap_or(0);

            assert_eq!(total_texto, soma_csv, "Mês {m}: total do texto ({total_texto}) != soma do CSV ({soma_csv})");
        }
    }

    #[test]
    fn montar_relatorio_csv_com_quebra_de_linha_acentos_e_campo_vazio_rfc4180() {
        fn ler_csv_rfc4180(csv: &str) -> Vec<Vec<String>> {
            let mut registros = Vec::new();
            let mut registro_atual = Vec::new();
            let mut campo_atual = String::new();
            let mut dentro_aspas = false;
            let mut chars = csv.chars().peekable();

            while let Some(ch) = chars.next() {
                if dentro_aspas {
                    if ch == '"' {
                        if chars.peek() == Some(&'"') {
                            chars.next();
                            campo_atual.push('"');
                        } else {
                            dentro_aspas = false;
                        }
                    } else {
                        campo_atual.push(ch);
                    }
                } else {
                    match ch {
                        '"' => {
                            dentro_aspas = true;
                        }
                        ';' => {
                            registro_atual.push(std::mem::take(&mut campo_atual));
                        }
                        '\r' => {
                            if chars.peek() == Some(&'\n') {
                                chars.next();
                            }
                            registro_atual.push(std::mem::take(&mut campo_atual));
                            registros.push(std::mem::take(&mut registro_atual));
                        }
                        '\n' => {
                            registro_atual.push(std::mem::take(&mut campo_atual));
                            registros.push(std::mem::take(&mut registro_atual));
                        }
                        c => {
                            campo_atual.push(c);
                        }
                    }
                }
            }
            if !campo_atual.is_empty() || !registro_atual.is_empty() {
                registro_atual.push(campo_atual);
                registros.push(registro_atual);
            }
            registros
        }

        let contas = vec![
            conta("Condomínio\nEdifício Açucena", Some(50000), None),
            conta("Cartão\r\nCrédito", Some(25000), None),
            conta("Açúcar & Café", Some(1200), None),
            conta("", Some(0), None),
        ];

        let csv = montar_relatorio_csv(&contas, "2026-10-09");

        // Nome com \n e \r\n sai entre aspas no CSV bruto
        assert!(csv.contains("\"Condomínio\nEdifício Açucena\";"));
        assert!(csv.contains("\"Cartão\r\nCrédito\";"));
        // Nome vazio vira campo vazio no início da linha
        assert!(csv.contains("\n;2026-09-10;0,00;pendente\n"));

        // Leitor RFC 4180 encontra exatamente 1 cabeçalho + 1 registro por conta
        let registros = ler_csv_rfc4180(&csv);
        assert_eq!(registros.len(), 1 + contas.len());
        assert_eq!(registros[0], vec!["Entidade", "Vencimento", "Valor", "Status"]);

        // Conteúdos preservados
        assert_eq!(registros[1][0], "Condomínio\nEdifício Açucena");
        assert_eq!(registros[2][0], "Cartão\r\nCrédito");
        assert_eq!(registros[3][0], "Açúcar & Café");
        assert_eq!(registros[4][0], "");
    }

    #[tokio::test(flavor = "current_thread")]
    async fn gravar_relatorio_em_passa_pela_vaga_sem_prender_runtime_e_grava_bom_e_texto() {
        let tmp = tempfile::tempdir().unwrap();
        let contas = vec![conta("Água", Some(10_000), Some("pago"))];
        let conteudo_csv = conteudo_exportacao("2026", "SET", "csv", &contas, "2026-10-09");
        let csv_path = tmp.path().join("relatorio.csv");

        let presas = crate::concorrencia::ocupar_as_vagas(300).await;
        let (res_csv, batidas) =
            crate::concorrencia::batidas_durante(async { gravar_relatorio_em(csv_path.clone(), conteudo_csv).await })
                .await;
        let terminou = std::time::Instant::now();

        res_csv.expect("gravação CSV deve ter sucesso");
        assert!(
            terminou >= presas.liberam_em,
            "terminou antes de alguma vaga voltar: gravação não passou por bloqueante_com_vaga"
        );
        assert!(batidas >= 5, "runtime não deve ficar bloqueada aguardando a vaga ({batidas} batidas)");
        presas.devolver().await;

        let bytes_csv = std::fs::read(&csv_path).unwrap();
        assert!(bytes_csv.starts_with(b"\xEF\xBB\xBF"), "CSV deve começar com BOM UTF-8");
        let texto_csv = std::str::from_utf8(&bytes_csv[3..]).unwrap();
        assert!(texto_csv.starts_with("Entidade;Vencimento;Valor;Status\n"));
        assert!(texto_csv.contains("Água;2026-09-10;100,00;pago\n"));

        let conteudo_txt = conteudo_exportacao("2026", "SET", "txt", &contas, "2026-10-09");
        let txt_path = tmp.path().join("relatorio.txt");
        gravar_relatorio_em(txt_path.clone(), conteudo_txt).await.expect("gravação TXT deve ter sucesso");
        let bytes_txt = std::fs::read(&txt_path).unwrap();
        assert!(!bytes_txt.starts_with(b"\xEF\xBB\xBF"), "TXT não deve ter BOM");
        let texto_txt = String::from_utf8(bytes_txt).unwrap();
        assert!(texto_txt.contains("Relatório de contas — SET/2026"));
        assert!(texto_txt.contains("Total do mês: 100,00"));
    }

    #[tokio::test(flavor = "current_thread")]
    async fn gravar_relatorio_em_propaga_erro_de_escrita_sem_panic() {
        let tmp = tempfile::tempdir().unwrap();
        let pasta_bloqueio = tmp.path().join("ja_existe_pasta");
        std::fs::create_dir_all(&pasta_bloqueio).unwrap();

        let err = gravar_relatorio_em(pasta_bloqueio.clone(), "conteudo".to_string())
            .await
            .expect_err("gravar sobre diretório deve falhar");
        assert!(err.contains("não foi possível gravar"), "mensagem inesperada: {err}");
        assert!(pasta_bloqueio.is_dir());
    }
}
