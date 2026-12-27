//! Contrato IPC da Proteção (P6 §3): o que o front recebe e o que ele manda. O espelho em TypeScript é
//! `src/types/protecao.ts`; `tests_contrato.rs` trava as chaves e o JSON de `src/test/fixtures/protecao-status.json`.

use serde::{Deserialize, Serialize};

use crate::seguranca::Senha;

/// As 8 camadas, com o mesmo texto de `protecao_camadas.id`. Nome desconhecido não desserializa: o `invoke`
/// devolve texto puro, que o `invokeProtecao` do front converte em `ARGUMENTO_INVALIDO`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CamadaProtecaoId {
    DiscoProtegido,
    PastasSeguras,
    BancoCifrado,
    ModoPrivacidade,
    CapturaBloqueada,
    BloqueioInatividade,
    BackupCifrado,
    ResumoIA,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ProtecaoStatusDto {
    pub total_camadas: i64,
    pub camadas_ligadas: i64,
    pub disco_protegido: DiscoProtegidoStatusDto,
    pub pastas_seguras: PastasSegurasStatusDto,
    pub banco_cifrado: BancoCifradoStatusDto,
    pub modo_privacidade: ModoPrivacidadeStatusDto,
    pub captura_bloqueada: CapturaBloqueadaStatusDto,
    pub bloqueio_inatividade: BloqueioInatividadeStatusDto,
    pub backup_cifrado: BackupCifradoStatusDto,
    #[serde(rename = "resumoIA")]
    pub resumo_ia: ResumoIAStatusDto,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DiscoProtegidoStatusDto {
    pub ativo: bool,
    pub declarado_em: Option<String>,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PastasSegurasStatusDto {
    pub ativo: bool,
    pub ultima_verificacao: Option<String>,
    /// Código do último resultado quando achou nuvem (`pasta_sincronizada_onedrive`…); a frase é do front.
    pub alerta_sincronizacao: Option<String>,
    /// Caminhos da última varredura de `pastas.rs`, guardados só em memória (R6); vazio até a primeira.
    pub pastas_afetadas: Vec<String>,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BancoCifradoStatusDto {
    pub ativo: bool,
    pub ativado_em: Option<String>,
    pub backup_recente_disponivel: bool,
    /// Troca do banco marcada para o próximo boot (P10 §4): a tela diz «Pendente: aplica ao reiniciar».
    pub migracao_pendente: bool,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ModoPrivacidadeStatusDto {
    pub ativo: bool,
    pub sempre_abrir_oculto: bool,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CapturaBloqueadaStatusDto {
    /// Flag ligado **e** janela conferida no Windows (-R4): a tela nunca diz «Ligada» sem estar.
    pub ativo: bool,
    /// Flag ligado e o Windows recusou: a tela mostra «Não aplicada».
    pub nao_aplicada: bool,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BloqueioInatividadeStatusDto {
    pub ativo: bool,
    pub minutos: i64,
    pub travar_na_bandeja: bool,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BackupCifradoStatusDto {
    pub ultimo_teste_em: Option<String>,
    pub valido_para_banco_cifrado: bool,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ResumoIAStatusDto {
    pub ativo: bool,
    pub caminho_arquivo: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AlternarCamadaRequisicao {
    pub camada: CamadaProtecaoId,
    pub ativar: bool,
    /// Só confere ao desligar; `Senha` mascara o `Debug` e zera a memória no `Drop`.
    #[serde(default)]
    pub pin: Option<Senha>,
}

/// «Abrir sempre escondido»: preferência da camada Esconder valores, troca na hora e sem PIN.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrivacidadeConfigDto {
    pub sempre_abrir_oculto: bool,
}

/// Opções finas do bloqueio por inatividade: trocam na hora, sem PIN (P8 §5.1), e valem com a camada ligada.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InatividadeConfigDto {
    pub minutos: i64,
    pub travar_na_bandeja: bool,
}

/// Exportar `.planbak`: só a frase. Sem destino (-R6): o arquivo vai para `backups/cifrados`.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportarBackupCifradoDto {
    pub frase_senha: Senha,
    /// Exigido quando o PIN está ativo e o interruptor «pedir PIN ao exportar» está ligado (padrão).
    #[serde(default)]
    pub pin: Option<Senha>,
}

/// Testar restauração: o **nome** de um arquivo da pasta de backups cifrados, nunca um caminho (-R6).
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TestarBackupCifradoDto {
    pub nome: String,
    pub frase_senha: Senha,
}

/// PIN de bloqueio para cifrar ou decifrar o banco. `Debug` mascarado (o tipo `Senha`).
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AutenticacaoPinDto {
    pub pin: Senha,
}

/// Resposta de cifrar/decifrar: a troca do arquivo é do próximo boot, então o app reinicia logo depois.
#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MigracaoBancoResultadoDto {
    pub reiniciando: bool,
}

/// Um `.planbak` da pasta de backups cifrados.
#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BackupCifradoDto {
    pub nome: String,
    pub tamanho_bytes: u64,
}

/// Quantas cópias em claro há de um tipo e quanto ocupam (banco, `-wal` e `-shm`). Nunca leva caminho.
#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct GrupoCopiasDto {
    pub quantidade: u64,
    pub tamanho_bytes: u64,
}

/// Cópias em claro de `backups/` por tipo, para o diálogo de apagar mostrar o que sai antes do PIN.
#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CopiasClarasDto {
    pub diarios: GrupoCopiasDto,
    pub pre_migracao: GrupoCopiasDto,
    pub pre_restauracao: GrupoCopiasDto,
    pub total_arquivos: u64,
    pub total_bytes: u64,
}

/// Resultado de apagar as cópias em claro: cópias removidas por inteiro (banco, `-wal` e `-shm`), cópias que
/// deixaram algo para trás e o espaço liberado. Nunca leva caminho.
#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ApagarCopiasClarasResultadoDto {
    pub apagados: u64,
    pub falhas: u64,
    pub bytes_liberados: u64,
}

/// Uma classe de ativos no resumo: só o nome fixo da classe, nunca ativo nem ticker.
#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ResumoIAItemClasseDto {
    pub classe: String,
    pub total_centavos_brl: i64,
    /// Pontos-base: 10000 = 100%. A soma das classes fecha em 10000.
    pub percentual_bp: i64,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ResumoIAItemDestinoDto {
    pub destino: String,
    pub total_centavos_brl: i64,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ResumoIAItemMetaDto {
    pub meta_id: String,
    pub meta_nome: String,
    pub valor_atual_centavos: i64,
    pub valor_alvo_centavos: i64,
    pub percentual_concluido_bp: i64,
}

/// O payload exato do `resumo-ia.json`: prévia e arquivo são este mesmo tipo.
#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ResumoIADto {
    pub gerado_em: String,
    pub patrimonio_total_centavos_brl: i64,
    pub por_classe: Vec<ResumoIAItemClasseDto>,
    /// Vazio até haver instituição por posição na carteira (merge de investimentos).
    pub por_destino: Vec<ResumoIAItemDestinoDto>,
    /// Vazio até o merge das Metas (M2).
    pub metas_progresso: Vec<ResumoIAItemMetaDto>,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ResumoIAResultadoDto {
    pub sucesso: bool,
    pub caminho_arquivo: String,
    pub tamanho_bytes: u64,
}
