/**
 * Âncoras de seção de Configurações para outra tela navegar direto até elas:
 * `navigate("/configuracoes", { state: { secao: SECAO_SENHAS_PDF } })`.
 * O app usa createHashRouter — por isso state, nunca `<a href="#...">`.
 * Arquivo à parte para o Extrato não puxar o chunk inteiro de Configurações.
 */
export const SECAO_SENHAS_PDF = "senhas-pdf";

/** Seções que a faixa de saúde abre (o foco vai ao título delas). */
export const SECAO_PASTA = "pasta-documentos";
export const SECAO_BACKUP = "backup";
export const SECAO_BLOQUEIO = "bloqueio";
export const SECAO_PROTECAO = "protecao";

export interface EstadoNavegacaoConfig {
  secao?: string;
}

/** Assuntos do menu lateral de Configurações (redesenho F). */
export type AssuntoConfig =
  | "protecao"
  | "backup"
  | "arquivos"
  | "avisos"
  | "aparencia"
  | "sobre";

export interface AssuntoConfigItem {
  readonly id: AssuntoConfig;
  readonly nome: string;
  readonly descricao: string;
  readonly icone: AssuntoConfig;
}

/**
 * Assuntos de Configurações (ordem, rótulo e descrição de CATS no protótipo F,
 * com ícone correspondente a ICONES e sem F8 em Avisos).
 */
export const ASSUNTOS: readonly AssuntoConfigItem[] = [
  {
    id: "protecao",
    nome: "Proteção e PIN",
    descricao: "Quem vê seus valores e quando o app tranca.",
    icone: "protecao",
  },
  {
    id: "backup",
    nome: "Backup",
    descricao: "Cópias do banco e o teste de que elas abrem.",
    icone: "backup",
  },
  {
    id: "arquivos",
    nome: "Arquivos e PDFs",
    descricao: "Onde ficam as faturas e como o app lê cada uma.",
    icone: "arquivos",
  },
  {
    id: "avisos",
    nome: "Avisos e atalhos",
    descricao: "Lembretes do Windows e o rodapé.",
    icone: "avisos",
  },
  {
    id: "aparencia",
    nome: "Aparência",
    descricao: "Tamanho, ícone e como o app abre.",
    icone: "aparencia",
  },
  {
    id: "sobre",
    nome: "Sobre",
    descricao: "Versão que está aberta agora.",
    icone: "sobre",
  },
] as const;

/** Mapeamento de cada seção existente para o assunto correspondente no menu lateral. */
export const ASSUNTO_DA_SECAO: Record<string, AssuntoConfig> = {
  [SECAO_SENHAS_PDF]: "arquivos",
  [SECAO_PASTA]: "arquivos",
  [SECAO_BACKUP]: "backup",
  [SECAO_BLOQUEIO]: "protecao",
  [SECAO_PROTECAO]: "protecao",
};
