//! Chave de recuperação do PIN e interruptores de segurança.
//!
//! A chave tem 20 símbolos de um alfabeto de 32 (100 bits), nasce com `getrandom` e só existe em texto na resposta
//! que a mostra uma vez: no banco fica o hash, pela mesma rotina do PIN (`cofre::gerar`/`confere`). Usar a chave
//! troca o PIN, zera o contador de erros e **gera outra chave**. A chave do banco (Cofre do Windows) não depende do
//! PIN, então recuperar nunca perde dado. Desligar a recuperação apaga o hash: depois disso PIN esquecido não tem volta.

use serde::Deserialize;
use sqlx::SqlitePool;
use zeroize::{Zeroize, Zeroizing};

use super::{
    cofre, destravar, erro_interno, exigir_senha_atual, exigir_senha_atual_sem_trava, ler_registro, Parametros, Senha,
    TENTATIVAS,
};

/// recuperacao_ativa, salt, hash e iterações da chave de recuperação.
type LinhaDaRecuperacao = (i64, i64, Option<String>, Option<String>, Option<i64>);

const ALFABETO: &[u8; 32] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const SIMBOLOS: usize = 20;

pub(crate) const RECUPERACAO_DESLIGADA: &str =
    "A recuperação do PIN está desligada. Sem a chave não há como recuperar.";
pub(crate) const CHAVE_INCORRETA: &str = "Chave de recuperação incorreta.";
const SEM_PIN: &str = "Defina um PIN antes de gerar a chave de recuperação.";

/// `XXXXX-XXXXX-XXXXX-XXXXX`: 20 símbolos, cada um de 5 bits (`byte & 31` é uniforme porque 256 é múltiplo de 32).
fn gerar_chave() -> Result<String, String> {
    let mut bytes = [0u8; SIMBOLOS];
    getrandom::fill(&mut bytes).map_err(|e| format!("gerador aleatório do sistema indisponível: {e}"))?;
    let simbolos: Vec<char> = bytes.iter().map(|b| ALFABETO[usize::from(b & 31)] as char).collect();
    bytes.zeroize();
    Ok(simbolos.chunks(5).map(|grupo| grupo.iter().collect::<String>()).collect::<Vec<_>>().join("-"))
}

/// Maiúsculas, sem hífen nem espaço: quem digita ou cola não precisa acertar a formatação. Zerado ao sair
/// de escopo porque passa pela chave digitada na recuperação, não só pela gerada pelo Rust.
fn normalizar(texto: &str) -> Zeroizing<String> {
    Zeroizing::new(texto.chars().filter(|c| !c.is_whitespace() && *c != '-').flat_map(char::to_uppercase).collect())
}

async fn hash_da_chave(chave: Senha, p: &Parametros) -> Result<cofre::Registro, String> {
    let iteracoes = p.iteracoes;
    crate::concorrencia::bloqueante_com_vaga(move || cofre::gerar(&chave, iteracoes)).await?
}

/// Gera uma chave nova, grava só o hash e a devolve (a única vez que ela aparece). Exige o PIN atual.
pub(crate) async fn gerar_recuperacao(pool: &SqlitePool, senha_atual: Senha, p: &Parametros) -> Result<String, String> {
    let _vez = TENTATIVAS.lock().await;
    let registro = ler_registro(pool).await?;
    if !registro.as_ref().is_some_and(|r| r.ativo) {
        return Err(SEM_PIN.into());
    }
    exigir_senha_atual_sem_trava(pool, registro, Some(senha_atual), p).await?;

    let chave = gerar_chave()?;
    let hash = hash_da_chave(Senha::de_texto(&normalizar(&chave)), p).await?;
    sqlx::query(
        "UPDATE seguranca SET recuperacao_ativa = 1, recuperacao_salt_hex = ?, recuperacao_hash_hex = ?, \
         recuperacao_iteracoes = ? WHERE id = 1",
    )
    .bind(hash.salt_hex)
    .bind(hash.hash_hex)
    .bind(i64::from(hash.iteracoes))
    .execute(pool)
    .await
    .map_err(erro_interno)?;
    Ok(chave)
}

/// Desliga a recuperação e apaga o hash. Exige o PIN atual.
pub(crate) async fn desativar_recuperacao(pool: &SqlitePool, senha_atual: Senha, p: &Parametros) -> Result<(), String> {
    let _vez = TENTATIVAS.lock().await;
    let registro = ler_registro(pool).await?;
    exigir_senha_atual_sem_trava(pool, registro, Some(senha_atual), p).await?;
    let r = sqlx::query(
        "UPDATE seguranca SET recuperacao_ativa = 0, recuperacao_salt_hex = NULL, recuperacao_hash_hex = NULL, \
         recuperacao_iteracoes = NULL WHERE id = 1",
    )
    .execute(pool)
    .await
    .map_err(erro_interno)?;
    exigir_uma_linha(r.rows_affected())
}

/// Troca o PIN pela chave de recuperação, zera o contador e devolve a chave **nova** (a usada deixa de valer).
/// Passa por cima do bloqueio por erros seguidos de propósito, e erra de volta com a espera de 1 s do PIN.
pub(crate) async fn recuperar_pin(
    pool: &SqlitePool,
    codigo: Senha,
    senha_nova: Senha,
    p: &Parametros,
) -> Result<String, String> {
    let _vez = TENTATIVAS.lock().await;
    senha_nova.validar_formato()?;
    let linha: Option<LinhaDaRecuperacao> = sqlx::query_as(
        "SELECT ativo, recuperacao_ativa, recuperacao_salt_hex, recuperacao_hash_hex, recuperacao_iteracoes \
         FROM seguranca WHERE id = 1",
    )
    .fetch_optional(pool)
    .await
    .map_err(erro_interno)?;
    let Some((1, 1, Some(salt_hex), Some(hash_hex), Some(iteracoes))) = linha else {
        return Err(RECUPERACAO_DESLIGADA.into());
    };

    let confere = if codigo.validar_formato().is_err() {
        false
    } else {
        let candidata = Senha::de_texto(&normalizar(&codigo_como_texto(&codigo)));
        crate::concorrencia::bloqueante_com_vaga(move || cofre::confere(&candidata, &salt_hex, &hash_hex, iteracoes))
            .await?
    };
    if !confere {
        tokio::time::sleep(p.espera_senha_errada).await;
        return Err(CHAVE_INCORRETA.into());
    }

    let chave_nova = gerar_chave()?;
    let iteracoes_pin = p.iteracoes;
    let senha_chave_nova = Senha::de_texto(&normalizar(&chave_nova));
    let fut_pin = async move {
        crate::concorrencia::bloqueante_com_vaga(move || cofre::gerar(&senha_nova, iteracoes_pin)).await?
    };
    let fut_chave = hash_da_chave(senha_chave_nova, p);
    let (novo_pin, hash_novo) = tokio::try_join!(fut_pin, fut_chave)?;
    sqlx::query(
        "UPDATE seguranca SET ativo = 1, salt_hex = ?, hash_hex = ?, iteracoes = ?, falhas = 0, bloqueado_ate = NULL, \
         recuperacao_ativa = 1, recuperacao_salt_hex = ?, recuperacao_hash_hex = ?, recuperacao_iteracoes = ? \
         WHERE id = 1",
    )
    .bind(novo_pin.salt_hex)
    .bind(novo_pin.hash_hex)
    .bind(i64::from(novo_pin.iteracoes))
    .bind(hash_novo.salt_hex)
    .bind(hash_novo.hash_hex)
    .bind(i64::from(hash_novo.iteracoes))
    .execute(pool)
    .await
    .map_err(erro_interno)?;
    // Quem recuperou o PIN está com o app aberto.
    destravar();
    Ok(chave_nova)
}

fn codigo_como_texto(codigo: &Senha) -> Zeroizing<String> {
    Zeroizing::new(String::from_utf8_lossy(codigo.bytes()).into_owned())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecuperarDados {
    pub codigo: Senha,
    pub senha_nova: Senha,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpcoesDados {
    #[serde(default)]
    pub limite_ativo: Option<bool>,
    #[serde(default)]
    pub exportar_pede_pin: Option<bool>,
    #[serde(default)]
    pub senha_atual: Option<Senha>,
}

/// Sem a linha de `seguranca` (PIN nunca definido) o `UPDATE` não muda nada: devolver sucesso seria mentira.
fn exigir_uma_linha(afetadas: u64) -> Result<(), String> {
    if afetadas == 1 {
        Ok(())
    } else {
        Err(SEM_PIN.into())
    }
}

/// Liga e desliga os interruptores. Ligar nunca pede PIN; desligar sempre pede (mesma regra das camadas).
pub(crate) async fn definir_opcoes(pool: &SqlitePool, dados: OpcoesDados, p: &Parametros) -> Result<(), String> {
    let OpcoesDados { limite_ativo, exportar_pede_pin, senha_atual } = dados;
    if limite_ativo == Some(false) || exportar_pede_pin == Some(false) {
        let registro = ler_registro(pool).await?;
        exigir_senha_atual(pool, registro, senha_atual, p).await?;
    }
    if let Some(valor) = limite_ativo {
        let r = sqlx::query("UPDATE seguranca SET limite_ativo = ? WHERE id = 1")
            .bind(i64::from(valor))
            .execute(pool)
            .await
            .map_err(erro_interno)?;
        exigir_uma_linha(r.rows_affected())?;
    }
    if let Some(valor) = exportar_pede_pin {
        let r = sqlx::query("UPDATE seguranca SET exportar_pede_pin = ? WHERE id = 1")
            .bind(i64::from(valor))
            .execute(pool)
            .await
            .map_err(erro_interno)?;
        exigir_uma_linha(r.rows_affected())?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::sqlite::SqlitePoolOptions;
    use std::time::Duration;

    const TESTE: Parametros = Parametros { iteracoes: 1_000, espera_senha_errada: Duration::ZERO };

    async fn pool_com_pin(pin: &str) -> SqlitePool {
        let pool = SqlitePoolOptions::new().connect("sqlite::memory:").await.unwrap();
        sqlx::migrate!("./migrations").run(&pool).await.unwrap();
        super::super::definir_seguranca(
            &pool,
            super::super::SegurancaDefinir { senha_nova: Senha::de(pin), senha_atual: None },
            &TESTE,
        )
        .await
        .unwrap();
        pool
    }

    /// Valor de uma coluna de `seguranca` como texto (`None` para NULL), sem montar SQL.
    async fn gravado(pool: &SqlitePool, coluna: &str) -> Option<String> {
        use sqlx::Row;
        let linha = sqlx::query("SELECT * FROM seguranca WHERE id = 1").fetch_one(pool).await.unwrap();
        if let Ok(numero) = linha.try_get::<Option<i64>, _>(coluna) {
            return numero.map(|n| n.to_string());
        }
        linha.try_get::<Option<String>, _>(coluna).unwrap()
    }

    #[test]
    fn chave_tem_20_simbolos_em_4_grupos_do_alfabeto_sem_ambiguidade() {
        let chave = gerar_chave().unwrap();
        assert_eq!(chave.len(), 23);
        assert_eq!(chave.matches('-').count(), 3);
        assert!(chave.chars().filter(|c| *c != '-').all(|c| ALFABETO.contains(&(c as u8))), "{chave}");
        let outras: std::collections::HashSet<String> = (0..100).map(|_| gerar_chave().unwrap()).collect();
        assert_eq!(outras.len(), 100, "cada chave é sorteada de novo");
    }

    #[test]
    fn normalizar_aceita_minusculas_hifens_e_espacos() {
        assert_eq!(normalizar(" abcde-fghjk mnpqr-stuvw ").as_str(), "ABCDEFGHJKMNPQRSTUVW");
    }

    #[tokio::test]
    async fn gerar_exige_o_pin_e_guarda_so_o_hash() {
        let pool = pool_com_pin("1234").await;

        assert!(gerar_recuperacao(&pool, Senha::de("0000"), &TESTE).await.is_err(), "PIN errado não gera chave");
        assert_eq!(gravado(&pool, "recuperacao_hash_hex").await, None);

        let chave = gerar_recuperacao(&pool, Senha::de("1234"), &TESTE).await.unwrap();
        assert!(gravado(&pool, "recuperacao_hash_hex").await.is_some());
        let linhas = sqlx::query("SELECT * FROM seguranca").fetch_all(&pool).await.unwrap();
        let simbolos = normalizar(&chave);
        for linha in &linhas {
            use sqlx::Row;
            for i in 0..linha.len() {
                let texto: String = linha.try_get::<String, _>(i).unwrap_or_default();
                assert!(
                    !texto.contains(&chave) && !texto.contains(simbolos.as_str()),
                    "a chave nunca fica em texto no banco"
                );
            }
        }
    }

    #[tokio::test]
    async fn sem_pin_nao_ha_chave_para_gerar() {
        let pool = SqlitePoolOptions::new().connect("sqlite::memory:").await.unwrap();
        sqlx::migrate!("./migrations").run(&pool).await.unwrap();
        assert!(gerar_recuperacao(&pool, Senha::de("1234"), &TESTE).await.is_err());
    }

    #[tokio::test]
    async fn chave_certa_troca_o_pin_zera_o_bloqueio_e_devolve_outra_chave() {
        let pool = pool_com_pin("1234").await;
        let chave = gerar_recuperacao(&pool, Senha::de("1234"), &TESTE).await.unwrap();
        sqlx::query("UPDATE seguranca SET falhas = 7, bloqueado_ate = '2999-01-01T00:00:00Z' WHERE id = 1")
            .execute(&pool)
            .await
            .unwrap();

        let nova = recuperar_pin(&pool, Senha::de(&chave), Senha::de("9876"), &TESTE).await.unwrap();

        assert_ne!(normalizar(&nova).as_str(), normalizar(&chave).as_str(), "a chave usada some");
        assert_eq!(gravado(&pool, "falhas").await.as_deref(), Some("0"));
        assert_eq!(gravado(&pool, "bloqueado_ate").await, None);
        assert_eq!(super::super::verificar_senha(&pool, Senha::de("9876"), &TESTE).await, Ok(true));
        assert_eq!(super::super::verificar_senha(&pool, Senha::de("1234"), &TESTE).await, Ok(false));
        assert!(
            recuperar_pin(&pool, Senha::de(&chave), Senha::de("5555"), &TESTE).await.is_err(),
            "chave velha não vale"
        );
        assert!(recuperar_pin(&pool, Senha::de(&nova), Senha::de("5555"), &TESTE).await.is_ok(), "a nova vale");
    }

    #[tokio::test]
    async fn chave_aceita_minusculas_e_sem_hifens() {
        let pool = pool_com_pin("1234").await;
        let chave = gerar_recuperacao(&pool, Senha::de("1234"), &TESTE).await.unwrap();
        let digitada = chave.replace('-', "").to_lowercase();
        assert!(recuperar_pin(&pool, Senha::de(&digitada), Senha::de("9876"), &TESTE).await.is_ok());
    }

    #[tokio::test]
    async fn chave_errada_nao_troca_nada() {
        let pool = pool_com_pin("1234").await;
        gerar_recuperacao(&pool, Senha::de("1234"), &TESTE).await.unwrap();

        let erro = recuperar_pin(&pool, Senha::de("AAAAA-AAAAA-AAAAA-AAAAA"), Senha::de("9876"), &TESTE).await;

        assert_eq!(erro, Err(CHAVE_INCORRETA.to_string()));
        assert_eq!(
            super::super::verificar_senha(&pool, Senha::de("1234"), &TESTE).await,
            Ok(true),
            "o PIN velho segue"
        );
    }

    #[tokio::test]
    async fn recuperar_funciona_mesmo_com_o_pin_bloqueado() {
        let pool = pool_com_pin("1234").await;
        let chave = gerar_recuperacao(&pool, Senha::de("1234"), &TESTE).await.unwrap();
        for _ in 0..5 {
            let _ = super::super::verificar_senha(&pool, Senha::de("0000"), &TESTE).await;
        }
        assert!(super::super::verificar_senha(&pool, Senha::de("1234"), &TESTE).await.is_err(), "bloqueado");

        assert!(recuperar_pin(&pool, Senha::de(&chave), Senha::de("9876"), &TESTE).await.is_ok());
        assert_eq!(super::super::verificar_senha(&pool, Senha::de("9876"), &TESTE).await, Ok(true));
    }

    #[tokio::test]
    async fn desligar_a_recuperacao_exige_o_pin_e_apaga_o_hash() {
        let pool = pool_com_pin("1234").await;
        let chave = gerar_recuperacao(&pool, Senha::de("1234"), &TESTE).await.unwrap();

        assert!(desativar_recuperacao(&pool, Senha::de("0000"), &TESTE).await.is_err());
        assert!(gravado(&pool, "recuperacao_hash_hex").await.is_some(), "PIN errado não apaga");

        desativar_recuperacao(&pool, Senha::de("1234"), &TESTE).await.unwrap();
        assert_eq!(gravado(&pool, "recuperacao_hash_hex").await, None);
        assert_eq!(gravado(&pool, "recuperacao_salt_hex").await, None);
        assert_eq!(gravado(&pool, "recuperacao_ativa").await.as_deref(), Some("0"));
        assert_eq!(
            recuperar_pin(&pool, Senha::de(&chave), Senha::de("9876"), &TESTE).await,
            Err(RECUPERACAO_DESLIGADA.to_string())
        );
    }

    #[tokio::test]
    async fn desligar_o_pin_apaga_a_chave_e_religar_nao_a_ressuscita() {
        let pool = pool_com_pin("1234").await;
        let chave = gerar_recuperacao(&pool, Senha::de("1234"), &TESTE).await.unwrap();

        super::super::desativar_seguranca(&pool, Senha::de("1234"), &TESTE).await.unwrap();
        assert_eq!(gravado(&pool, "recuperacao_hash_hex").await, None);
        assert!(recuperar_pin(&pool, Senha::de(&chave), Senha::de("9876"), &TESTE).await.is_err(), "PIN desligado");

        super::super::definir_seguranca(
            &pool,
            super::super::SegurancaDefinir { senha_nova: Senha::de("5555"), senha_atual: None },
            &TESTE,
        )
        .await
        .unwrap();
        assert_eq!(
            recuperar_pin(&pool, Senha::de(&chave), Senha::de("9876"), &TESTE).await,
            Err(RECUPERACAO_DESLIGADA.to_string()),
            "a chave antiga não volta a valer"
        );
    }

    #[tokio::test]
    async fn pin_antigo_lido_antes_da_recuperacao_nao_passa_depois_dela() {
        let pool = pool_com_pin("1234").await;
        let chave = gerar_recuperacao(&pool, Senha::de("1234"), &TESTE).await.unwrap();
        recuperar_pin(&pool, Senha::de(&chave), Senha::de("9876"), &TESTE).await.unwrap();

        let r = super::super::conferir_registro(&pool, Senha::de("1234"), &TESTE).await.unwrap();
        assert_eq!(r, super::super::Conferencia::Errada, "o hash é lido depois de pegar a trava");
    }

    #[tokio::test]
    async fn opcoes_sem_pin_definido_nao_devolvem_sucesso_falso() {
        let pool = SqlitePoolOptions::new().connect("sqlite::memory:").await.unwrap();
        sqlx::migrate!("./migrations").run(&pool).await.unwrap();
        let ligar = OpcoesDados { limite_ativo: Some(true), exportar_pede_pin: None, senha_atual: None };
        assert!(definir_opcoes(&pool, ligar, &TESTE).await.is_err());
        assert!(desativar_recuperacao(&pool, Senha::de("1234"), &TESTE).await.is_err());
    }

    #[tokio::test]
    async fn opcoes_desligar_pede_pin_e_ligar_nao() {
        let pool = pool_com_pin("1234").await;
        let sem_pin = OpcoesDados { limite_ativo: Some(false), exportar_pede_pin: None, senha_atual: None };
        assert!(definir_opcoes(&pool, sem_pin, &TESTE).await.is_err(), "desligar sem PIN");
        assert_eq!(gravado(&pool, "limite_ativo").await.as_deref(), Some("1"));

        let com_pin = OpcoesDados {
            limite_ativo: Some(false),
            exportar_pede_pin: Some(false),
            senha_atual: Some(Senha::de("1234")),
        };
        definir_opcoes(&pool, com_pin, &TESTE).await.unwrap();
        assert_eq!(gravado(&pool, "limite_ativo").await.as_deref(), Some("0"));
        assert_eq!(gravado(&pool, "exportar_pede_pin").await.as_deref(), Some("0"));

        let ligar = OpcoesDados { limite_ativo: Some(true), exportar_pede_pin: Some(true), senha_atual: None };
        definir_opcoes(&pool, ligar, &TESTE).await.unwrap();
        assert_eq!(gravado(&pool, "limite_ativo").await.as_deref(), Some("1"));
        assert_eq!(gravado(&pool, "exportar_pede_pin").await.as_deref(), Some("1"));
    }
}
