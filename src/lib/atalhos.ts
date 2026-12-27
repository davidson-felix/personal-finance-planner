export type EscopoAtalho = "Proteção" | "Geral" | "Visão Geral" | "Extrato" | "Extrato · Contracheque" | "Orçamentos" | "Carteira" | "Calculadoras" | "Zoom";

export interface Atalho {
  id: string;
  teclas: string;
  descricao: string;
  escopo: EscopoAtalho;
}

/*
 * Registro único dos atalhos do app. `useAtalhos` trata privacidade, travar e «?»; os demais moram onde
 * nasceram (`useZoom`, `desfazerProtecao`, `AppShell`, `Orcamentos`) e entram aqui só para o diálogo «?» listar tudo.
 */
export const ATALHOS: readonly Atalho[] = [
  { id: "privacidade", teclas: "Ctrl+Shift+P", descricao: "Esconder ou mostrar valores", escopo: "Proteção" },
  { id: "desfazer", teclas: "Ctrl+Z", descricao: "Desfazer a última alteração na Visão Geral, no Extrato, na Carteira, nos Orçamentos, nas Calculadoras e na Proteção (por 5 s)", escopo: "Geral" },
  { id: "travar", teclas: "Ctrl+Shift+L", descricao: "Travar o app agora (com PIN ativo)", escopo: "Proteção" },
  { id: "ajuda", teclas: "?", descricao: "Mostrar esta lista de atalhos", escopo: "Geral" },
  { id: "central-comandos", teclas: "Ctrl+K", descricao: "Abrir a central de comandos", escopo: "Geral" },
  { id: "barra-lateral", teclas: "Ctrl+B", descricao: "Manter a barra lateral aberta ou recolher", escopo: "Geral" },
  { id: "pagar-conta-da-vez", teclas: "Enter", descricao: "Marcar como paga (com o foco no botão, que é o foco inicial)", escopo: "Visão Geral" },
  { id: "fechar-tabela-analise", teclas: "Esc", descricao: "Fechar a tabela da análise de gastos", escopo: "Visão Geral" },
  { id: "filtrar-extrato", teclas: "Ctrl+F", descricao: "Filtrar contas no Extrato", escopo: "Extrato" },
  { id: "mes-anterior", teclas: "Alt+←", descricao: "Ir para o mês anterior", escopo: "Orçamentos" },
  { id: "mes-seguinte", teclas: "Alt+→", descricao: "Ir para o mês seguinte", escopo: "Orçamentos" },
  { id: "orcamento-trocar-categoria", teclas: "↑ / ↓", descricao: "Trocar de categoria", escopo: "Orçamentos" },
  { id: "orcamento-abrir-detalhe", teclas: "Enter", descricao: "Abrir o detalhe", escopo: "Orçamentos" },
  { id: "orcamento-fechar-detalhe", teclas: "Esc", descricao: "Fechar o detalhe", escopo: "Orçamentos" },
  { id: "carteira-importar-b3", teclas: "Ctrl+I", descricao: "Importar da B3", escopo: "Carteira" },
  { id: "carteira-buscar-ativo", teclas: "/", descricao: "Buscar ativo", escopo: "Carteira" },
  { id: "anotacoes-mes-anterior", teclas: "Alt+←", descricao: "Ir para o mês anterior das anotações", escopo: "Extrato" },
  { id: "anotacoes-mes-seguinte", teclas: "Alt+→", descricao: "Ir para o mês seguinte das anotações (no mais novo, cria o mês seguinte)", escopo: "Extrato" },
  { id: "andar-contas-cartoes", teclas: "↑/↓", descricao: "Andar entre as contas e os cartões", escopo: "Extrato" },
  { id: "contracheque-ano-anterior", teclas: "Alt+←", descricao: "Ir para o ano anterior do Contracheque", escopo: "Extrato · Contracheque" },
  { id: "contracheque-ano-seguinte", teclas: "Alt+→", descricao: "Ir para o ano seguinte do Contracheque", escopo: "Extrato · Contracheque" },
  { id: "contracheque-abrir-pedaco", teclas: "Enter", descricao: "Abrir ou fechar as rubricas de um desconto do Contracheque", escopo: "Extrato · Contracheque" },
  { id: "contracheque-fechar-pedaco", teclas: "Esc", descricao: "Fechar as rubricas abertas do Contracheque", escopo: "Extrato · Contracheque" },
  { id: "mesa-mover", teclas: "Setas", descricao: "Andar entre os cartões da Mesa (Home / End vão às pontas) e trocar opção do gráfico ou modo", escopo: "Calculadoras" },
  { id: "mesa-abrir", teclas: "Enter", descricao: "Abrir a calculadora do cartão", escopo: "Calculadoras" },
  { id: "mesa-voltar", teclas: "Esc", descricao: "Voltar à Mesa", escopo: "Calculadoras" },
  { id: "zoom-mais", teclas: "Ctrl++", descricao: "Aumentar o zoom", escopo: "Zoom" },
  { id: "zoom-menos", teclas: "Ctrl+-", descricao: "Diminuir o zoom", escopo: "Zoom" },
  { id: "zoom-zero", teclas: "Ctrl+0", descricao: "Voltar o zoom a 100%", escopo: "Zoom" },
];

export function atalhoPorId(id: string): Atalho {
  const atalho = ATALHOS.find((a) => a.id === id);
  if (!atalho) throw new Error(`Atalho desconhecido: ${id}`);
  return atalho;
}

function elementoDialogoVisivel(el: Element): boolean {
  if (el.hasAttribute("data-closed")) return false;
  if (el.closest('[hidden], [aria-hidden="true"], [inert]')) return false;
  return true;
}

/** Evita que atalhos globais ou de aba disparem com modal ou confirmação aberta. */
export function temDialogoAberto(): boolean {
  const candidatos = document.querySelectorAll('[role="dialog"], [role="alertdialog"], dialog[open]');
  for (const el of candidatos) {
    if (elementoDialogoVisivel(el)) return true;
  }
  return false;
}

/** `true` só para a combinação exata: «Ctrl+Shift+P» não casa com Ctrl+P nem com Ctrl+Shift+Alt+P. */
type TeclaPressionada = Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey">;

/** Nome como o diálogo «?» mostra («←», «Esc») e como o `key` do evento chega («ArrowLeft», «Escape»). */
const TECLA_DO_EVENTO: Record<string, string> = {
  "←": "ArrowLeft",
  "→": "ArrowRight",
  "↑": "ArrowUp",
  "↓": "ArrowDown",
  Esc: "Escape",
};

export function casaAtalho(evento: TeclaPressionada, teclas: string): boolean {
  const partes = teclas.split("+");
  const ultima = partes[partes.length - 1] === "" ? "+" : partes[partes.length - 1];
  const tecla = TECLA_DO_EVENTO[ultima] ?? ultima;
  const modificadores = new Set(partes.slice(0, -1));
  const exigeCtrl = modificadores.has("Ctrl");
  if ((evento.ctrlKey || evento.metaKey) !== exigeCtrl) return false;
  if (evento.altKey !== modificadores.has("Alt")) return false;
  // Símbolos/pontuação («?», «+», «/», «-») já trazem o Shift embutido no `key`;
  // letras, dígitos e teclas nomeadas (Enter, Escape, Arrow*) exigem correspondência exata de Shift.
  const ehLetra = /^[A-Za-z]$/.test(tecla);
  const exigeValidarShift = ehLetra || /^[0-9]$/.test(tecla) || tecla.length > 1;
  if (exigeValidarShift && evento.shiftKey !== modificadores.has("Shift")) return false;
  return ehLetra ? evento.key.toLowerCase() === tecla.toLowerCase() : evento.key === tecla;
}

export function escoposComAtalhos(): { escopo: EscopoAtalho; atalhos: Atalho[] }[] {
  const ordem: EscopoAtalho[] = ["Proteção", "Geral", "Visão Geral", "Extrato", "Extrato · Contracheque", "Orçamentos", "Carteira", "Calculadoras", "Zoom"];
  return ordem.map((escopo) => ({ escopo, atalhos: ATALHOS.filter((a) => a.escopo === escopo) }));
}
