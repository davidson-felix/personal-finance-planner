//! Monta o `ProtecaoStatusDto`: uma leitura de `vw_protecao_atual`, uma da `seguranca` e o estado em memória.
//! Não lê `vw_protecao_camadas_versoes`, o cabeçalho do arquivo nem o Cofre (-R9): fica no caminho quente da tela.

use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};

use chrono::{DateTime, Duration, Utc};
use sqlx::SqlitePool;

use super::banco_cifrado::{ligado_em, ChaveBanco};
use super::contrato::{
    BackupCifradoStatusDto, BancoCifradoStatusDto, BloqueioInatividadeStatusDto, CapturaBloqueadaStatusDto,
    DiscoProtegidoStatusDto, ModoPrivacidadeStatusDto, PastasSegurasStatusDto, ProtecaoStatusDto,
    ResumoIAStatusDto,
};
use super::erro::ProtecaoErro;
use crate::seguranca::consultar_registro;

/// Quantas camadas existem. Vem do Rust para o front nunca escrever o número (P8 §1.1).
pub(crate) const TOTAL_CAMADAS: i64 = 8;

/// O teste de restauração do backup cifrado vale por 7 dias (P6 §4.3). A camada 7 e o pré-requisito do banco cifrado
/// (camada 3) usam este mesmo número.
pub(crate) const VALIDADE_BACKUP_CIFRADO_DIAS: i64 = 7;
const VALIDADE_DO_TESTE: Duration = Duration::days(VALIDADE_BACKUP_CIFRADO_DIAS);

const MINUTOS_PADRAO: i64 = 15;
const MINUTOS_PERMITIDOS: [i64; 3] = [1, 5, 15];

const SQL_LER_ATUAL: &str = "SELECT disco_protegido_declarado, pastas_seguras_ativo, modo_privacidade_ligado, \
     modo_privacidade_sempre_oculto, captura_bloqueada_ativo, inatividade_bloqueio_ativo, \
     inatividade_travar_bandeja, resumo_ia_ativo, disco_declarado_em, pastas_verificadas_em, \
     pastas_ultimo_resultado, backup_cifrado_testado_em FROM vw_protecao_atual";

/// Último teste de restauração que deu certo. Exportar sem testar, ou um teste que falhou, não entram.
const SQL_ULTIMO_TESTE_OK: &str = "SELECT MAX(registrado_em) FROM protecao_log \
     WHERE camada = 'backupCifrado' AND acao = 'testar' AND detalhes = 'teste_restauracao_ok'";

const SQL_LER_MINUTOS: &str = "SELECT minutos_auto_trava FROM seguranca WHERE id = 1";

/// O que só existe em memória: preenchido pela rotina de abertura do banco (item 9 do). Até lá, nasce
/// «banco aberto, nada pendente».
#[derive(Default)]
pub struct ProtecaoState {
    pub(crate) banco_cifrado: AtomicBool,
    /// A chave do banco cifrado desta sessão (a que o boot tirou do Cofre). Nunca muda: a troca do arquivo só
    /// acontece no boot. Os backups do dia, cifrados com ela, precisam dela para validar, listar e restaurar.
    chave_do_banco: std::sync::OnceLock<ChaveBanco>,
    pub(crate) migracao_pendente: AtomicU8,
    /// A janela está mesmo com `WDA_MONITOR` (conferido no sistema). Só `captura.rs` escreve.
    pub(crate) captura_efetiva: AtomicBool,
    /// Rotas do app achadas dentro de nuvem na última varredura. Só `pastas.rs` escreve; nunca vai ao banco (R6).
    pub(crate) pastas_afetadas: std::sync::Mutex<Vec<String>>,
}

impl ProtecaoState {
    /// Estado de um boot que abriu o banco com (`Some`) ou sem (`None`) chave.
    pub fn com_chave(chave: Option<ChaveBanco>) -> Self {
        let estado = ProtecaoState::default();
        if let Some(chave) = chave {
            estado.banco_cifrado.store(true, Ordering::Release);
            let _ = estado.chave_do_banco.set(chave);
        }
        estado
    }

    pub fn chave_do_banco(&self) -> Option<&ChaveBanco> {
        self.chave_do_banco.get()
    }
}

/// `true` se o último teste de restauração que deu certo tem no máximo 7 dias (e não é do futuro).
pub(crate) async fn backup_cifrado_em_dia(pool: &SqlitePool, agora: DateTime<Utc>) -> Result<bool, ProtecaoErro> {
    let testado_em: Option<String> = sqlx::query_scalar(SQL_ULTIMO_TESTE_OK).fetch_one(pool).await?;
    Ok(teste_em_dia(testado_em.as_deref(), agora))
}

/// Instante do último teste de restauração que deu certo (qualquer idade), `None` se nunca houve.
pub(crate) async fn ultimo_teste_ok(pool: &SqlitePool) -> Result<Option<DateTime<Utc>>, ProtecaoErro> {
    let testado_em: Option<String> = sqlx::query_scalar(SQL_ULTIMO_TESTE_OK).fetch_one(pool).await?;
    Ok(testado_em
        .and_then(|texto| DateTime::parse_from_rfc3339(&texto).ok())
        .map(|instante| instante.with_timezone(&Utc)))
}

#[derive(sqlx::FromRow)]
struct LinhaAtual {
    disco_protegido_declarado: i64,
    pastas_seguras_ativo: i64,
    modo_privacidade_ligado: i64,
    modo_privacidade_sempre_oculto: i64,
    captura_bloqueada_ativo: i64,
    inatividade_bloqueio_ativo: i64,
    inatividade_travar_bandeja: i64,
    resumo_ia_ativo: i64,
    disco_declarado_em: Option<String>,
    pastas_verificadas_em: Option<String>,
    pastas_ultimo_resultado: Option<String>,
    backup_cifrado_testado_em: Option<String>,
}

/// Tempo salvo na `seguranca` fora de 1/5/15 (a coluna aceita até 1440) volta ao padrão na tela, sem escrever.
fn minutos_exibidos(gravado: Option<i64>) -> i64 {
    gravado.filter(|m| MINUTOS_PERMITIDOS.contains(m)).unwrap_or(MINUTOS_PADRAO)
}

pub(crate) fn minutos_validos(minutos: i64) -> bool {
    MINUTOS_PERMITIDOS.contains(&minutos)
}

fn teste_em_dia(testado_em: Option<&str>, agora: DateTime<Utc>) -> bool {
    testado_em.and_then(|texto| DateTime::parse_from_rfc3339(texto).ok()).is_some_and(|instante| {
        let idade = agora.signed_duration_since(instante.with_timezone(&Utc));
        idade >= Duration::zero() && idade <= VALIDADE_DO_TESTE
    })
}

/// `pasta_sincronizada_*` é alerta; `pastas_ok` e o resto não.
fn alerta_de_pastas(ultimo_resultado: Option<String>) -> Option<String> {
    ultimo_resultado.filter(|codigo| codigo.starts_with("pasta_sincronizada_"))
}

pub(crate) async fn montar_status(
    pool: &SqlitePool,
    estado: &ProtecaoState,
    agora: DateTime<Utc>,
) -> Result<ProtecaoStatusDto, ProtecaoErro> {
    let linha: LinhaAtual = sqlx::query_as(SQL_LER_ATUAL).fetch_one(pool).await?;
    let minutos: Option<i64> = sqlx::query_scalar(SQL_LER_MINUTOS).fetch_optional(pool).await?;

    let banco_cifrado = estado.banco_cifrado.load(Ordering::Acquire);
    let migracao_pendente = estado.migracao_pendente.load(Ordering::Acquire) != 0;
    let teste_valido = teste_em_dia(linha.backup_cifrado_testado_em.as_deref(), agora);
    // -R4: «ligada» só com a janela conferida; o flag sozinho vira «Não aplicada».
    let captura_flag = linha.captura_bloqueada_ativo != 0;
    let captura_ativa = captura_flag && estado.captura_efetiva.load(Ordering::Acquire);

    // Sem PIN em Bloqueio nada trava: o flag fica gravado (religar o PIN o devolve), mas a camada não conta nem aparece ligada.
    let pin_ativo = consultar_registro(pool).await?.is_some_and(|registro| registro.ativo);
    let inatividade_ligada = linha.inatividade_bloqueio_ativo != 0 && pin_ativo;

    let ligadas = [
        linha.disco_protegido_declarado != 0,
        linha.pastas_seguras_ativo != 0,
        banco_cifrado,
        linha.modo_privacidade_ligado != 0,
        captura_ativa,
        inatividade_ligada,
        teste_valido,
        linha.resumo_ia_ativo != 0,
    ];

    Ok(ProtecaoStatusDto {
        total_camadas: TOTAL_CAMADAS,
        camadas_ligadas: ligadas.iter().filter(|ligada| **ligada).count() as i64,
        disco_protegido: DiscoProtegidoStatusDto {
            ativo: linha.disco_protegido_declarado != 0,
            declarado_em: linha.disco_declarado_em,
        },
        pastas_seguras: PastasSegurasStatusDto {
            ativo: linha.pastas_seguras_ativo != 0,
            ultima_verificacao: linha.pastas_verificadas_em,
            alerta_sincronizacao: alerta_de_pastas(linha.pastas_ultimo_resultado),
            pastas_afetadas: estado.pastas_afetadas.lock().map(|p| p.clone()).unwrap_or_default(),
        },
        banco_cifrado: BancoCifradoStatusDto {
            ativo: banco_cifrado,
            ativado_em: if banco_cifrado { ligado_em(pool).await? } else { None },
            backup_recente_disponivel: teste_valido,
            migracao_pendente,
        },
        modo_privacidade: ModoPrivacidadeStatusDto {
            ativo: linha.modo_privacidade_ligado != 0,
            sempre_abrir_oculto: linha.modo_privacidade_sempre_oculto != 0,
        },
        captura_bloqueada: CapturaBloqueadaStatusDto {
            ativo: captura_ativa,
            nao_aplicada: captura_flag && !captura_ativa,
        },
        bloqueio_inatividade: BloqueioInatividadeStatusDto {
            ativo: inatividade_ligada,
            minutos: minutos_exibidos(minutos),
            travar_na_bandeja: linha.inatividade_travar_bandeja != 0,
        },
        backup_cifrado: BackupCifradoStatusDto {
            ultimo_teste_em: linha.backup_cifrado_testado_em,
            valido_para_banco_cifrado: teste_valido,
        },
        resumo_ia: ResumoIAStatusDto {
            ativo: linha.resumo_ia_ativo != 0,
            caminho_arquivo: super::resumo_ia::caminho_gravado(pool).await?,
        },
    })
}

#[cfg(test)]
mod tests {
    use chrono::TimeZone;

    use super::*;
    use crate::protecao::apoio_de_teste::pool_migrado;

    fn agora() -> DateTime<Utc> {
        Utc.with_ymd_and_hms(2026, 10, 15, 12, 0, 0).single().unwrap_or_default()
    }

    async fn registrar_teste_de_backup(pool: &SqlitePool, quando: &str) {
        sqlx::query(
            "INSERT INTO protecao_log (camada, acao, detalhes, registrado_em) \
             VALUES ('backupCifrado', 'testar', 'teste_restauracao_ok', ?)",
        )
        .bind(quando)
        .execute(pool)
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn banco_recem_migrado_mostra_so_pastas_ligada_e_8_camadas() {
        let pool = pool_migrado(2).await;

        let status = montar_status(&pool, &ProtecaoState::default(), agora()).await.unwrap();

        assert_eq!(status.total_camadas, 8);
        assert_eq!(status.camadas_ligadas, 1, "só `pastas_seguras_ativo` nasce ligado (P7)");
        assert!(status.pastas_seguras.ativo);
        assert!(!status.banco_cifrado.ativo && !status.banco_cifrado.migracao_pendente);
        assert_eq!(status.bloqueio_inatividade.minutos, 15);
        assert_eq!(status.backup_cifrado.ultimo_teste_em, None);
    }

    #[tokio::test]
    async fn teste_de_restauracao_vale_ate_7_dias_e_conta_como_camada() {
        let pool = pool_migrado(2).await;
        registrar_teste_de_backup(&pool, "2026-10-08T12:00:00.000Z").await;

        let no_limite = montar_status(&pool, &ProtecaoState::default(), agora()).await.unwrap();
        assert!(no_limite.backup_cifrado.valido_para_banco_cifrado);
        assert!(no_limite.banco_cifrado.backup_recente_disponivel);
        assert_eq!(no_limite.camadas_ligadas, 2);

        let depois = agora() + Duration::seconds(1);
        let vencido = montar_status(&pool, &ProtecaoState::default(), depois).await.unwrap();
        assert!(!vencido.backup_cifrado.valido_para_banco_cifrado);
        assert_eq!(vencido.camadas_ligadas, 1);
        assert_eq!(vencido.backup_cifrado.ultimo_teste_em.as_deref(), Some("2026-10-08T12:00:00.000Z"));
    }

    #[tokio::test]
    async fn teste_com_data_no_futuro_nao_vale() {
        let pool = pool_migrado(2).await;
        registrar_teste_de_backup(&pool, "2026-10-16T12:00:00.000Z").await;

        let status = montar_status(&pool, &ProtecaoState::default(), agora()).await.unwrap();

        assert!(!status.backup_cifrado.valido_para_banco_cifrado);
    }

    #[tokio::test]
    async fn estado_em_memoria_entra_no_dto_e_no_placar() {
        let pool = pool_migrado(2).await;
        let estado = ProtecaoState::default();
        estado.banco_cifrado.store(true, Ordering::Release);
        estado.migracao_pendente.store(1, Ordering::Release);

        let status = montar_status(&pool, &estado, agora()).await.unwrap();

        assert!(status.banco_cifrado.ativo && status.banco_cifrado.migracao_pendente);
        assert_eq!(status.camadas_ligadas, 2);
    }

    /// T-A10: para cada combinação dos 8 flags, o placar é a quantidade de flags em 1 e nunca passa de 8.
    #[tokio::test]
    async fn placar_soma_bate_com_as_camadas_ligadas_em_todas_as_256_combinacoes() {
        let pool = pool_migrado(2).await;
        // A inatividade só conta com PIN ativo em Bloqueio (sem ele nada trava).
        let pin =
            crate::seguranca::SegurancaDefinir { senha_nova: crate::seguranca::Senha::de("1234"), senha_atual: None };
        crate::seguranca::definir_seguranca(
            &pool,
            pin,
            &crate::protecao::apoio_de_teste::parametros(std::time::Duration::ZERO),
        )
        .await
        .unwrap();
        registrar_teste_de_backup(&pool, "2026-10-08T12:00:00.000Z").await;
        for combinacao in 0u32..256 {
            // Bits 0..=5: disco, pastas, privacidade, captura, inatividade e resumo; 6: banco cifrado;
            // 7: backup testado dentro dos 7 dias. O resumo exige caminho gravado (CHECK da tabela).
            let ligado = |bit: u32| combinacao & (1 << bit) != 0;
            sqlx::query(
                "UPDATE protecao_config SET disco_protegido_declarado = ?, pastas_seguras_ativo = ?, \
                 modo_privacidade_ligado = ?, captura_bloqueada_ativo = ?, inatividade_bloqueio_ativo = ?, \
                 resumo_ia_ativo = ?, resumo_ia_caminho = 'resumo-ia.json' WHERE id = 1",
            )
            .bind(i32::from(ligado(0)))
            .bind(i32::from(ligado(1)))
            .bind(i32::from(ligado(2)))
            .bind(i32::from(ligado(3)))
            .bind(i32::from(ligado(4)))
            .bind(i32::from(ligado(5)))
            .execute(&pool)
            .await
            .unwrap();
            let estado = ProtecaoState::default();
            estado.banco_cifrado.store(ligado(6), Ordering::Release);
            estado.captura_efetiva.store(true, Ordering::Release);
            let quando = if ligado(7) { agora() } else { agora() + Duration::days(8) };

            let status = montar_status(&pool, &estado, quando).await.unwrap();

            assert_eq!(status.total_camadas, 8);
            assert_eq!(status.camadas_ligadas, i64::from(combinacao.count_ones()), "combinação {combinacao:#010b}");
            assert!(status.camadas_ligadas <= status.total_camadas);
        }
    }

    #[tokio::test]
    async fn alerta_de_pasta_so_vem_de_resultado_pasta_sincronizada() {
        let pool = pool_migrado(2).await;
        for (detalhe, quando) in
            [("pasta_sincronizada_onedrive", "2026-10-14T10:00:00.000Z"), ("pastas_ok", "2026-10-15T09:00:00.000Z")]
        {
            sqlx::query(
                "INSERT INTO protecao_log (camada, acao, detalhes, registrado_em) VALUES ('pastasSeguras','verificar',?,?)",
            )
            .bind(detalhe)
            .bind(quando)
            .execute(&pool)
            .await
            .unwrap();
        }

        let limpo = montar_status(&pool, &ProtecaoState::default(), agora()).await.unwrap();
        assert_eq!(limpo.pastas_seguras.alerta_sincronizacao, None);
        assert_eq!(limpo.pastas_seguras.ultima_verificacao.as_deref(), Some("2026-10-15T09:00:00.000Z"));

        sqlx::query(
            "INSERT INTO protecao_log (camada, acao, detalhes, registrado_em) \
             VALUES ('pastasSeguras','verificar','pasta_sincronizada_dropbox','2026-10-15T11:00:00.000Z')",
        )
        .execute(&pool)
        .await
        .unwrap();
        let alerta = montar_status(&pool, &ProtecaoState::default(), agora()).await.unwrap();
        assert_eq!(alerta.pastas_seguras.alerta_sincronizacao.as_deref(), Some("pasta_sincronizada_dropbox"));
    }

    #[tokio::test]
    async fn minutos_fora_de_1_5_15_voltam_ao_padrao_sem_escrever() {
        let pool = pool_migrado(2).await;
        sqlx::query(
            "INSERT INTO seguranca (id, ativo, salt_hex, hash_hex, iteracoes, minutos_auto_trava) \
             VALUES (1, 1, 'aa', 'bb', 1000, 7)",
        )
        .execute(&pool)
        .await
        .unwrap();

        let status = montar_status(&pool, &ProtecaoState::default(), agora()).await.unwrap();

        assert_eq!(status.bloqueio_inatividade.minutos, 15);
        let gravado: i64 =
            sqlx::query_scalar("SELECT minutos_auto_trava FROM seguranca WHERE id = 1").fetch_one(&pool).await.unwrap();
        assert_eq!(gravado, 7);
    }

    #[test]
    fn sql_do_status_nao_le_a_view_de_versoes() {
        assert!(!SQL_LER_ATUAL.contains("versoes"), "P10: a janela LEAD varre o log inteiro");
    }
}
