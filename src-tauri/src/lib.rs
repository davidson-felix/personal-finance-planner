// Guard de Mutex vivo no `if let`/`match` inteiro (edição 2021) já causou
// deadlock nas Anotações: o clippy do portão (`-D warnings`) reprova a volta.
#![warn(clippy::significant_drop_in_scrutinee)]

mod anotacoes;
mod apm;
mod area_transferencia;
mod arquivos;
mod avulsos;
mod backup;
mod bandeja;
mod caixa_entrada;
mod calculadoras;
mod caminhos;
pub(crate) mod concorrencia;
mod contas;
#[cfg(test)]
mod contrato_teste;
mod conversor;
mod db;
mod exportacao;
mod extracao;
pub(crate) mod gravacao;
mod importacao_b3;
mod janela;
mod migracao;
mod miniaturas;
mod notificacoes;
mod orcamento;
mod portfolio;
mod protecao;
mod proventos;
mod relatorio;
mod renda;
pub(crate) mod renda_extra;
mod scanner;
mod seguranca;
mod sistema;
mod taxas_referencia;
mod ticker;
mod vigia_documentos;

use tauri::Manager;

const MARCADOR_ABRIR_JANELA_APOS_REINICIO: &str = ".abrir_janela_apos_reinicio";

pub(crate) fn marcar_abrir_janela_apos_reinicio(dados: &std::path::Path) {
    let caminho = dados.join(MARCADOR_ABRIR_JANELA_APOS_REINICIO);
    if let Err(e) = std::fs::write(&caminho, b"1") {
        tracing::warn!("não foi possível gravar marcador de reinício interativo: {e}");
    }
}

fn consumir_abrir_janela_apos_reinicio(dados: &std::path::Path) -> bool {
    let caminho = dados.join(MARCADOR_ABRIR_JANELA_APOS_REINICIO);
    if !caminho.exists() {
        return false;
    }
    if let Err(e) = std::fs::remove_file(&caminho) {
        tracing::warn!("não foi possível remover marcador de reinício interativo: {e}");
    }
    true
}

fn deve_mostrar_janela_no_boot(iniciado_autostart: bool, dados: Option<&std::path::Path>) -> bool {
    let reinicio_interativo = dados.is_some_and(consumir_abrir_janela_apos_reinicio);
    !iniciado_autostart || reinicio_interativo
}

async fn tema_icone_no_boot(pool: &sqlx::SqlitePool) -> janela::TemaIcone {
    match janela::tema_salvo(pool).await {
        Ok(tema) => tema,
        Err(e) => {
            tracing::warn!("falha ao ler icon_theme no boot: {e}");
            janela::TemaIcone::default()
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Guarda Win32 antes de `apm::iniciar()` e do plugin `single-instance`: fecha
    // a corrida de duplo clique rápido que abria duas instâncias no mesmo segundo.
    if !janela::instancia_unica::adquirir_e_reter() {
        return;
    }
    // Primeira coisa do processo: marca o t0 do cold start e liga o
    // perf.log antes de qualquer plugin, para o setup também ser medido.
    let apm = apm::iniciar();
    tauri::Builder::default()
        .manage(apm)
        // Precisa ser o primeiro `.plugin(...)` registrado (exigência da própria
        // lib): uma segunda instância (ex.: duplo-clique no atalho com o app já
        // aberto na bandeja) não abre janela nova, só foca a existente.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            crate::janela::mostrar(app);
            // Aberto pela bandeja no login e o WebView2 morreu: este clique
            // não pode só "piscar" — o vigia encerra e libera a próxima abertura.
            crate::janela::vigiar_abertura(app);
        }))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec![sistema::ARG_BANDEJA]),
        ))
        .setup(|app| {
            let inicio_setup = std::time::Instant::now();
            let handle = app.handle().clone();
            let (banco, chave_do_banco) = match tauri::async_runtime::block_on(db::conectar(&handle)) {
                Ok(aberto) => (aberto.db, aberto.chave),
                Err(e) => {
                    use tauri_plugin_dialog::DialogExt;
                    handle
                        .dialog()
                        .message(e)
                        .title("Erro no banco de dados")
                        .kind(tauri_plugin_dialog::MessageDialogKind::Error)
                        .blocking_show();
                    std::process::exit(1);
                }
            };
            let db_pronto = inicio_setup.elapsed();
            let tema_icone = tauri::async_runtime::block_on(tema_icone_no_boot(&banco.0));
            let pool = banco.0.clone();
            // Retenção de 30 dias do histórico de simulações (botão "Recentes"
            // das calculadoras), em segundo plano: não atrasa a janela.
            let pool_simulacoes = pool.clone();
            tauri::async_runtime::spawn(async move {
                let agora = chrono::Utc::now();
                match calculadoras::historico::aplicar_retencao(&pool_simulacoes, agora).await {
                    Ok(0) => {}
                    Ok(n) => tracing::info!("{n} simulação(ões) com mais de 30 dias removida(s) do histórico"),
                    Err(e) => tracing::warn!("{e}"),
                }
            });
            // Backup automático diário em segundo plano: snapshot e retenção
            // se hoje ainda não tem backup, sem atrasar a abertura da janela.
            let pool_backup = pool.clone();
            let handle_backup = handle.clone();
            tauri::async_runtime::spawn(async move {
                // Uma vez por boot (não a cada leitura de status): move os backups de `~/.planejador/backups`.
                if let (Ok(home), Ok(dados)) = (handle_backup.path().home_dir(), handle_backup.path().app_data_dir()) {
                    let _ =
                        concorrencia::bloqueante_com_vaga(move || backup::adotar_backups_antigos(&home, &dados)).await;
                }
                let pasta = match handle_backup.path().app_data_dir() {
                    Ok(d) => backup::destino_padrao_em(&d),
                    Err(e) => {
                        let msg = format!("não foi possível resolver diretório de dados para backup: {e}");
                        tracing::warn!("{msg}");
                        let _ = caminhos::gravar_config(&pool_backup, backup::CHAVE_BACKUP_ERRO, &msg).await;
                        return;
                    }
                };
                if let Err(e) = backup::backup_do_dia(&pool_backup, &pasta, chrono::Local::now()).await {
                    tracing::warn!("{e}");
                }
            });
            handle.manage(banco);
            handle.manage(extracao::ExtracaoState::default());
            // Aquece 1 worker do extrator em segundo plano (não atrasa a
            // janela) e mantém a faxina de ociosos rodando enquanto o app vive.
            let extrator = handle.clone();
            tauri::async_runtime::spawn(async move {
                let estado = extrator.state::<extracao::ExtracaoState>();
                if let Err(e) = estado.pool.aquecer().await {
                    tracing::warn!("extrator não aqueceu (a extração ainda funciona, a frio): {e}");
                }
                let mut relogio = tokio::time::interval(extracao::pool::INTERVALO_FAXINA);
                loop {
                    relogio.tick().await;
                    estado.pool.aparar_ociosos(std::time::Instant::now());
                }
            });
            handle.manage(migracao::extracao_historica::ExtracaoHistoricaState::default());
            handle.manage(anotacoes::AnotacoesState::default());
            handle.manage(portfolio::evolucao::CacheEvolucao::default());
            let cache_dir = handle
                .path()
                .app_data_dir()
                .expect("diretório de dados do app deve resolver (já usado por db::conectar)");
            handle.manage(portfolio::cotacoes::HttpState::new(cache_dir));
            // Ícone (bandeja + janela) nunca deve derrubar o boot do app: um
            // asset ausente/corrompido vira aviso no log, não um app que
            // recusa abrir — mesma disciplina anti-crash já aplicada dentro
            // de bandeja::criar.
            if let Err(e) = bandeja::criar(&handle) {
                tracing::warn!("falha ao criar bandeja: {e}");
            }
            if let Err(e) = janela::aplicar_tema(&handle, tema_icone) {
                tracing::warn!("falha ao aplicar tema de ícone: {e}");
            }
            // O deploy regrava os atalhos com o ícone padrão: reaplica o tema salvo neles.
            janela::atalhos::atualizar_em_segundo_plano(tema_icone);
            janela::interceptar_fechamento(&handle);
            janela::snap::ligar(&handle);
            janela::vigia_thread::iniciar(&handle);
            let handle_limpeza = handle.clone();
            tauri::async_runtime::spawn(async move {
                match miniaturas::limpar_antigas(&handle_limpeza).await {
                    Ok(removidas) if removidas > 0 => {
                        tracing::info!("{removidas} miniatura(s) antiga(s) removida(s) do cache");
                    }
                    Ok(_) => {}
                    Err(e) => tracing::warn!("limpeza de miniaturas falhou: {e}"),
                }
            });
            handle.manage(caixa_entrada::CaixaState::default());
            handle.manage(std::sync::Arc::new(area_transferencia::Controle::default()));
            handle.manage(protecao::ProtecaoState::com_chave(chave_do_banco));
            // Captura bloqueada vale antes de a janela aparecer; falha só avisa (-R4).
            {
                let estado_protecao = handle.state::<protecao::ProtecaoState>();
                let janela_protecao = protecao::captura::da_janela_principal(&handle);
                tauri::async_runtime::block_on(protecao::captura::aplicar_no_boot(
                    &pool,
                    &estado_protecao,
                    janela_protecao.as_ref(),
                ));
            }
            // Caixa de entrada: o que chegou com o app fechado é triado em segundo
            // plano, depois que a janela aparece; só aqui se relê o que o OCR não leu.
            let handle_caixa = handle.clone();
            let pool_caixa = pool.clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(std::time::Duration::from_secs(5)).await;
                caixa_entrada::triar(&handle_caixa, &pool_caixa, true).await;
            });
            protecao::pastas::iniciar(&handle, pool.clone());
            importacao_b3::iniciar(&handle, pool.clone());
            // Em segundo plano (sem bloquear `janela::mostrar`), preservando a ordem:
            // reencontrar pasta movida -> ronda de anotações -> vigia de documentos.
            let handle_raiz = handle.clone();
            let pool_raiz = pool.clone();
            tauri::async_runtime::spawn(async move {
                use tauri::Emitter;
                let handle_bases = handle_raiz.clone();
                match caminhos::reencontrar_raiz_se_sumiu(&pool_raiz, move || caminhos::bases_reencontro(&handle_bases))
                    .await
                {
                    Ok(Some(_)) => {
                        let _ = handle_raiz.emit("dados:atualizados", ());
                        let _ = handle_raiz.emit("anotacoes:atualizadas", ());
                    }
                    Ok(None) => {}
                    Err(e) => tracing::warn!("reencontro da pasta de documentos falhou: {e}"),
                }
                anotacoes::iniciar_ronda(&handle_raiz);
                vigia_documentos::iniciar(&handle_raiz, pool_raiz);
            });
            notificacoes::iniciar(&handle);
            portfolio::agenda_cotacoes::iniciar(&handle, pool);
            apm::iniciar_resumo_periodico(&handle);
            // Aberto pelo Windows no login: fica só na bandeja, sem janela.
            let dados_boot = handle.path().app_data_dir().ok();
            if deve_mostrar_janela_no_boot(sistema::iniciado_pelo_autostart(), dados_boot.as_deref()) {
                crate::janela::mostrar(&handle);
                crate::janela::vigiar_abertura(&handle);
            }
            apm::setup_concluido(inicio_setup, db_pronto);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            apm::apm_boot,
            apm::apm_rota,
            db::db_abrir_pasta,
            caminhos::app_get_root,
            caminhos::caminhos_escolher_raiz,
            contas::data_save,
            contas::conta_override_limpar,
            contas::scan_list_years,
            contas::scan_list_months,
            contas::scan_month,
            contas::scan_year_total,
            contas::scan_visao_geral,
            avulsos::avulso_criar,
            avulsos::avulso_remover,
            arquivos::file_open,
            arquivos::pasta_abrir_mes,
            arquivos::pasta_abrir_ano,
            arquivos::conta_remover_arquivos,
            arquivos::docs_importar,
            arquivos::docs_escolher_arquivos,
            caixa_entrada::caixa_pendentes,
            caixa_entrada::caixa_puxar_agora,
            caixa_entrada::caixa_ultima_triagem,
            caixa_entrada::sincronia::caixa_estado_sincronia,
            caixa_entrada::caixa_confirmar,
            caixa_entrada::caixa_lixeira,
            caixa_entrada::caixa_tirar_contracheque,
            caixa_entrada::caixa_voltar_contracheque,
            caixa_entrada::caixa_desfazer,
            caixa_entrada::caixa_organizados,
            caixa_entrada::caixa_categorias,
            caixa_entrada::receita::caixa_registrar_receita,
            extracao::pdf_extract_values,
            extracao::extracao_status,
            extracao::senhas::senhas_pdf_listar,
            extracao::senhas::senhas_pdf_salvar,
            extracao::senhas::senhas_pdf_remover,
            orcamento::orcamento_read,
            orcamento::orcamento_save,
            orcamento::orcamento_receita_save,
            orcamento::orcamento_medias_3m,
            conversor::conversor_taxas,
            conversor::conversor_historico,
            taxas_referencia::taxas_referencia,
            calculadoras::calculadora_juros_compostos,
            calculadoras::calculadora_financiamento,
            calculadoras::calculadora_amortizar_ou_investir,
            calculadoras::calculadora_idade_do_milhao,
            calculadoras::calculadora_independencia,
            calculadoras::respostas::calculadora_respostas,
            calculadoras::historico::calculadora_historico_listar,
            calculadoras::historico::calculadora_historico_salvar,
            calculadoras::historico::calculadora_historico_apagar,
            calculadoras::historico::calculadora_historico_limpar,
            calculadoras::historico::fixados::calculadora_historico_fixar,
            calculadoras::historico::fixados::calculadora_historico_renomear,
            calculadoras::historico::fixados::calculadora_historico_desfixar,
            portfolio::portfolio_listar,
            portfolio::ativos::portfolio_ativo_criar,
            portfolio::ativos::portfolio_ativo_atualizar,
            portfolio::ativos::portfolio_ativo_remover,
            portfolio::ativos::portfolio_ativo_restaurar,
            portfolio::vendas::portfolio_ativo_vender,
            portfolio::vendas::portfolio_venda_desfazer,
            portfolio::portfolio_atualizar_cotacoes,
            portfolio::evolucao::portfolio_evolucao_patrimonial,
            portfolio::metas::calcular_sugestao_aportes,
            portfolio::aportes::portfolio_aportado_no_mes,
            portfolio::metas::portfolio_metas_salvar,
            portfolio::busca::portfolio_buscar_ativos,
            portfolio::busca::portfolio_titulos_tesouro,
            importacao_b3::portfolio_importar_b3_escolher,
            importacao_b3::status::portfolio_status_b3,
            importacao_b3::status::portfolio_vincular_b3,
            importacao_b3::status::portfolio_desvincular_b3,
            importacao_b3::status::portfolio_abertura_b3,
            importacao_b3::status::portfolio_b3_mostrar_arquivo,
            seguranca::seguranca_read,
            seguranca::seguranca_verificar,
            seguranca::seguranca_travar,
            seguranca::seguranca_recuperacao_gerar,
            seguranca::seguranca_recuperacao_desativar,
            seguranca::seguranca_recuperar,
            seguranca::seguranca_opcoes_definir,
            seguranca::seguranca_definir,
            seguranca::seguranca_desativar,
            protecao::protecao_status,
            protecao::protecao_camada_alternar,
            protecao::protecao_inatividade_definir,
            protecao::protecao_privacidade_definir,
            protecao::protecao_pastas_verificar,
            protecao::protecao_disco_abrir_config,
            protecao::protecao_backup_cifrado_exportar,
            protecao::protecao_backup_cifrado_testar,
            protecao::protecao_backup_cifrado_listar,
            protecao::protecao_resumo_ia_previa,
            protecao::protecao_resumo_ia_gravar,
            protecao::protecao_banco_cifrar,
            protecao::protecao_banco_decifrar,
            protecao::protecao_copias_claras_listar,
            protecao::protecao_copias_claras_apagar,
            anotacoes::anotacoes_ler,
            anotacoes::anotacoes_definir_status,
            anotacoes::anotacoes_definir_parcela,
            anotacoes::anotacoes_editar_item,
            anotacoes::anotacoes_definir_livre,
            anotacoes::anotacoes_adicionar_item,
            anotacoes::anotacoes_remover_item,
            anotacoes::anotacoes_restaurar_texto,
            anotacoes::anotacoes_versoes,
            anotacoes::anotacoes_meses,
            anotacoes::anotacoes_abrir,
            anotacoes::anotacoes_escolher,
            anotacoes::anotacoes_exportar_markdown,
            janela::set_app_icon_theme,
            janela::icon_theme_read,
            janela::snap::janela_snap_posicionar,
            area_transferencia::area_transferencia_copiar_segredo,
            area_transferencia::area_transferencia_config_ler,
            area_transferencia::area_transferencia_config_definir,
            relatorio::relatorio_exportar_mes,
            exportacao::dados_exportar_csv,
            backup::backup_status,
            backup::backup_escolher_destino,
            backup::backup_executar,
            backup::backup_listar,
            backup::backup_restaurar,
            notificacoes::notificacoes_read,
            notificacoes::notificacoes_definir,
            ticker::ticker_dados,
            ticker::ticker_preferencia_ler,
            ticker::ticker_preferencia_definir,
            ticker::frase_preferencia_ler,
            ticker::frase_preferencia_definir,
            miniaturas::miniatura_obter,
            migracao::migracao_importar_json_legado,
            migracao::migracao_materializar_historico,
            migracao::migracao_historico_gastos_mensais,
            sistema::interface_preferencias_ler,
            sistema::interface_preferencia_definir,
            sistema::autostart_ler,
            sistema::autostart_definir,
            migracao::extracao_historica::iniciar_extracao_historica_background,
            migracao::extracao_historica::extracao_historica_status,
            proventos::proventos_historico_confirmar_lote,
            proventos::proventos_historico_desfazer_lote,
            renda::receitas_extras_desfazer,
            renda::renda_do_ano,
            renda::contracheque_do_ano,
            renda_extra::renda_extra_listar,
            renda_extra::renda_extra_ler_pastas,
            renda_extra::renda_extra_adicionar_manual,
            renda_extra::renda_extra_desfazer,
            renda_extra::renda_extra_candidato_decidir
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app_handle, event| {
            // Workers Python do pool: se o app sair com uma extração em
            // andamento, mata o filho aqui — Windows não faz isso sozinho
            // ao encerrar o pai (ao contrário de POSIX). Mesmo cuidado do
            // `before-quit` do Electron original.
            if let tauri::RunEvent::Exit = event {
                app_handle.state::<extracao::ExtracaoState>().matar_processo_pendente();
                // Task de 30 s da área de transferência (H7) é fire-and-forget: se o processo fechar antes
                // do prazo, essa limpeza final evita que o segredo fique na área de transferência do Windows.
                area_transferencia::limpar_ao_sair(
                    app_handle,
                    &app_handle.state::<std::sync::Arc<area_transferencia::Controle>>(),
                );
                // Fecha a janela de estatística IPC no perf.log — sem isso o
                // que aconteceu desde o último resumo de 15 min se perderia.
                app_handle.state::<apm::Apm>().resumir_ipc();
                // Atualiza estatísticas do planner SQLite e faz manutenção leve
                // antes de fechar — dados freshly-written ficam disponíveis na
                // próxima abertura. Non-fatal: falha vai para stderr, nunca tranca.
                // Quando há migração de banco pendente (cifrar/decifrar e reiniciar),
                // o pool está com as conexões retidas e o optimize é pulado (B2.2).
                let migracao_pendente = app_handle
                    .state::<protecao::ProtecaoState>()
                    .migracao_pendente
                    .load(std::sync::atomic::Ordering::Acquire)
                    != 0;
                tauri::async_runtime::block_on(db::ao_fechar(&app_handle.state::<db::Db>().0, migracao_pendente));
                // Por último: o que ficou na fila do perf.log vai para o disco.
                app_handle.state::<apm::Apm>().encerrar_log();
                // Solta o mutex Win32 antes de `app.restart()` chamar spawn() + exit(0).
                crate::janela::instancia_unica::liberar();
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::sqlite::SqlitePoolOptions;

    #[tokio::test]
    async fn tema_icone_no_boot_sem_app_config_devolve_padrao_sem_panic() {
        let pool = SqlitePoolOptions::new().connect("sqlite::memory:").await.unwrap();
        let tema = tema_icone_no_boot(&pool).await;
        assert_eq!(tema, janela::TemaIcone::default());
    }

    #[tokio::test]
    async fn tema_icone_no_boot_le_tema_configurado_quando_disponivel() {
        let pool = SqlitePoolOptions::new().connect("sqlite::memory:").await.unwrap();
        db::migrar(&pool).await.unwrap();
        caminhos::gravar_config(&pool, "icon_theme", "silver").await.unwrap();
        let tema = tema_icone_no_boot(&pool).await;
        assert_eq!(tema, janela::TemaIcone::Silver);
    }

    #[test]
    fn reinicio_interativo_mostra_janela_mesmo_iniciado_pelo_autostart() {
        let tmp = tempfile::tempdir().unwrap();
        assert!(!deve_mostrar_janela_no_boot(true, Some(tmp.path())));

        marcar_abrir_janela_apos_reinicio(tmp.path());
        assert!(tmp.path().join(MARCADOR_ABRIR_JANELA_APOS_REINICIO).exists());
        assert!(deve_mostrar_janela_no_boot(true, Some(tmp.path())));
        assert!(!tmp.path().join(MARCADOR_ABRIR_JANELA_APOS_REINICIO).exists());
        assert!(!deve_mostrar_janela_no_boot(true, Some(tmp.path())));

        marcar_abrir_janela_apos_reinicio(tmp.path());
        assert!(deve_mostrar_janela_no_boot(false, Some(tmp.path())));
        assert!(!tmp.path().join(MARCADOR_ABRIR_JANELA_APOS_REINICIO).exists());
    }
}
