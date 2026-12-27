/** Espelho de `src-tauri/src/protecao/contrato.rs`; `contratoProtecao.test.ts` trava as chaves contra o JSON do Rust. */

export type CamadaProtecaoId =
  | "discoProtegido"
  | "pastasSeguras"
  | "bancoCifrado"
  | "modoPrivacidade"
  | "capturaBloqueada"
  | "bloqueioInatividade"
  | "backupCifrado"
  | "resumoIA";

export type MinutosInatividade = 1 | 2 | 5 | 10 | 15 | 30;

export interface ProtecaoStatusDto {
  /** Quantas camadas existem; o front nunca escreve o número. */
  totalCamadas: number;
  camadasLigadas: number;
  discoProtegido: { ativo: boolean; declaradoEm: string | null };
  pastasSeguras: {
    ativo: boolean;
    ultimaVerificacao: string | null;
    /** Código `pasta_sincronizada_*` da última varredura; `null` quando está tudo fora da nuvem. */
    alertaSincronizacao: string | null;
    pastasAfetadas: string[];
  };
  bancoCifrado: {
    ativo: boolean;
    ativadoEm: string | null;
    backupRecenteDisponivel: boolean;
    migracaoPendente: boolean;
  };
  modoPrivacidade: { ativo: boolean; sempreAbrirOculto: boolean };
  /** `ativo` = flag e janela conferida no Windows; `naoAplicada` = flag ligado e o Windows recusou. */
  capturaBloqueada: { ativo: boolean; naoAplicada: boolean };
  bloqueioInatividade: { ativo: boolean; minutos: MinutosInatividade; travarNaBandeja: boolean };
  backupCifrado: { ultimoTesteEm: string | null; validoParaBancoCifrado: boolean };
  resumoIA: { ativo: boolean; caminhoArquivo: string | null };
}

export interface AlternarCamadaRequisicao {
  camada: CamadaProtecaoId;
  ativar: boolean;
  /** Só confere ao desligar. */
  pin?: string;
}

/** Um `.planbak` da pasta `backups/cifrados`; o renderer só conhece o nome. */
export interface BackupCifradoDto {
  nome: string;
  tamanhoBytes: number;
}

/** Uma classe no resumo para IA: nome fixo da classe, nunca um ativo. `percentualBp`: 10000 = 100%. */
export interface ResumoIAItemClasseDto {
  classe: string;
  totalCentavosBrl: number;
  percentualBp: number;
}

export interface ResumoIAItemDestinoDto {
  destino: string;
  totalCentavosBrl: number;
}

export interface ResumoIAItemMetaDto {
  metaId: string;
  metaNome: string;
  valorAtualCentavos: number;
  valorAlvoCentavos: number;
  percentualConcluidoBp: number;
}

/** O payload exato de `resumo-ia.json`: a prévia e o arquivo gravado são este mesmo objeto. */
export interface ResumoIADto {
  geradoEm: string;
  patrimonioTotalCentavosBrl: number;
  porClasse: ResumoIAItemClasseDto[];
  porDestino: ResumoIAItemDestinoDto[];
  metasProgresso: ResumoIAItemMetaDto[];
}

export interface ResumoIAResultadoDto {
  sucesso: boolean;
  caminhoArquivo: string;
  tamanhoBytes: number;
}

/** PIN de bloqueio que cifrar e decifrar o banco exigem sempre. */
export interface AutenticacaoPinDto {
  pin: string;
}

/** Cifrar e decifrar trocam o arquivo no próximo boot: com sucesso o app reinicia logo depois. */
export interface MigracaoBancoResultadoDto {
  reiniciando: boolean;
}

/** Cópias em claro de um tipo: só contagem e tamanho (banco, `-wal` e `-shm`), nunca caminho. */
export interface GrupoCopiasDto {
  quantidade: number;
  tamanhoBytes: number;
}

/** O que «Apagar cópias em claro» vai remover de `backups/`, por tipo, antes de pedir o PIN. */
export interface CopiasClarasDto {
  diarios: GrupoCopiasDto;
  preMigracao: GrupoCopiasDto;
  preRestauracao: GrupoCopiasDto;
  totalArquivos: number;
  totalBytes: number;
}

/** `falhas` conta cópias que deixaram algo para trás; as outras seguem sendo apagadas. */
export interface ApagarCopiasClarasResultadoDto {
  apagados: number;
  falhas: number;
  bytesLiberados: number;
}

export interface PrivacidadeConfigDto {
  sempreAbrirOculto: boolean;
}

export interface InatividadeConfigDto {
  minutos: MinutosInatividade;
  travarNaBandeja: boolean;
}

export const CODIGOS_ERRO_PROTECAO = [
  "PIN_OBRIGATORIO",
  "PIN_INCORRETO",
  "PIN_NAO_CONFIGURADO",
  "FRASE_SENHA_CURTA",
  "SEM_BACKUP_RECENTE",
  "BACKUP_CORROMPIDO",
  "CHAVE_COFRE_FALHOU",
  "MIGRACAO_BANCO_FALHOU",
  "INTEGRIDADE_FALHOU",
  "PASTA_SINCRONIZADA_ALERTA",
  "RESUMO_CAMPOS_PROIBIDOS",
  "CAPTURA_DISPLAY_FALHOU",
  "URI_ESQUEMA_INVALIDO",
  "ERRO_INTERNO",
  "OPERACAO_EM_ANDAMENTO",
  "ARGUMENTO_INVALIDO",
] as const;

export type CodigoErroProtecao = (typeof CODIGOS_ERRO_PROTECAO)[number];

/** O que todo comando `protecao_*` devolve ao falhar. A mensagem já vem pronta do Rust. */
export interface ProtecaoErro {
  codigo: CodigoErroProtecao;
  mensagem: string;
}
