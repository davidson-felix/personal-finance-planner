//! Proteção dos dados (8 camadas). Aqui moram a superfície IPC (`protecao_*`) e as duas travas; o erro
//! tipado, o PIN, a escrita atômica de camada e o status vêm dos submódulos. A captura (camada 5) mora em
//! `captura.rs`, a varredura de pastas (camada 2) em `pastas.rs`, o guia do disco (camada 1) em `disco.rs` e o
//! backup cifrado (camada 7) em `backup_cifrado.rs` sobre o formato de `planbak.rs` e o resumo para IA (camada 8) em `resumo_ia.rs`;
//! a camada 3 (banco cifrado em repouso, troca só no boot) em `banco_cifrado.rs`.

pub mod autorizacao;
pub mod backup_cifrado;
pub mod banco_cifrado;
pub mod captura;
pub mod config;
pub mod contrato;
pub mod copias_claras;
pub mod disco;
pub mod erro;
#[cfg(test)]
pub(crate) mod guardioes;
pub mod pastas;
pub mod planbak;
pub mod resumo_ia;
pub mod status;
#[cfg(test)]
mod tests_comandos;
#[cfg(test)]
mod tests_contrato;
#[cfg(test)]
mod tests_copias_claras;

use chrono::{DateTime, Utc};
use sqlx::SqlitePool;
use tauri::{AppHandle, State};
use tokio::sync::Mutex;

use crate::db::Db;
use crate::seguranca::{consultar_registro, Parametros, PRODUCAO};
use config::Interruptor;
use contrato::{
    AlternarCamadaRequisicao, ApagarCopiasClarasResultadoDto, AutenticacaoPinDto, BackupCifradoDto, CamadaProtecaoId,
    CopiasClarasDto, ExportarBackupCifradoDto, InatividadeConfigDto, MigracaoBancoResultadoDto, PrivacidadeConfigDto,
    ProtecaoStatusDto, ResumoIADto, ResumoIAResultadoDto, TestarBackupCifradoDto,
};
use erro::{Codigo, ProtecaoErro};
pub use status::ProtecaoState;
use status::{minutos_validos, montar_status};

/// Estado efetivo de uma camada = linha em `protecao_config` **e** efeito fora do banco (afinidade da
/// janela, espelho atômico da bandeja, arquivo do resumo). Segurada por «aplicar efeito → gravar flag», para
/// dois cliques opostos não deixarem o banco e o sistema discordando (P10 §1). Nunca atravessa `OPERACAO_PESADA`.
pub(crate) static MUDANCA_DE_CAMADA: Mutex<()> = Mutex::const_new(());

/// Cópia/troca do banco (backup cifrado, banco cifrado). Pega com `try_lock` por quem usa (item 7 do).
/// Declarada aqui para a regra de ordem R-C2 já ter dono: as duas travas nunca se aninham.
pub(crate) static OPERACAO_PESADA: Mutex<()> = Mutex::const_new(());

/// Cifra o banco e reinicia o app; a troca do arquivo é do próximo boot (`banco_cifrado.rs`).
#[tauri::command]
pub async fn protecao_banco_cifrar(
    app: AppHandle,
    db: State<'_, Db>,
    estado: State<'_, ProtecaoState>,
    dados: AutenticacaoPinDto,
) -> Result<MigracaoBancoResultadoDto, ProtecaoErro> {
    let cofre: std::sync::Arc<dyn banco_cifrado::CofreBanco> = std::sync::Arc::new(banco_cifrado::CofreDoWindows);
    let pasta = pasta_de_dados(&app)?;
    let ambiente =
        banco_cifrado::Ambiente { pool: &db.0, dados: &pasta, cofre: &cofre, estado: &estado, parametros: &PRODUCAO };
    banco_cifrado::cifrar(&ambiente, Some(dados.pin), Utc::now(), || {
        crate::marcar_abrir_janela_apos_reinicio(&pasta);
        crate::janela::instancia_unica::liberar();
        app.restart()
    })
    .await
}

/// Volta o banco para o arquivo aberto e reinicia o app. Exige o PIN.
#[tauri::command]
pub async fn protecao_banco_decifrar(
    app: AppHandle,
    db: State<'_, Db>,
    estado: State<'_, ProtecaoState>,
    dados: AutenticacaoPinDto,
) -> Result<MigracaoBancoResultadoDto, ProtecaoErro> {
    let cofre: std::sync::Arc<dyn banco_cifrado::CofreBanco> = std::sync::Arc::new(banco_cifrado::CofreDoWindows);
    let pasta = pasta_de_dados(&app)?;
    let ambiente =
        banco_cifrado::Ambiente { pool: &db.0, dados: &pasta, cofre: &cofre, estado: &estado, parametros: &PRODUCAO };
    banco_cifrado::decifrar(&ambiente, Some(dados.pin), || {
        crate::marcar_abrir_janela_apos_reinicio(&pasta);
        crate::janela::instancia_unica::liberar();
        app.restart()
    })
    .await
}

fn pasta_de_dados(app: &AppHandle) -> Result<std::path::PathBuf, ProtecaoErro> {
    use tauri::Manager;
    app.path().app_data_dir().map_err(|_| ProtecaoErro::from(Codigo::ErroInterno))
}

/// Quatro camadas não têm efeito fora do banco e a captura tem o da janela (`captura.rs`); as outras três ligam o
/// próprio comando no item delas. Antes disso, recusa em vez de gravar um flag que a tela mostraria como protegido sem estar.
fn interruptor_da_camada(camada: CamadaProtecaoId) -> Result<Interruptor, ProtecaoErro> {
    match camada {
        CamadaProtecaoId::DiscoProtegido => Ok(Interruptor::DiscoProtegido),
        CamadaProtecaoId::PastasSeguras => Ok(Interruptor::PastasSeguras),
        CamadaProtecaoId::ModoPrivacidade => Ok(Interruptor::ModoPrivacidade),
        CamadaProtecaoId::BloqueioInatividade => Ok(Interruptor::BloqueioInatividade),
        CamadaProtecaoId::CapturaBloqueada => Ok(Interruptor::CapturaBloqueada),
        CamadaProtecaoId::ResumoIA | CamadaProtecaoId::BancoCifrado | CamadaProtecaoId::BackupCifrado => {
            Err(Codigo::ArgumentoInvalido.into())
        }
    }
}

async fn sem_efeito() -> Result<(), ProtecaoErro> {
    Ok(())
}

async fn nada() {}

/// Ordem da R-C1/R-C4: validar a camada → PIN (solta `TENTATIVAS`) → trava de camada → um `UPDATE`.
pub(crate) async fn alternar_camada(
    pool: &SqlitePool,
    estado: &ProtecaoState,
    janela: &dyn captura::AfinidadeJanela,
    requisicao: AlternarCamadaRequisicao,
    parametros: &Parametros,
    agora: DateTime<Utc>,
) -> Result<ProtecaoStatusDto, ProtecaoErro> {
    let AlternarCamadaRequisicao { camada, ativar, pin } = requisicao;
    if camada == CamadaProtecaoId::ResumoIA {
        // Ligar passa pela prévia e grava o arquivo (`protecao_resumo_ia_gravar`); aqui só desliga.
        if ativar {
            return Err(Codigo::ArgumentoInvalido.into());
        }
        autorizacao::autorizar_alternancia(pool, false, pin, parametros).await?;
        resumo_ia::desligar(pool, agora).await?;
        return montar_status(pool, estado, agora).await;
    }
    let interruptor = interruptor_da_camada(camada)?;
    if camada == CamadaProtecaoId::BloqueioInatividade && ativar {
        // Mesma regra de `definir_inatividade`: sem PIN em Bloqueio não há o que travar.
        match consultar_registro(pool).await? {
            Some(registro) if registro.ativo => {}
            _ => return Err(Codigo::PinNaoConfigurado.into()),
        }
    }
    autorizacao::autorizar_alternancia(pool, ativar, pin, parametros).await?;
    if interruptor == Interruptor::CapturaBloqueada {
        captura::definir(pool, estado, janela, ativar).await?;
    } else {
        config::definir_interruptor(pool, interruptor, ativar, sem_efeito, nada).await?;
    }
    montar_status(pool, estado, agora).await
}

/// Minutos (1, 5 ou 15) e «travar ao ir para a bandeja». Sem PIN em Bloqueio não há o que travar.
pub(crate) async fn definir_inatividade(
    pool: &SqlitePool,
    estado: &ProtecaoState,
    dados: InatividadeConfigDto,
    agora: DateTime<Utc>,
) -> Result<ProtecaoStatusDto, ProtecaoErro> {
    if !minutos_validos(dados.minutos) {
        return Err(Codigo::ArgumentoInvalido.into());
    }
    match consultar_registro(pool).await? {
        Some(registro) if registro.ativo => {}
        _ => return Err(Codigo::PinNaoConfigurado.into()),
    }
    config::definir_opcoes_inatividade(pool, dados.minutos, dados.travar_na_bandeja).await?;
    montar_status(pool, estado, agora).await
}

/// «Abrir sempre escondido» só existe com a camada ligada; sem ela o pedido é recusado em vez de gravar um flag morto.
pub(crate) async fn definir_privacidade(
    pool: &SqlitePool,
    estado: &ProtecaoState,
    dados: PrivacidadeConfigDto,
    agora: DateTime<Utc>,
) -> Result<ProtecaoStatusDto, ProtecaoErro> {
    if dados.sempre_abrir_oculto && !config::ler_interruptores(pool).await?.ligado(Interruptor::ModoPrivacidade) {
        return Err(Codigo::ArgumentoInvalido.into());
    }
    config::definir_sempre_oculto(pool, dados.sempre_abrir_oculto).await?;
    montar_status(pool, estado, agora).await
}

#[tauri::command]
pub async fn protecao_status(
    db: State<'_, Db>,
    estado: State<'_, ProtecaoState>,
) -> Result<ProtecaoStatusDto, ProtecaoErro> {
    montar_status(&db.0, &estado, Utc::now()).await
}

#[tauri::command]
pub async fn protecao_camada_alternar(
    app: AppHandle,
    db: State<'_, Db>,
    estado: State<'_, ProtecaoState>,
    requisicao: AlternarCamadaRequisicao,
) -> Result<ProtecaoStatusDto, ProtecaoErro> {
    let janela = captura::da_janela_principal(&app);
    alternar_camada(&db.0, &estado, janela.as_ref(), requisicao, &PRODUCAO, Utc::now()).await
}

#[tauri::command]
pub async fn protecao_inatividade_definir(
    db: State<'_, Db>,
    estado: State<'_, ProtecaoState>,
    dados: InatividadeConfigDto,
) -> Result<ProtecaoStatusDto, ProtecaoErro> {
    definir_inatividade(&db.0, &estado, dados, Utc::now()).await
}

/// «Verificar agora»: a mesma varredura da tarefa de fundo, com o resultado direto no status.
#[tauri::command]
pub async fn protecao_pastas_verificar(
    app: AppHandle,
    db: State<'_, Db>,
    estado: State<'_, ProtecaoState>,
) -> Result<ProtecaoStatusDto, ProtecaoErro> {
    let rotas = pastas::rotas_do_app(&app, &db.0).await?;
    let (ambiente, sistema) = (std::sync::Arc::new(pastas::AmbienteReal), std::sync::Arc::new(pastas::SistemaReal));
    pastas::verificar(&db.0, &estado, ambiente, sistema, rotas, Utc::now()).await
}

fn pasta_dos_cifrados(app: &AppHandle) -> Result<std::path::PathBuf, ProtecaoErro> {
    use tauri::Manager;
    let dados = app.path().app_data_dir().map_err(|_| ProtecaoErro::from(Codigo::ErroInterno))?;
    Ok(backup_cifrado::pasta_em(&dados))
}

/// Recusa a exportação com o app travado ou sem o PIN que o interruptor «pedir PIN ao exportar» exige. Usa os
/// códigos `PIN_OBRIGATORIO` e `PIN_INCORRETO` que a tela já trata, com a mensagem própria de cada caso.
async fn exigir_para_exportar_com_erro_tipado(
    pool: &sqlx::SqlitePool,
    pin: Option<crate::seguranca::Senha>,
) -> Result<(), ProtecaoErro> {
    use crate::seguranca::FalhaAoExportar as Falha;
    crate::seguranca::exigir_para_exportar(pool, pin).await.map_err(|falha| {
        let codigo = match falha {
            Falha::Travado | Falha::PinObrigatorio | Falha::PinObrigatorioAoRestaurar => Codigo::PinObrigatorio,
            Falha::PinIncorreto | Falha::Bloqueado(_) => Codigo::PinIncorreto,
            Falha::Interno(_) => Codigo::ErroInterno,
        };
        if matches!(falha, Falha::Interno(_)) {
            return ProtecaoErro::from(codigo);
        }
        ProtecaoErro { codigo: codigo.texto(), mensagem: falha.mensagem() }
    })
}

/// Exporta o banco vivo para `backups/cifrados/planejador_<data>.planbak`.
#[tauri::command]
pub async fn protecao_backup_cifrado_exportar(
    app: AppHandle,
    db: State<'_, Db>,
    estado: State<'_, ProtecaoState>,
    dados: ExportarBackupCifradoDto,
) -> Result<BackupCifradoDto, ProtecaoErro> {
    exigir_para_exportar_com_erro_tipado(&db.0, dados.pin).await?;
    let pasta = pasta_dos_cifrados(&app)?;
    backup_cifrado::exportar(
        &db.0,
        &pasta,
        dados.frase_senha,
        planbak::CUSTO_PADRAO,
        Utc::now(),
        estado.chave_do_banco(),
    )
    .await
}

/// Testa a restauração de um `.planbak` da pasta pelo nome; o status volta com a data do teste.
#[tauri::command]
pub async fn protecao_backup_cifrado_testar(
    app: AppHandle,
    db: State<'_, Db>,
    estado: State<'_, ProtecaoState>,
    dados: TestarBackupCifradoDto,
) -> Result<ProtecaoStatusDto, ProtecaoErro> {
    let pasta = pasta_dos_cifrados(&app)?;
    let TestarBackupCifradoDto { nome, frase_senha } = dados;
    backup_cifrado::testar(&db.0, &estado, &pasta, &nome, frase_senha, Utc::now()).await
}

#[tauri::command]
pub async fn protecao_backup_cifrado_listar(app: AppHandle) -> Result<Vec<BackupCifradoDto>, ProtecaoErro> {
    backup_cifrado::listar(&pasta_dos_cifrados(&app)?).await
}

/// Contagem e tamanho das cópias em claro de `backups/`, por tipo. Só leitura: não devolve caminho.
#[tauri::command]
pub async fn protecao_copias_claras_listar(app: AppHandle) -> Result<CopiasClarasDto, ProtecaoErro> {
    copias_claras::listar(&pasta_de_dados(&app)?).await
}

/// Apaga as cópias em claro de `backups/` (PIN, banco cifrado e backup cifrado recente). Devolve só contagens.
#[tauri::command]
pub async fn protecao_copias_claras_apagar(
    app: AppHandle,
    db: State<'_, Db>,
    estado: State<'_, ProtecaoState>,
    dados: AutenticacaoPinDto,
) -> Result<ApagarCopiasClarasResultadoDto, ProtecaoErro> {
    copias_claras::apagar(&db.0, &estado, &pasta_de_dados(&app)?, Some(dados.pin), &PRODUCAO, Utc::now()).await
}

/// «Abrir configuração do Windows» do guia do disco: sem argumento, a URI é a da lista fechada de `disco.rs`.
#[tauri::command]
pub async fn protecao_disco_abrir_config(app: AppHandle) -> Result<(), ProtecaoErro> {
    disco::abrir_configuracao(&disco::AbridorDoSistema(&app), disco::URI_CRIPTOGRAFIA_DO_DISPOSITIVO)
}

#[tauri::command]
pub async fn protecao_privacidade_definir(
    db: State<'_, Db>,
    estado: State<'_, ProtecaoState>,
    dados: PrivacidadeConfigDto,
) -> Result<ProtecaoStatusDto, ProtecaoErro> {
    definir_privacidade(&db.0, &estado, dados, Utc::now()).await
}

/// Prévia do `resumo-ia.json`: o payload exato que «Ligar e gravar» escreveria agora. Não grava nada.
#[tauri::command]
pub async fn protecao_resumo_ia_previa(db: State<'_, Db>) -> Result<ResumoIADto, ProtecaoErro> {
    resumo_ia::previa(&db.0, Utc::now()).await
}

/// Liga a camada e grava `resumo-ia.json` na pasta de dados do app (ou atualiza o arquivo já gravado).
#[tauri::command]
pub async fn protecao_resumo_ia_gravar(
    app: AppHandle,
    db: State<'_, Db>,
    pin: Option<crate::seguranca::Senha>,
) -> Result<ResumoIAResultadoDto, ProtecaoErro> {
    use tauri::Manager;
    exigir_para_exportar_com_erro_tipado(&db.0, pin).await?;
    let pasta = app.path().app_data_dir().map_err(|_| ProtecaoErro::from(Codigo::ErroInterno))?;
    let (ambiente, sistema) = (std::sync::Arc::new(pastas::AmbienteReal), std::sync::Arc::new(pastas::SistemaReal));
    resumo_ia::gravar(&db.0, &pasta, ambiente, sistema, Utc::now()).await
}

#[cfg(test)]
pub(crate) mod apoio_de_teste {
    use std::time::Duration;

    use sqlx::sqlite::SqlitePoolOptions;
    use sqlx::SqlitePool;

    use crate::seguranca::Parametros;

    /// `MUDANCA_DE_CAMADA` e `OPERACAO_PESADA` são globais: teste que as segura (ou que confere que estão livres)
    /// não roda ao lado de outro que as usa.
    pub(crate) static UM_POR_VEZ: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

    /// Banco em memória com todas as migrações. `conexoes = 1` reproduz o pool mínimo da regra R-C1.
    pub(crate) async fn pool_migrado(conexoes: u32) -> SqlitePool {
        let pool = SqlitePoolOptions::new()
            .max_connections(conexoes)
            .acquire_timeout(Duration::from_secs(3))
            .connect("sqlite::memory:")
            .await
            .expect("pool sqlite em memória deve abrir");
        sqlx::migrate!("./migrations").run(&pool).await.expect("migration deve rodar sem erro");
        pool
    }

    /// PBKDF2 barato e espera de PIN errado escolhida pelo teste.
    pub(crate) fn parametros(espera_senha_errada: Duration) -> Parametros {
        Parametros { iteracoes: 1_000, espera_senha_errada }
    }
}
