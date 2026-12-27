//! Contrato IPC da Proteção (T-A13 do): chaves em camelCase, só inteiros e o JSON de exemplo que o front
//! usa nos testes saindo daqui. Para regerar o arquivo depois de mudar o DTO: `ATUALIZAR_FIXTURES=1 cargo test`.

use std::collections::BTreeSet;
use std::path::PathBuf;

use super::apoio_de_teste::pool_migrado;
use super::contrato::{
    BackupCifradoStatusDto, BancoCifradoStatusDto, BloqueioInatividadeStatusDto, CamadaProtecaoId,
    CapturaBloqueadaStatusDto, DiscoProtegidoStatusDto, ModoPrivacidadeStatusDto, PastasSegurasStatusDto,
    ProtecaoStatusDto, ResumoIAStatusDto,
};
use super::erro::{Codigo, ProtecaoErro};
use crate::contrato_teste::assert_contrato;

/// Dados fictícios: nenhuma data, caminho ou valor vem de uso real.
fn exemplo() -> ProtecaoStatusDto {
    ProtecaoStatusDto {
        total_camadas: 8,
        camadas_ligadas: 3,
        disco_protegido: DiscoProtegidoStatusDto { ativo: true, declarado_em: Some("2026-01-10T09:00:00.000Z".into()) },
        pastas_seguras: PastasSegurasStatusDto {
            ativo: true,
            ultima_verificacao: Some("2026-01-12T09:12:00.000Z".into()),
            alerta_sincronizacao: Some("pasta_sincronizada_onedrive".into()),
            pastas_afetadas: vec!["C:\\Exemplo\\OneDrive\\Dados".into()],
        },
        banco_cifrado: BancoCifradoStatusDto {
            ativo: false,
            ativado_em: None,
            backup_recente_disponivel: true,
            migracao_pendente: false,
        },
        modo_privacidade: ModoPrivacidadeStatusDto { ativo: false, sempre_abrir_oculto: false },
        captura_bloqueada: CapturaBloqueadaStatusDto { ativo: false, nao_aplicada: false },
        bloqueio_inatividade: BloqueioInatividadeStatusDto { ativo: true, minutos: 5, travar_na_bandeja: false },
        backup_cifrado: BackupCifradoStatusDto {
            ultimo_teste_em: Some("2026-01-12T10:00:00.000Z".into()),
            valido_para_banco_cifrado: true,
        },
        resumo_ia: ResumoIAStatusDto { ativo: false, caminho_arquivo: None },
    }
}

const TODAS: [CamadaProtecaoId; 8] = [
    CamadaProtecaoId::DiscoProtegido,
    CamadaProtecaoId::PastasSeguras,
    CamadaProtecaoId::BancoCifrado,
    CamadaProtecaoId::ModoPrivacidade,
    CamadaProtecaoId::CapturaBloqueada,
    CamadaProtecaoId::BloqueioInatividade,
    CamadaProtecaoId::BackupCifrado,
    CamadaProtecaoId::ResumoIA,
];

#[test]
fn status_tem_exatamente_as_chaves_do_contrato() {
    let dto = exemplo();

    assert_contrato(
        &dto,
        &[
            "totalCamadas",
            "camadasLigadas",
            "discoProtegido",
            "pastasSeguras",
            "bancoCifrado",
            "modoPrivacidade",
            "capturaBloqueada",
            "bloqueioInatividade",
            "backupCifrado",
            "resumoIA",
        ],
    );
    assert_contrato(&dto.disco_protegido, &["ativo", "declaradoEm"]);
    assert_contrato(&dto.pastas_seguras, &["ativo", "ultimaVerificacao", "alertaSincronizacao", "pastasAfetadas"]);
    assert_contrato(&dto.banco_cifrado, &["ativo", "ativadoEm", "backupRecenteDisponivel", "migracaoPendente"]);
    assert_contrato(&dto.modo_privacidade, &["ativo", "sempreAbrirOculto"]);
    assert_contrato(&dto.captura_bloqueada, &["ativo", "naoAplicada"]);
    assert_contrato(&dto.bloqueio_inatividade, &["ativo", "minutos", "travarNaBandeja"]);
    assert_contrato(&dto.backup_cifrado, &["ultimoTesteEm", "validoParaBancoCifrado"]);
    assert_contrato(&dto.resumo_ia, &["ativo", "caminhoArquivo"]);
}

#[test]
fn erro_serializa_codigo_e_mensagem() {
    let erro: ProtecaoErro = Codigo::PinIncorreto.into();

    assert_contrato(&erro, &["codigo", "mensagem"]);
}

#[tokio::test]
async fn ids_das_camadas_sao_os_da_dimensao_do_banco() {
    let pool = pool_migrado(1).await;
    let do_banco: BTreeSet<String> =
        sqlx::query_scalar("SELECT id FROM protecao_camadas").fetch_all(&pool).await.unwrap().into_iter().collect();

    let do_contrato: BTreeSet<String> = TODAS
        .iter()
        .map(|camada| serde_json::to_value(camada).unwrap().as_str().unwrap_or_default().to_owned())
        .collect();

    assert_eq!(do_contrato, do_banco);
}

fn arquivo_de_exemplo() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../src/test/fixtures/protecao-status.json")
}

#[test]
fn json_de_exemplo_do_front_e_o_que_o_rust_serializa() {
    let esperado = format!("{}\n", serde_json::to_string_pretty(&exemplo()).unwrap());
    let caminho = arquivo_de_exemplo();

    if std::env::var_os("ATUALIZAR_FIXTURES").is_some() {
        std::fs::create_dir_all(caminho.parent().unwrap()).unwrap();
        std::fs::write(&caminho, &esperado).unwrap();
    }

    let gravado = std::fs::read_to_string(&caminho).unwrap_or_default().replace("\r\n", "\n");
    assert_eq!(gravado, esperado, "regere com ATUALIZAR_FIXTURES=1 e confira o diff");
}

#[test]
fn backup_cifrado_do_listar_e_do_exportar_tem_so_nome_e_tamanho() {
    let item =
        super::contrato::BackupCifradoDto { nome: "planejador_20261016_120000.planbak".into(), tamanho_bytes: 1 };
    assert_contrato(&item, &["nome", "tamanhoBytes"]);
}

#[test]
fn resumo_para_ia_tem_so_as_chaves_do_contrato() {
    use super::contrato::{
        ResumoIADto, ResumoIAItemClasseDto, ResumoIAItemDestinoDto, ResumoIAItemMetaDto,
        ResumoIAResultadoDto,
    };
    let resumo = ResumoIADto {
        gerado_em: "2026-10-16T12:00:00.000Z".into(),
        patrimonio_total_centavos_brl: 0,
        por_classe: Vec::new(),
        por_destino: Vec::new(),
        metas_progresso: Vec::new(),
    };
    assert_contrato(&resumo, &["geradoEm", "patrimonioTotalCentavosBrl", "porClasse", "porDestino", "metasProgresso"]);
    let classe = ResumoIAItemClasseDto { classe: "FIIs".into(), total_centavos_brl: 1, percentual_bp: 10_000 };
    assert_contrato(&classe, &["classe", "totalCentavosBrl", "percentualBp"]);
    let destino = ResumoIAItemDestinoDto { destino: "d".into(), total_centavos_brl: 1 };
    assert_contrato(&destino, &["destino", "totalCentavosBrl"]);
    let meta = ResumoIAItemMetaDto {
        meta_id: "1".into(),
        meta_nome: "n".into(),
        valor_atual_centavos: 1,
        valor_alvo_centavos: 2,
        percentual_concluido_bp: 5_000,
    };
    assert_contrato(&meta, &["metaId", "metaNome", "valorAtualCentavos", "valorAlvoCentavos", "percentualConcluidoBp"]);
    let resultado = ResumoIAResultadoDto { sucesso: true, caminho_arquivo: "x".into(), tamanho_bytes: 1 };
    assert_contrato(&resultado, &["sucesso", "caminhoArquivo", "tamanhoBytes"]);
}

/// Dados fictícios das cópias em claro: só contagens e tamanhos, nunca caminho.
fn exemplo_copias_claras() -> serde_json::Value {
    use super::contrato::{ApagarCopiasClarasResultadoDto, CopiasClarasDto, GrupoCopiasDto};
    let lista = CopiasClarasDto {
        diarios: GrupoCopiasDto { quantidade: 2, tamanho_bytes: 8_192 },
        pre_migracao: GrupoCopiasDto { quantidade: 1, tamanho_bytes: 4_096 },
        pre_restauracao: GrupoCopiasDto { quantidade: 3, tamanho_bytes: 12_288 },
        total_arquivos: 6,
        total_bytes: 24_576,
    };
    let resultado = ApagarCopiasClarasResultadoDto { apagados: 5, falhas: 1, bytes_liberados: 20_480 };
    assert_contrato(&lista, &["diarios", "preMigracao", "preRestauracao", "totalArquivos", "totalBytes"]);
    assert_contrato(&lista.diarios, &["quantidade", "tamanhoBytes"]);
    assert_contrato(&resultado, &["apagados", "falhas", "bytesLiberados"]);
    serde_json::json!({
        "lista": serde_json::to_value(&lista).unwrap(),
        "resultado": serde_json::to_value(&resultado).unwrap(),
    })
}

#[test]
fn json_de_exemplo_das_copias_claras_e_o_que_o_rust_serializa() {
    let esperado = format!("{}\n", serde_json::to_string_pretty(&exemplo_copias_claras()).unwrap());
    let caminho = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../src/test/fixtures/protecao-copias-claras.json");

    if std::env::var_os("ATUALIZAR_FIXTURES").is_some() {
        std::fs::write(&caminho, &esperado).unwrap();
    }

    let gravado = std::fs::read_to_string(&caminho).unwrap_or_default().replace("\r\n", "\n");
    assert_eq!(gravado, esperado, "regere com ATUALIZAR_FIXTURES=1 e confira o diff");
}
