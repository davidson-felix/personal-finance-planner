//! notificacoes — aviso nativo do Windows quando uma conta pendente está
//! vencendo (ou já venceu). Porte da lógica pura de `alertaVencimentos`
//! (`renderer.js:4402-4425`) — mesma janela de 3 dias, mesmo limite de 3
//! contas nomeadas antes de resumir em "+N outra(s)", mesma regra de "no
//! máximo 1 aviso por dia" via uma chave em `app_config`.
//!
//! Diferença deliberada do original: aqui a checagem roda inteiramente no
//! backend (Rust), não no renderer — não depende da janela estar aberta
//! nem do `Notification` do navegador, então funciona igual com o app
//! minimizado na bandeja.

use chrono::{Datelike, Local, NaiveDate};
use serde::Serialize;
use tauri::{AppHandle, Manager, State};
use tauri_plugin_notification::NotificationExt;

use crate::caminhos::{gravar_config, ler_config};
use crate::contas::{esta_paga, ContaSaida};
use crate::db::Db;
use crate::scanner::MESES;

use crate::scanner::faixas::TipoFaixa;

const CHAVE_ULTIMO_AVISO: &str = "ultimo_aviso_vencimento";
const CHAVE_ULTIMO_AVISO_B3: &str = "ultimo_aviso_b3";
pub const DIA_AVISO_B3: u32 = 5;
const CHAVE_LIGADO: &str = "notificacoes_ligadas";
const JANELA_VENCIMENTO_DIAS: i64 = 3;
const JANELA_DESCONTO_DIAS: i64 = 2;
const MOSTRAR_VENCIMENTO_MAX: usize = 3;
const INTERVALO_CHECAGEM: std::time::Duration = std::time::Duration::from_secs(45 * 60);

pub struct Alerta {
    pub titulo: String,
    pub corpo: String,
}

/// Dias até `vencimento` (ISO `AAAA-MM-DD`) a partir de `hoje` — negativo
/// quando já venceu. `None` quando o campo está vazio ou não é uma data
/// válida (conta sem vencimento lançado ainda não entra no aviso).
fn dias_ate_vencimento(vencimento: &str, hoje: NaiveDate) -> Option<i64> {
    let data = NaiveDate::parse_from_str(vencimento, "%Y-%m-%d").ok()?;
    Some((data - hoje).num_days())
}

fn texto_vencimento(dias: i64) -> String {
    if dias < 0 {
        format!("venceu há {} dia(s)", -dias)
    } else if dias == 0 {
        "vence hoje".to_string()
    } else {
        format!("vence em {dias} dia(s)")
    }
}

fn texto_desconto(dias: i64) -> String {
    if dias == 0 {
        "desconto termina hoje".to_string()
    } else {
        format!("desconto termina em {dias} dia(s)")
    }
}

/// Valor da faixa seguinte à que vence em `vencimento`, quando ela é mais
/// cara (multa de trânsito sem o desconto de 40%, encargo de plano de saúde).
fn valor_depois_do_vencimento(c: &ContaSaida, vencimento: &str) -> Option<i64> {
    let faixas = c.faixas.as_ref()?;
    let i = faixas.iter().position(|f| f.ate.as_deref() == Some(vencimento))?;
    let atual = faixas.get(i)?.valor_centavos;
    let seguinte = faixas.get(i + 1)?.valor_centavos;
    (seguinte > atual).then_some(seguinte)
}

fn reais(centavos: i64) -> String {
    format!("R$ {},{:02}", centavos / 100, centavos % 100)
}

struct ItemAviso {
    dias: i64,
    texto: String,
    eh_desconto: bool,
}

/// Monta o aviso a partir de listas de contas já carregadas (uma por mês) —
/// pura, sem `AppHandle` nem plugin de notificação, pra poder testar
/// isolada. `None` quando nada pendente vence em até
/// `JANELA_VENCIMENTO_DIAS` dias e nenhum desconto expira em até
/// `JANELA_DESCONTO_DIAS` dias.
pub fn alerta_vencimentos(listas_de_contas: &[Vec<ContaSaida>], hoje: NaiveDate) -> Option<Alerta> {
    let mut itens: Vec<ItemAviso> = Vec::new();
    for contas in listas_de_contas {
        for c in contas {
            if esta_paga(c) {
                continue;
            }

            // Prioridade 1: aviso 2 dias antes do fim do desconto
            let data_desconto = c.desconto_ate.as_deref().or_else(|| {
                c.faixas.as_ref().and_then(|faixas| {
                    faixas.iter().find(|f| f.tipo == TipoFaixa::Desconto).and_then(|f| f.ate.as_deref())
                })
            });

            let mut adicionado = false;
            if let Some(dt_desc) = data_desconto {
                if let Some(dias_desc) = dias_ate_vencimento(dt_desc, hoje) {
                    if (0..=JANELA_DESCONTO_DIAS).contains(&dias_desc) {
                        itens.push(ItemAviso {
                            dias: dias_desc,
                            texto: format!("{} {}", c.entidade_nome, texto_desconto(dias_desc)),
                            eh_desconto: true,
                        });
                        adicionado = true;
                    }
                }
            }

            // Prioridade 2: vencimento normal se não estiver em aviso de desconto
            if !adicionado {
                if let Some(venc) = c.vencimento.as_deref() {
                    if let Some(dias) = dias_ate_vencimento(venc, hoje) {
                        if dias <= JANELA_VENCIMENTO_DIAS {
                            let mut texto = format!("{} {}", c.entidade_nome, texto_vencimento(dias));
                            if dias >= 0 {
                                if let Some(depois) = valor_depois_do_vencimento(c, venc) {
                                    texto.push_str(&format!(" (depois {})", reais(depois)));
                                }
                            }
                            itens.push(ItemAviso { dias, texto, eh_desconto: false });
                        }
                    }
                }
            }
        }
    }
    if itens.is_empty() {
        return None;
    }
    itens.sort_by_key(|i| i.dias);

    let mut partes: Vec<String> = itens.iter().take(MOSTRAR_VENCIMENTO_MAX).map(|i| i.texto.clone()).collect();
    if itens.len() > MOSTRAR_VENCIMENTO_MAX {
        partes.push(format!("+{} outra(s)", itens.len() - MOSTRAR_VENCIMENTO_MAX));
    }

    let titulo = if itens.len() == 1 {
        if itens[0].eh_desconto {
            "Desconto expirando".to_string()
        } else {
            "Conta vencendo".to_string()
        }
    } else if itens.iter().all(|i| i.eh_desconto) {
        format!("{} descontos expirando", itens.len())
    } else {
        format!("{} contas vencendo", itens.len())
    };

    Some(Alerta { titulo, corpo: partes.join(" · ") })
}

/// A partir do dia 5, enquanto não houver importação da B3 desde o dia 5 do
/// mês corrente. Pura: a data da última importação já vem em horário local.
pub fn alerta_b3(hoje: NaiveDate, ultima_importacao: Option<NaiveDate>) -> Option<Alerta> {
    if hoje.day() < DIA_AVISO_B3 {
        return None;
    }
    let marco = hoje.with_day(DIA_AVISO_B3)?;
    if ultima_importacao.is_some_and(|d| d >= marco) {
        return None;
    }
    Some(Alerta {
        titulo: "Baixe a Movimentação da B3".to_string(),
        corpo: "Período: do dia 1º do mês passado até hoje. Salve o arquivo em Extratos\\B3.".to_string(),
    })
}

/// (ano, índice do mês 0-11) deslocado por `delta` meses, com virada de ano.
fn mes_adjacente(ano: i32, mes_idx: i32, delta: i32) -> (i32, u32) {
    let total = mes_idx + delta;
    let ano_ajustado = ano + total.div_euclid(12);
    let mes_ajustado = total.rem_euclid(12);
    (ano_ajustado, mes_ajustado as u32)
}

/// Lê se as notificações estão ligadas — padrão `true` quando a chave nunca
/// foi definida (mesmo padrão de `janela::tema_salvo`: ausência de linha
/// vira o valor-padrão, nunca erro).
pub async fn notificacoes_ligadas(pool: &sqlx::SqlitePool) -> Result<bool, String> {
    Ok(ler_config(pool, CHAVE_LIGADO).await?.map(|v| v == "on").unwrap_or(true))
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NotificacoesStatus {
    pub ligadas: bool,
}

#[tauri::command]
pub async fn notificacoes_read(db: State<'_, Db>) -> Result<NotificacoesStatus, String> {
    Ok(NotificacoesStatus { ligadas: notificacoes_ligadas(&db.0).await? })
}

#[tauri::command]
pub async fn notificacoes_definir(db: State<'_, Db>, ligadas: bool) -> Result<(), String> {
    gravar_config(&db.0, CHAVE_LIGADO, if ligadas { "on" } else { "off" }).await
}

async fn ja_avisado_hoje(pool: &sqlx::SqlitePool, chave: &str, hoje_iso: &str) -> Result<bool, String> {
    Ok(ler_config(pool, chave).await?.as_deref() == Some(hoje_iso))
}

async fn despachar_aviso<E, F>(pool: &sqlx::SqlitePool, chave: &str, hoje_iso: &str, enviar: F)
where
    E: std::fmt::Display,
    F: FnOnce() -> Result<(), E>,
{
    // Cosmético: falha ao mostrar notificação (permissão negada, serviço do
    // SO indisponível) nunca pode travar a ronda nem o boot do app, mas só
    // marca o dia como notificado após envio bem-sucedido.
    match enviar() {
        Ok(()) => {
            if let Err(e) = gravar_config(pool, chave, hoje_iso).await {
                tracing::warn!("falha ao gravar {chave} após notificação: {e}");
            }
        }
        Err(e) => tracing::warn!("falha ao exibir notificação ({chave}): {e}"),
    }
}

/// Roda a checagem uma vez: lê o mês atual e os vizinhos (uma conta
/// atrasada pode ter vencido no mês anterior; uma que vence logo no começo
/// do mês que vem já pode estar dentro da janela hoje), monta o aviso e
/// dispara a notificação nativa — no máximo uma vez por dia, mesmo com o
/// app rodando na bandeja por vários dias seguidos.
async fn checar_uma_vez(app: &AppHandle, db: State<'_, Db>) {
    let Ok(true) = notificacoes_ligadas(&db.0).await else { return };

    let hoje = Local::now().date_naive();
    let hoje_iso = hoje.format("%Y-%m-%d").to_string();
    match ja_avisado_hoje(&db.0, CHAVE_ULTIMO_AVISO, &hoje_iso).await {
        Ok(true) => return,
        Ok(false) => {}
        Err(e) => {
            tracing::warn!("falha ao ler {CHAVE_ULTIMO_AVISO} para notificações: {e}");
            return;
        }
    }

    let ano = hoje.year();
    let mes_idx = hoje.month0() as i32;

    let ctx = match crate::contas::ContextoScan::carregar(&db.0).await {
        Ok(c) => c,
        Err(e) => {
            tracing::warn!("falha ao carregar contexto de scan para notificações: {e}");
            return;
        }
    };

    let mut listas = Vec::with_capacity(3);
    for delta in [-1, 0, 1] {
        let (ano_mes, idx) = mes_adjacente(ano, mes_idx, delta);
        let mes = MESES[idx as usize];
        let ano_str = ano_mes.to_string();
        match crate::contas::escanear_mes_com_contexto(&db.0, &ctx, &ano_str, mes).await {
            Ok(contas) => listas.push(contas),
            Err(e) => tracing::warn!("falha ao escanear {ano_str}/{mes} para notificações: {e}"),
        }
    }

    let Some(aviso) = alerta_vencimentos(&listas, hoje) else { return };

    despachar_aviso(&db.0, CHAVE_ULTIMO_AVISO, &hoje_iso, || {
        app.notification().builder().title(&aviso.titulo).body(&aviso.corpo).show()
    })
    .await;
}

async fn checar_b3(app: &AppHandle, db: State<'_, Db>) {
    let Ok(true) = notificacoes_ligadas(&db.0).await else { return };
    let hoje = Local::now().date_naive();
    let hoje_iso = hoje.format("%Y-%m-%d").to_string();
    match ja_avisado_hoje(&db.0, CHAVE_ULTIMO_AVISO_B3, &hoje_iso).await {
        Ok(true) => return,
        Ok(false) => {}
        Err(e) => {
            tracing::warn!("falha ao ler {CHAVE_ULTIMO_AVISO_B3} para notificações: {e}");
            return;
        }
    }
    let ultima = match crate::importacao_b3::status::ultima_importacao_local(&db.0).await {
        Ok(u) => u,
        Err(e) => {
            tracing::warn!("falha ao ler a última importação da B3: {e}");
            return;
        }
    };
    let Some(aviso) = alerta_b3(hoje, ultima) else { return };
    despachar_aviso(&db.0, CHAVE_ULTIMO_AVISO_B3, &hoje_iso, || {
        app.notification().builder().title(&aviso.titulo).body(&aviso.corpo).show()
    })
    .await;
}

/// Liga a ronda periódica de checagem — chamada uma única vez no `.setup()`
/// do app. Primeira checagem imediata (mesmo padrão de
/// `iniciarChecagemVencimentos` do app antigo: não espera o primeiro
/// intervalo pra avisar algo que já está vencendo agora).
pub fn iniciar(app: &AppHandle) {
    let app2 = app.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            checar_uma_vez(&app2, app2.state::<Db>()).await;
            checar_b3(&app2, app2.state::<Db>()).await;
            tokio::time::sleep(INTERVALO_CHECAGEM).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::contas::ArquivoSaida;
    use crate::contrato_teste::assert_contrato;
    use crate::scanner::faixas::FaixaPagamento;

    fn faixa(ate: Option<&str>, valor_centavos: i64, tipo: TipoFaixa) -> FaixaPagamento {
        FaixaPagamento { ate: ate.map(str::to_string), valor_centavos, tipo, regra: None }
    }

    #[test]
    fn alerta_vencimento_da_multa_avisa_o_valor_sem_desconto() {
        let hoje = data(2026, 5, 18);
        let mut c = conta("Multa", Some("2026-05-20"), None);
        c.faixas =
            Some(vec![faixa(Some("2026-05-20"), 8000, TipoFaixa::Normal), faixa(None, 10000, TipoFaixa::Encargo)]);
        let aviso = alerta_vencimentos(&[vec![c]], hoje).unwrap();
        assert_eq!(aviso.corpo, "Multa vence em 2 dia(s) (depois R$ 100,00)");
    }

    #[test]
    fn alerta_vencimento_sem_aumento_depois_fica_igual() {
        let hoje = data(2026, 5, 18);
        let mut c = conta("Claro", Some("2026-05-20"), None);
        c.faixas =
            Some(vec![faixa(Some("2026-05-20"), 10000, TipoFaixa::Normal), faixa(None, 10000, TipoFaixa::Encargo)]);
        let aviso = alerta_vencimentos(&[vec![c]], hoje).unwrap();
        assert_eq!(aviso.corpo, "Claro vence em 2 dia(s)");
    }

    #[test]
    fn alerta_conta_atrasada_nao_ganha_valor_depois() {
        let hoje = data(2026, 5, 22);
        let mut c = conta("Multa", Some("2026-05-20"), None);
        c.faixas =
            Some(vec![faixa(Some("2026-05-20"), 8000, TipoFaixa::Normal), faixa(None, 10000, TipoFaixa::Encargo)]);
        let aviso = alerta_vencimentos(&[vec![c]], hoje).unwrap();
        assert_eq!(aviso.corpo, "Multa venceu há 2 dia(s)");
    }

    fn conta(nome: &str, vencimento: Option<&str>, status: Option<&str>) -> ContaSaida {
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
            valor_final: Some(100),
            previsto_centavos: None,
            vencimento: vencimento.map(str::to_string),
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

    fn data(ano: i32, mes: u32, dia: u32) -> NaiveDate {
        NaiveDate::from_ymd_opt(ano, mes, dia).unwrap()
    }

    #[test]
    fn dias_ate_vencimento_calcula_futuro_passado_e_hoje() {
        let hoje = data(2026, 9, 15);
        assert_eq!(dias_ate_vencimento("2026-09-18", hoje), Some(3));
        assert_eq!(dias_ate_vencimento("2026-09-15", hoje), Some(0));
        assert_eq!(dias_ate_vencimento("2026-09-10", hoje), Some(-5));
        assert_eq!(dias_ate_vencimento("", hoje), None);
        assert_eq!(dias_ate_vencimento("data-invalida", hoje), None);
    }

    #[test]
    fn mes_adjacente_vira_o_ano_nos_dois_sentidos() {
        assert_eq!(mes_adjacente(2026, 0, -1), (2025, 11)); // jan -1 -> dez/2025
        assert_eq!(mes_adjacente(2026, 11, 1), (2027, 0)); // dez +1 -> jan/2027
        assert_eq!(mes_adjacente(2026, 5, 0), (2026, 5));
    }

    #[test]
    fn alerta_vencimentos_ignora_paga_e_sem_vencimento_e_fora_da_janela() {
        let hoje = data(2026, 9, 15);
        let listas = vec![vec![
            conta("Paga", Some("2026-09-16"), Some("pago")),
            conta("SemData", None, None),
            conta("Longe", Some("2026-10-30"), None),
        ]];
        assert!(alerta_vencimentos(&listas, hoje).is_none());
    }

    #[test]
    fn alerta_vencimentos_inclui_atrasada_e_ordena_por_urgencia() {
        let hoje = data(2026, 9, 15);
        let listas = vec![vec![conta("Água", Some("2026-09-16"), None), conta("Luz", Some("2026-09-10"), None)]];
        let aviso = alerta_vencimentos(&listas, hoje).unwrap();
        assert_eq!(aviso.titulo, "2 contas vencendo");
        assert_eq!(aviso.corpo, "Luz venceu há 5 dia(s) · Água vence em 1 dia(s)");
    }

    #[test]
    fn alerta_vencimentos_resume_apos_o_limite_de_tres() {
        let hoje = data(2026, 9, 15);
        let listas = vec![vec![
            conta("A", Some("2026-09-15"), None),
            conta("B", Some("2026-09-15"), None),
            conta("C", Some("2026-09-15"), None),
            conta("D", Some("2026-09-15"), None),
        ]];
        let aviso = alerta_vencimentos(&listas, hoje).unwrap();
        assert_eq!(aviso.titulo, "4 contas vencendo");
        assert!(aviso.corpo.ends_with("+1 outra(s)"));
    }

    #[test]
    fn alerta_vencimentos_titulo_singular_com_uma_conta() {
        let hoje = data(2026, 9, 15);
        let listas = vec![vec![conta("Água", Some("2026-09-15"), None)]];
        let aviso = alerta_vencimentos(&listas, hoje).unwrap();
        assert_eq!(aviso.titulo, "Conta vencendo");
    }

    #[test]
    fn alerta_notifica_dois_dias_antes_do_fim_do_desconto() {
        let hoje = data(2025, 12, 3);
        let mut c = conta("Clube Exemplo", Some("2025-12-10"), None);
        c.desconto_ate = Some("2025-12-05".into());
        c.desconto_valor = Some(19000);
        let listas = vec![vec![c]];
        let aviso = alerta_vencimentos(&listas, hoje).unwrap();
        assert_eq!(aviso.titulo, "Desconto expirando");
        assert_eq!(aviso.corpo, "Clube Exemplo desconto termina em 2 dia(s)");
    }

    #[test]
    fn alerta_notifica_no_dia_do_fim_do_desconto() {
        let hoje = data(2025, 12, 5);
        let mut c = conta("Clube Exemplo", Some("2025-12-10"), None);
        c.desconto_ate = Some("2025-12-05".into());
        let listas = vec![vec![c]];
        let aviso = alerta_vencimentos(&listas, hoje).unwrap();
        assert_eq!(aviso.titulo, "Desconto expirando");
        assert_eq!(aviso.corpo, "Clube Exemplo desconto termina hoje");
    }

    #[test]
    fn alerta_nao_notifica_desconto_a_mais_de_dois_dias() {
        let hoje = data(2025, 12, 2); // 3 dias antes do desconto, 8 dias antes do vencimento
        let mut c = conta("Clube Exemplo", Some("2025-12-10"), None);
        c.desconto_ate = Some("2025-12-05".into());
        let listas = vec![vec![c]];
        assert!(alerta_vencimentos(&listas, hoje).is_none());
    }

    #[test]
    fn alerta_ignora_desconto_de_conta_paga() {
        let hoje = data(2025, 12, 4);
        let mut c = conta("Clube Exemplo", Some("2025-12-10"), Some("pago"));
        c.desconto_ate = Some("2025-12-05".into());
        let listas = vec![vec![c]];
        assert!(alerta_vencimentos(&listas, hoje).is_none());
    }

    #[test]
    fn alerta_vencimento_fim_de_semana_e_carnaval_conta_dias_corridos() {
        let hoje_segunda = data(2026, 10, 12);
        let c1 = conta("Condomínio", Some("2026-10-10"), None);
        let aviso1 = alerta_vencimentos(&[vec![c1]], hoje_segunda).unwrap();
        assert!(aviso1.corpo.contains("venceu há 2 dia(s)"));

        let hoje_quarta = data(2027, 2, 10);
        let c2 = conta("Energia", Some("2027-02-09"), None);
        let aviso2 = alerta_vencimentos(&[vec![c2]], hoje_quarta).unwrap();
        assert!(aviso2.corpo.contains("venceu há 1 dia(s)"));
    }

    #[test]
    fn alerta_b3_dia_4_nao_avisa() {
        assert!(alerta_b3(data(2026, 11, 4), None).is_none());
    }

    #[test]
    fn alerta_b3_dia_5_sem_importacao_avisa() {
        let a = alerta_b3(data(2026, 11, 5), Some(data(2026, 10, 10))).unwrap();
        assert_eq!(a.titulo, "Baixe a Movimentação da B3");
    }

    #[test]
    fn alerta_b3_importacao_no_dia_5_apaga() {
        assert!(alerta_b3(data(2026, 11, 20), Some(data(2026, 11, 5))).is_none());
    }

    #[test]
    fn alerta_b3_importacao_no_dia_4_nao_conta_para_o_mes() {
        assert!(alerta_b3(data(2026, 11, 5), Some(data(2026, 11, 4))).is_some());
    }

    #[test]
    fn alerta_b3_virada_de_ano() {
        assert!(alerta_b3(data(2027, 1, 5), Some(data(2026, 12, 28))).is_some());
        assert!(alerta_b3(data(2027, 1, 6), Some(data(2027, 1, 5))).is_none());
    }

    #[test]
    fn contrato_notificacoes_so_inteiros() {
        assert_contrato(&NotificacoesStatus { ligadas: true }, &["ligadas"]);
    }

    async fn pool_migrado() -> sqlx::SqlitePool {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .connect("sqlite::memory:")
            .await
            .expect("pool sqlite em memória deve abrir");
        sqlx::migrate!("./migrations").run(&pool).await.expect("migration deve rodar sem erro");
        pool
    }

    #[tokio::test]
    async fn despachar_aviso_nao_marca_dia_quando_envio_falha_e_marca_no_sucesso() {
        let pool = pool_migrado().await;
        let hoje = "2026-11-25";

        despachar_aviso(&pool, CHAVE_ULTIMO_AVISO, hoje, || Err("serviço indisponível")).await;
        assert_eq!(ler_config(&pool, CHAVE_ULTIMO_AVISO).await.unwrap(), None);

        despachar_aviso(&pool, CHAVE_ULTIMO_AVISO, hoje, || Ok::<(), &str>(())).await;
        assert_eq!(ler_config(&pool, CHAVE_ULTIMO_AVISO).await.unwrap().as_deref(), Some(hoje));
    }

    #[tokio::test]
    async fn ja_avisado_hoje_propaga_erro_de_leitura_sqlite() {
        let pool = sqlx::sqlite::SqlitePoolOptions::new().connect("sqlite::memory:").await.unwrap();
        let res = ja_avisado_hoje(&pool, CHAVE_ULTIMO_AVISO, "2026-11-25").await;
        assert!(res.is_err());
    }
}
