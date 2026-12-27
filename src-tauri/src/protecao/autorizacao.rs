//! Autorização para desligar camadas (P10 item 2). Só traduz o resultado de `seguranca::conferir_registro`
//! em erro tipado: a espera de 1 s para PIN errado já mora lá (-R7), então nada aqui dorme.

use sqlx::SqlitePool;

use super::erro::{Codigo, ProtecaoErro};
use crate::seguranca::{conferir_registro, consultar_registro, mensagem_de_bloqueio, Conferencia, Parametros, Senha};

/// Confere o PIN de bloqueio. Registro ausente ou inativo => `PIN_NAO_CONFIGURADO`, mesmo que o pedido
/// traga um PIN: sem bloqueio não há o que conferir, e `verificar_senha` aprovaria tudo (B4 do).
pub(crate) async fn exigir_pin(pool: &SqlitePool, pin: Option<Senha>, p: &Parametros) -> Result<(), ProtecaoErro> {
    let registro = match consultar_registro(pool).await? {
        Some(registro) if registro.ativo => registro,
        _ => return Err(Codigo::PinNaoConfigurado.into()),
    };
    let pin = pin.ok_or(Codigo::PinObrigatorio)?;
    let _ = registro;
    match conferir_registro(pool, pin, p).await {
        Ok(Conferencia::Certa) => Ok(()),
        Ok(Conferencia::Errada) => Err(Codigo::PinIncorreto.into()),
        // Bloqueio por erros seguidos: o mesmo código do PIN errado, com o tempo que falta na mensagem.
        Ok(Conferencia::Bloqueada(s)) => {
            Err(ProtecaoErro { codigo: Codigo::PinIncorreto.texto(), mensagem: mensagem_de_bloqueio(s) })
        }
        Err(detalhe) => {
            // A vaga ou a thread falhou: o texto não vai para a tela, só o fato.
            tracing::warn!(origem = "pin", %detalhe, "falha ao conferir o PIN");
            Err(Codigo::ErroInterno.into())
        }
    }
}

/// Ligar nunca pede PIN; desligar sempre pede. O PIN é conferido antes de qualquer trava de camada (R-C4).
pub(crate) async fn autorizar_alternancia(
    pool: &SqlitePool,
    ativar: bool,
    pin: Option<Senha>,
    p: &Parametros,
) -> Result<(), ProtecaoErro> {
    if ativar {
        Ok(())
    } else {
        exigir_pin(pool, pin, p).await
    }
}

#[cfg(test)]
mod tests {
    use std::time::{Duration, Instant};

    use super::*;
    use crate::protecao::apoio_de_teste::{parametros, pool_migrado};
    use crate::seguranca::{definir_seguranca, SegurancaDefinir};

    async fn com_pin(pin: &str) -> SqlitePool {
        let pool = pool_migrado(5).await;
        let dados = SegurancaDefinir { senha_nova: Senha::de(pin), senha_atual: None };
        definir_seguranca(&pool, dados, &parametros(Duration::ZERO)).await.expect("PIN de teste deve gravar");
        pool
    }

    fn codigo(resultado: Result<(), ProtecaoErro>) -> &'static str {
        resultado.expect_err("era para recusar").codigo
    }

    #[tokio::test]
    async fn sem_registro_de_pin_devolve_pin_nao_configurado_mesmo_com_pin_no_pedido() {
        let pool = pool_migrado(5).await;

        let resultado = exigir_pin(&pool, Some(Senha::de("1234")), &parametros(Duration::ZERO)).await;

        assert_eq!(codigo(resultado), "PIN_NAO_CONFIGURADO");
    }

    #[tokio::test]
    async fn bloqueio_desativado_tambem_devolve_pin_nao_configurado() {
        let pool = com_pin("1234").await;
        sqlx::query("UPDATE seguranca SET ativo = 0 WHERE id = 1").execute(&pool).await.unwrap();

        let resultado = exigir_pin(&pool, Some(Senha::de("1234")), &parametros(Duration::ZERO)).await;

        assert_eq!(codigo(resultado), "PIN_NAO_CONFIGURADO");
    }

    #[tokio::test]
    async fn pin_ausente_com_bloqueio_ativo_devolve_pin_obrigatorio() {
        let pool = com_pin("1234").await;

        let resultado = exigir_pin(&pool, None, &parametros(Duration::ZERO)).await;

        assert_eq!(codigo(resultado), "PIN_OBRIGATORIO");
    }

    #[tokio::test]
    async fn pin_certo_passa() {
        let pool = com_pin("1234").await;

        exigir_pin(&pool, Some(Senha::de("1234")), &parametros(Duration::ZERO)).await.expect("PIN certo");
    }

    #[tokio::test]
    async fn pin_errado_e_pin_fora_do_formato_dao_o_mesmo_erro() {
        let pool = com_pin("1234").await;
        let gigante = "1234".repeat(1_000_000);

        for pin in ["4321", "12", gigante.as_str()] {
            let resultado = exigir_pin(&pool, Some(Senha::de(pin)), &parametros(Duration::ZERO)).await;
            assert_eq!(codigo(resultado), "PIN_INCORRETO");
        }
    }

    ///-R7: o atraso mora em `conferir_registro`; repetir o `sleep` aqui faria o usuário esperar 2 s.
    #[tokio::test]
    async fn pin_errado_espera_uma_vez_so() {
        let pool = com_pin("1234").await;
        let espera = Duration::from_millis(400);

        let inicio = Instant::now();
        let resultado = exigir_pin(&pool, Some(Senha::de("4321")), &parametros(espera)).await;
        let gasto = inicio.elapsed();

        assert_eq!(codigo(resultado), "PIN_INCORRETO");
        assert!(gasto >= espera, "a espera do freio de força bruta sumiu: {gasto:?}");
        assert!(gasto < espera * 2, "a espera foi cobrada duas vezes: {gasto:?}");
    }

    #[tokio::test]
    async fn ligar_nunca_pede_pin() {
        let pool = com_pin("1234").await;
        let espera = Duration::from_millis(400);

        let inicio = Instant::now();
        autorizar_alternancia(&pool, true, None, &parametros(espera)).await.expect("ligar sem PIN");
        autorizar_alternancia(&pool, true, Some(Senha::de("errado")), &parametros(espera))
            .await
            .expect("ligar não confere o PIN, nem o errado");

        assert!(inicio.elapsed() < espera, "ligar não pode passar pelo freio do PIN");
    }

    #[tokio::test]
    async fn ligar_funciona_ate_sem_pin_configurado() {
        let pool = pool_migrado(5).await;

        autorizar_alternancia(&pool, true, None, &parametros(Duration::ZERO)).await.expect("ligar sem PIN");
    }

    #[tokio::test]
    async fn desligar_exige_o_pin() {
        let pool = com_pin("1234").await;
        let p = parametros(Duration::ZERO);

        assert_eq!(codigo(autorizar_alternancia(&pool, false, None, &p).await), "PIN_OBRIGATORIO");
        assert_eq!(codigo(autorizar_alternancia(&pool, false, Some(Senha::de("0000")), &p).await), "PIN_INCORRETO");
        autorizar_alternancia(&pool, false, Some(Senha::de("1234")), &p).await.expect("PIN certo");
    }
}
