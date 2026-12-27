/**
 * Espelha os DTOs `#[serde(rename_all = "camelCase")]` de
 * `src-tauri/src/contas/mod.rs` (ArquivoSaida, ContaSaida, TotalMes).
 * Manter em sincronia manual com o backend — não há geração de tipos
 * automática entre Rust e TS neste projeto.
 */

export type TipoArquivo = "documento" | "comprovante";
export type Confianca = "alta" | "baixa" | "nenhuma" | "pendente";
export type Origem = "documento" | "comprovante" | "anulada" | "avulso" | "manual";

export interface ArquivoSaida {
  caminho: string;
  nomeArquivo: string;
  nomeExibicao: string;
  tipo: TipoArquivo;
  tamanho: number;
  valorExtraidoCentavos: number | null;
  confianca: Confianca;
  vencimento: string | null;
  /** O extrator não abriu o PDF por senha de abertura (ausente ou errada). */
  pdfComSenha: boolean;
}

export type TipoFaixa = "desconto" | "normal" | "encargo";

export interface RegraEncargo {
  multaBp?: number;
  jurosMesBp?: number;
  jurosDiaPpm?: number;
  jurosDiaCentavos?: number;
}

export interface FaixaPagamento {
  ate: string | null;
  valorCentavos: number;
  tipo: TipoFaixa;
  regra?: RegraEncargo;
}

export interface ContaSaida {
  id: string;
  entidadeChave: string | null;
  entidadeNome: string;
  categoria: string;
  competenciaAno: string;
  competenciaMes: string;
  competenciaOrigem: string;
  parcela: number | null;
  arquivos: ArquivoSaida[];
  valorFinal: number | null;
  previstoCentavos: number | null;
  vencimento: string | null;
  descontoValor: number | null;
  descontoAte: string | null;
  faixas?: FaixaPagamento[] | null;
  dataPagamento?: string | null;
  origem: Origem | null;
  consolidado: boolean;
  valoresDivergentes: boolean;
  confiancaBaixa: boolean;
  /**
   * Fatura e comprovante (ou comprovante e faixa da fatura) leram o mesmo
   * valor. Opcional só por compatibilidade das fixtures; o backend sempre envia.
   */
  valorConfirmado?: boolean;
  /** Valor digitado à mão (override): vence as faixas. Opcional pelas fixtures. */
  valorManual?: boolean;
  observacao: string | null;
  observacaoManual: string | null;
  statusManual: string | null;
  naoClassificado: boolean;
  avulso: boolean;
}

/** Espelha `FalhaImportacao`/`ImportarResultado` (`src-tauri/src/arquivos/mod.rs`). */
export interface FalhaImportacao {
  caminho: string;
  erro: string;
}

export interface ImportarResultado {
  ok: boolean;
  erro: string | null;
  itens: ContaSaida[];
  falhas: FalhaImportacao[];
}

export interface TotalMes {
  total: number;
  contas: number;
  pendentes: number;
  porCategoria: Record<string, number>;
}

/** Espelha `orcamento::OrcamentoLeitura` — chaves travadas por teste no Rust. */
export interface OrcamentoLeitura {
  /** categoria -> meta em centavos */
  metas: Record<string, number>;
  /** null quando o usuário nunca configurou uma receita mensal prevista. */
  receitaMensalPrevista: number | null;
}

/** Resposta de `orcamento_save`/`orcamento_receita_save`: já traz o orçamento gravado. */
export interface OrcamentoSalvarResultado {
  ok: boolean;
  erro: string | null;
  orcamento: OrcamentoLeitura;
}

/**
 * Espelha os DTOs de `src-tauri/src/anotacoes/mod.rs`. O parser/editor
 * inteiro mora no Rust — a UI nunca reimplementa `analisar`/
 * `ordenarParaLeitura`, só chama um comando por edição e redesenha com o
 * que volta (ver comentário de arquitetura no topo do módulo Rust).
 */
export type StatusAnotacao = "ok" | "falta" | "parcial";

export interface CompetenciaAnotacao {
  ano: number;
  mes: string;
}

export interface ParcelaAnotacao {
  atual: number;
  total: number;
}

export interface ItemAnotacao {
  linha: number;
  numero: number;
  destaque: boolean;
  nome: string;
  textoEditavel?: string;
  parcela?: ParcelaAnotacao | null;
  dia: number | null;
  valorCentavos: number | null;
  status: StatusAnotacao | null;
  ambiguo: boolean;
  atrasado: boolean;
}

export interface DocumentoAnotacoes {
  competencia: CompetenciaAnotacao | null;
  itens: ItemAnotacao[];
  /** Índices de `itens`, na ordem em que a tela deve exibi-los. */
  ordemLeitura: number[];
  livre: string;
  pendentes: number;
}

export interface ArquivoAnotacao {
  caminho: string;
  nome: string;
}

export interface AnotacoesLeitura {
  ok: boolean;
  semArquivo: boolean;
  erro: string | null;
  caminho: string | null;
  nome: string | null;
  doc: DocumentoAnotacoes | null;
  outros: ArquivoAnotacao[];
  mesFechado: string | null;
}

export interface AnotacoesOperacao {
  ok: boolean;
  erro: string | null;
  conflito: boolean;
  doc: DocumentoAnotacoes | null;
  textoAnterior: string | null;
  textoPosterior?: string;
  guardado: string | null;
  mesFechado: string | null;
}

/** Espelha `anotacoes_meses`: o mês do arquivo vivo e os meses já guardados (do mais antigo ao mais novo). */
export interface AnotacoesMeses {
  vivo: CompetenciaAnotacao | null;
  fechados: CompetenciaAnotacao[];
}

export interface AnotacoesVersoes {
  ok: boolean;
  competencia: CompetenciaAnotacao | null;
  versoes: ArquivoAnotacao[];
}

export interface ExportarResultado {
  ok: boolean;
  cancelado: boolean;
  erro?: string | null;
}

/** Espelha `exportacao::ExportarDadosResultado`. */
export interface ExportarDadosResultado {
  ok: boolean;
  cancelado: boolean;
  /** Pasta criada com os CSVs; `null` se o usuário cancelou. */
  pasta: string | null;
  arquivos: number;
}

/** Espelha os DTOs de `src-tauri/src/portfolio/mod.rs`. */
export type TipoAtivo = "acao" | "fii" | "bdr" | "etf_global" | "acao_us" | "etf_us" | "tesouro_direto" | "cripto";
export type MoedaAtivo = "BRL" | "USD";

export interface PosicaoComCotacao {
  id: string;
  tipo: TipoAtivo;
  ticker: string;
  tickerGlobal: string | null;
  quantidadeMicros: number;
  precoMedioCentavos: number;
  moeda: MoedaAtivo;
  precoAtualCentavos: number | null;
  valorAtualCentavos: number | null;
  valorAtualCentavosBrl: number | null;
  lucroPrejuizoCentavosBrl: number | null;
  cotacaoObtidaEm: string | null;
  cotacaoFonteNome: string | null;
  cotacaoFonteUrl: string | null;
  controladoB3: boolean;
  valorLiquidoCentavos: number | null;
  irEstimadoCentavos: number | null;
  custodiaEstimadaCentavos: number | null;
  lotesLiquido: LoteLiquido[] | null;
}

export interface LoteLiquido {
  data: string;
  dias: number;
  quantidadeMicros: number;
  custoCentavos: number;
  brutoCentavos: number;
  custodiaCentavos: number;
  iofCentavos: number;
  irCentavos: number;
  liquidoCentavos: number;
}

export interface ResumoImportacao {
  arquivoNome: string;
  novas: number;
  jaExistiam: number;
  desconhecidas: number;
  ativosAtualizados: number;
  pendencias: number;
  jaImportado: boolean;
  aviso: string | null;
}

export interface StatusB3 {
  pastaConfigurada: boolean;
  ultimaImportacao: { arquivoNome: string; importadoEm: string } | null;
  avisoMensal: boolean;
  semVinculo: PendenciaSemVinculo[];
  incompletos: PendenciaIncompleto[];
  rendaFixaAberta: RendaFixaAberta[];
}

export interface PendenciaSemVinculo {
  ativoChave: string;
  produtoB3: string;
  classeB3: string;
  quantidadeMicros: number;
  custoCentavos: number;
  sugestoes: { id: string; ticker: string }[];
}

export interface PendenciaIncompleto {
  ativoChave: string;
  ativoId: string;
  ticker: string;
  faltaMicros: number;
  desde: string;
}

export interface RendaFixaAberta {
  ativoChave: string;
  produtoB3: string;
  custoCentavos: number;
}

/** Espelha `portfolio::ativos::PortfolioAtivoResultado`: posições já atualizadas. */
export interface PortfolioAtivoResultado {
  ok: boolean;
  erro: string | null;
  posicoes: PosicaoComCotacao[];
}

/** Espelha `portfolio::vendas::VendaRegistrada`. */
export interface VendaRegistrada {
  id: number;
  /** Valor recebido − custo baixado, na moeda do ativo. */
  resultadoRealizadoCentavos: number;
  /** Pela PTAX do instante da venda; `null` em dólar sem PTAX registrada. */
  resultadoRealizadoCentavosBrl: number | null;
  zerouPosicao: boolean;
}

/** Espelha `portfolio::vendas::PortfolioVendaResultado`. */
export interface PortfolioVendaResultado extends PortfolioAtivoResultado {
  venda: VendaRegistrada | null;
}

export interface FalhaCotacao {
  ticker: string;
  erro: string;
}

export interface AtualizarCotacoesResultado {
  atualizados: number;
  falhas: FalhaCotacao[];
  posicoes: PosicaoComCotacao[];
}

export interface PontoEvolucao {
  data: string;
  valorCentavosBrl: number;
}

/**
 * Espelha os DTOs de `src-tauri/src/portfolio/metas.rs`. Percentuais em
 * pontos-base inteiros (10000 = 100%).
 */
export interface ClasseAlocacaoDetalhe {
  classe: string;
  valorAtualCentavosBrl: number;
  atualBp: number;
  alvoBp: number;
  desvioBp: number;
}

/** Espelha `portfolio::busca::SugestaoAtivo`: pronto para gravar. */
export interface SugestaoAtivo {
  simbolo: string;
  nome: string;
  tipo: TipoAtivo;
  moeda: MoedaAtivo;
  bolsa: string;
}

/** Espelha `portfolio::cotacoes::TituloTesouro`. */
export interface TituloTesouro {
  ticker: string;
  titulo: string;
  /** `AAAA-MM-DD`. */
  vencimento: string;
}

export interface MetaAlocacao {
  classe: string;
  alvoBp: number;
}

/** Espelha `portfolio::metas::MetasSalvarResultado`: sugestão já recalculada. */
export interface MetasSalvarResultado {
  ok: boolean;
  erro: string | null;
  sugestao: SugestaoAporteResultado;
}

export interface SugestaoAporteResultado {
  classes: ClasseAlocacaoDetalhe[];
  classePrioritaria: string | null;
  valorSugeridoCentavos: number | null;
}

/** Espelha `migracao::GastoMensal` (src-tauri/src/migracao/mod.rs). */
export interface GastoMensal {
  ano: string;
  mes: string;
  totalCentavos: number;
}
