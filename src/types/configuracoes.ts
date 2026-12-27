/**
 * Espelha os DTOs da aba Configurações (Rust, `#[serde(rename_all = "camelCase")]`).
 * O contrato é travado no backend pelos testes `contrato_*_so_inteiros`
 * (`src-tauri/src/contrato_teste.rs`): mesmas chaves e só números inteiros.
 * Qualquer campo novo aqui precisa entrar no teste do lado do Rust.
 */

/** `janela::TemaIcone` — o Rust aceita ouro (padrão), barras, escovado, silver, copper, ou aliases legados monogram e prism. */
export type IconTheme = "ouro" | "barras" | "escovado" | "silver" | "copper" | "monogram" | "prism";

/** `caminhos::AppRoot`. */
export interface AppRoot {
  root: string | null;
  discovered: boolean;
  /** Há pasta gravada, mas ela sumiu do disco (movida, OneDrive desligado). */
  raizAusente: boolean;
  dados: string;
}

/** `caminhos::EscolherRaizResultado` — `ok: false` é pasta fora do layout AAAA/Contas. */
export interface EscolherRaizResultado {
  ok: boolean;
  erro: string | null;
  root: AppRoot;
}

/** `backup::TipoBackup`. */
export type TipoBackup = "diario" | "pre-migracao" | "pre-restauracao";

/** `backup::BackupItem`. */
export interface BackupItem {
  nome: string;
  data: string;
  tamanho: number;
  tipo: TipoBackup;
  valido: boolean;
}

/** `backup::BackupStatus` — também é o retorno de `backup_executar`. */
export interface BackupStatus {
  configurado: boolean;
  destino: string | null;
  ultimoBackup: string | null;
  extra?: string | null;
  extraErro?: string | null;
  backupErro?: string | null;
}

/** `notificacoes::NotificacoesStatus`. */
export interface NotificacoesStatus {
  ligadas: boolean;
}

/** `seguranca::SegurancaLeitura` — nunca traz salt nem hash. */
export interface SegurancaLeitura {
  ativo: boolean;
  minutosAutoTrava: number;
  /** Limite de tentativas do PIN: 5 erros bloqueiam por 30 s, dobrando até 15 min. */
  limiteAtivo: boolean;
  /** Exportar dados pede o PIN de novo. */
  exportarPedePin: boolean;
  /** Há chave de recuperação valendo (ligada e com hash gravado). */
  recuperacaoAtiva: boolean;
  /** Segundos que faltam do bloqueio por erros seguidos; `null` fora do bloqueio. */
  bloqueadoSegundos: number | null;
}

/** `migracao::MigracaoJsonResultado`; `migracao_importar_json_legado` devolve `null` se o diálogo foi cancelado. */
export interface MigracaoJsonResultado {
  overridesMigrados: number;
  avulsosMigrados: number;
  metasOrcamentoMigradas: number;
  avisos: string[];
}

/** `migracao::MaterializacaoResultado`. */
export interface MaterializacaoResultado {
  anosProcessados: number;
  mesesProcessados: number;
  contasGravadas: number;
}

/** `migracao::extracao_historica::HistoricoConcluidoPayload` (evento `historico:concluido`). */
export interface HistoricoConcluidoPayload {
  ok: boolean;
  erro?: string;
  arquivosProcessados: number;
  materializacao: MaterializacaoResultado;
}

/** `migracao::extracao_historica::HistoricoProgressoPayload` (evento `historico:progresso`). */
export interface HistoricoProgressoPayload {
  processados: number;
  total: number;
  valorEncontradoCentavos: number;
  arquivo: string;
}

/** `sistema::PreferenciasInterface` — ambas nascem desligadas. */
export interface PreferenciasInterface {
  compacto: boolean;
  essencial: boolean;
}

/** `sistema::PreferenciaInterface`. */
export type PreferenciaInterface = keyof PreferenciasInterface;

/** `sistema::AutostartResultado` — `ok: false` é o Windows recusando; `ativo` é o estado real depois da tentativa. */
export interface AutostartResultado {
  ok: boolean;
  erro?: string;
  ativo: boolean;
}

/** `extracao::senhas::EmissorSenha` — nunca carrega a senha (ela mora no cofre do Windows). */
export interface EmissorSenhaPdf {
  id: string;
  rotulo: string;
  /** Trecho do nome do arquivo, já minúsculo e sem acento. */
  padrao: string;
}

/** `extracao::senhas::SalvarSenhaResultado`. */
export interface SalvarSenhaPdfResultado {
  emissor: EmissorSenhaPdf;
  /** Quantos PDFs daquele padrão foram lidos de novo. */
  reprocessados: number;
}
