import { useEffect } from "react";
import { toast } from "sonner";
import { mensagemDeErro } from "@/lib/erros";
import { avisarErro, avisarGravado } from "@/lib/feedback";
import { mensagemErroCarteira } from "@/lib/mensagemErroCarteira";

/** Quanto tempo o toast e o `Ctrl+Z` valem depois de desligar uma camada ou mudar uma opção (P8 §5.1). */
export const JANELA_DESFAZER_MS = 5000;

const CAPACIDADE_PILHA = 3;

interface ItemDesfazer {
  desfazer: () => void | Promise<void>;
  mensagem?: string;
  classe?: string;
  criadoEm: number;
  timer: ReturnType<typeof setTimeout>;
  exibindoToast?: boolean;
  toastId?: string | number;
}

const pilha: ItemDesfazer[] = [];

function expirarItem(item: ItemDesfazer) {
  const idx = pilha.indexOf(item);
  if (idx !== -1) {
    pilha.splice(idx, 1);
  }
  if (item.exibindoToast) {
    toast.dismiss?.(item.toastId);
    item.exibindoToast = false;
    item.toastId = undefined;
    mostrarAvisoDoTopo();
  }
}

function expurgarVencidos() {
  const agora = Date.now();
  for (let i = pilha.length - 1; i >= 0; i -= 1) {
    const item = pilha[i];
    if (agora - item.criadoEm >= JANELA_DESFAZER_MS) {
      clearTimeout(item.timer);
      if (item.exibindoToast) {
        toast.dismiss?.(item.toastId);
        item.exibindoToast = false;
        item.toastId = undefined;
      }
      pilha.splice(i, 1);
    }
  }
}

function mostrarAvisoDoTopo() {
  expurgarVencidos();

  if (pilha.length === 0) return;

  const topo = pilha[pilha.length - 1];
  if (topo.exibindoToast) return;

  if (topo.mensagem) {
    const tempoRestante = Math.max(0, JANELA_DESFAZER_MS - (Date.now() - topo.criadoEm));
    if (tempoRestante > 0) {
      const executar = () => {
        if (pilha[pilha.length - 1] !== topo) return;
        desfazerUltima();
      };
      const idToast = toast.success(topo.mensagem, {
        duration: tempoRestante,
        action: { label: "Desfazer", onClick: executar },
        ...(topo.classe ? { className: topo.classe } : {}),
      });
      topo.exibindoToast = true;
      topo.toastId = idToast;
    }
  }
}

/** Limpa qualquer ação pendente de desfazer (útil em testes e transições). */
export function limparDesfazerPendente() {
  while (pilha.length > 0) {
    const item = pilha.pop()!;
    clearTimeout(item.timer);
    if (item.exibindoToast) {
      toast.dismiss?.(item.toastId);
      item.exibindoToast = false;
      item.toastId = undefined;
    }
  }
}

/**
 * Registra uma ação desfazível por 5 s sem emitir toast.
 * Usado quando a tela já tem seu próprio aviso/faixa de desfazer.
 */
export function registrarDesfazer(desfazer: () => void | Promise<void>) {
  limparDesfazerPendente();
  const agora = Date.now();
  const item: ItemDesfazer = {
    desfazer,
    criadoEm: agora,
    timer: null as unknown as ReturnType<typeof setTimeout>,
  };
  item.timer = setTimeout(() => {
    expirarItem(item);
  }, JANELA_DESFAZER_MS);
  pilha.push(item);
}

/**
 * Se a ação pendente for exatamente esta, limpa o pendente.
 */
export function esquecerSePendente(desfazer: (() => void | Promise<void>) | null | undefined) {
  if (!desfazer) return;
  const idx = pilha.findIndex((item) => item.desfazer === desfazer);
  if (idx !== -1) {
    const [item] = pilha.splice(idx, 1);
    clearTimeout(item.timer);
    if (item.exibindoToast) {
      toast.dismiss?.(item.toastId);
      item.exibindoToast = false;
      item.toastId = undefined;
      mostrarAvisoDoTopo();
    }
  }
}

export interface OpcoesDesfazer {
  empilhar?: boolean;
}

/**
 * Avisa a mudança com «Desfazer» por 5 s.
 * Sem `empilhar`: só a última mudança fica desfazível (limpa a pilha inteira).
 * Com `empilhar`: entra numa pilha de até 3 (a mais antiga sai se entrar a quarta);
 * continua um aviso só na tela, o da última ação; cada ação vale 5 s a partir da sua própria entrada;
 * o botão «Desfazer» e o Ctrl+Z desfazem a última e, depois dela, o aviso passa a mostrar a anterior (se ainda dentro dos 5 s).
 * `classe` dá ao toast o tema da aba (o `<Toaster>` mora fora de `[data-tema]`).
 */
export function oferecerDesfazer(
  mensagem: string,
  desfazer: () => void | Promise<void>,
  classe?: string,
  opcoes?: OpcoesDesfazer,
) {
  if (opcoes?.empilhar) {
    if (pilha.length > 0) {
      const topoAnterior = pilha[pilha.length - 1];
      if (topoAnterior.exibindoToast) {
        toast.dismiss?.(topoAnterior.toastId);
        topoAnterior.exibindoToast = false;
        topoAnterior.toastId = undefined;
      }
    }

    if (pilha.length >= CAPACIDADE_PILHA) {
      const maisAntiga = pilha.shift()!;
      clearTimeout(maisAntiga.timer);
      if (maisAntiga.exibindoToast) {
        toast.dismiss?.(maisAntiga.toastId);
        maisAntiga.exibindoToast = false;
        maisAntiga.toastId = undefined;
      }
    }

    const agora = Date.now();
    const novoItem: ItemDesfazer = {
      desfazer,
      mensagem,
      classe,
      criadoEm: agora,
      timer: null as unknown as ReturnType<typeof setTimeout>,
    };
    novoItem.timer = setTimeout(() => {
      expirarItem(novoItem);
    }, JANELA_DESFAZER_MS);
    pilha.push(novoItem);

    const executar = () => {
      if (pilha[pilha.length - 1] !== novoItem) return;
      desfazerUltima();
    };
    const idToast = toast.success(mensagem, {
      duration: JANELA_DESFAZER_MS,
      action: { label: "Desfazer", onClick: executar },
      ...(classe ? { className: classe } : {}),
    });
    novoItem.exibindoToast = true;
    novoItem.toastId = idToast;
  } else {
    limparDesfazerPendente();

    const agora = Date.now();
    const novoItem: ItemDesfazer = {
      desfazer,
      mensagem,
      classe,
      criadoEm: agora,
      timer: null as unknown as ReturnType<typeof setTimeout>,
    };
    novoItem.timer = setTimeout(() => {
      expirarItem(novoItem);
    }, JANELA_DESFAZER_MS);
    pilha.push(novoItem);

    const executar = () => {
      if (pilha[pilha.length - 1] !== novoItem) return;
      desfazerUltima();
    };
    const idToast = toast.success(mensagem, {
      duration: JANELA_DESFAZER_MS,
      action: { label: "Desfazer", onClick: executar },
      ...(classe ? { className: classe } : {}),
    });
    novoItem.exibindoToast = true;
    novoItem.toastId = idToast;
  }
}

/** Foco em campo de texto: o `Ctrl+Z` é do texto, não da proteção. */
function emCampoDeTexto(alvo: EventTarget | null): boolean {
  const elemento =
    alvo instanceof HTMLElement
      ? alvo
      : alvo instanceof Node
        ? alvo.parentElement
        : null;
  if (!elemento) return false;
  if (
    elemento.isContentEditable ||
    elemento instanceof HTMLInputElement ||
    elemento instanceof HTMLTextAreaElement
  ) {
    return true;
  }
  return elemento.closest('[contenteditable="true"], [contenteditable=""], [role="textbox"]') !== null;
}

/** Modal, confirmação, menu ou select aberto: `Ctrl+Z` não dispara desfazer global por baixo (popovers não-modais como Recentes permitem desfazer). */
function temModalOuMenuAberto(): boolean {
  return (
    document.querySelector(
      '[role="dialog"][data-slot="dialog-content"], [role="dialog"][aria-modal="true"], [role="alertdialog"], [role="menu"], [data-slot="select-content"][data-open]',
    ) !== null
  );
}

export function ehCtrlZ(evento: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean; key: string }) {
  return (evento.ctrlKey || evento.metaKey) && !evento.shiftKey && !evento.altKey && evento.key.toLowerCase() === "z";
}

/**
 * Desfaz a última mudança, se ainda valer. Para o campo que acabou de gravar e não tem texto
 * novo (o meta do Orçamentos): ali o ouvinte da janela se cala, e o Ctrl+Z ficaria sem efeito.
 */
export function desfazerUltima(): boolean {
  expurgarVencidos();
  if (pilha.length === 0) return false;
  const item = pilha.pop()!;
  clearTimeout(item.timer);
  if (item.exibindoToast) {
    toast.dismiss?.(item.toastId);
    item.exibindoToast = false;
    item.toastId = undefined;
  }
  try {
    const resultado = item.desfazer();
    if (resultado && typeof resultado.then === "function") {
      void resultado.catch((erro: unknown) => {
        avisarErro(mensagemDeErro(erro) || "Não foi possível desfazer. Tente de novo.");
      });
    }
  } catch (erro: unknown) {
    avisarErro(mensagemDeErro(erro) || "Não foi possível desfazer. Tente de novo.");
  }
  mostrarAvisoDoTopo();
  return true;
}

export function useCtrlZDaProtecao(ativo = true) {
  useEffect(() => {
    if (!ativo) return;
    function aoTeclar(evento: KeyboardEvent) {
      // `defaultPrevented`: um painel com Desfazer próprio (a caixa de entrada) já tratou este Ctrl+Z.
      if (
        !ehCtrlZ(evento) ||
        evento.repeat ||
        evento.isComposing ||
        evento.keyCode === 229 ||
        evento.defaultPrevented ||
        emCampoDeTexto(evento.target) ||
        temModalOuMenuAberto()
      ) {
        return;
      }
      expurgarVencidos();
      if (pilha.length === 0) return;
      evento.preventDefault();
      desfazerUltima();
    }
    window.addEventListener("keydown", aoTeclar);
    return () => window.removeEventListener("keydown", aoTeclar);
  }, [ativo]);
}

export { useCtrlZDaProtecao as useCtrlZDesfazer };

export async function executarDesfazer(
  emVoo: { current: boolean },
  acao: () => Promise<{ ok: boolean; erro?: string | null }>,
  mensagemOk: string,
): Promise<void> {
  if (emVoo.current) return;
  emVoo.current = true;
  try {
    const res = await acao();
    if (!res.ok) {
      avisarErro(res.erro ? mensagemErroCarteira(res.erro) : "Não foi possível desfazer. Tente de novo.");
    } else {
      avisarGravado(mensagemOk);
    }
  } catch (erro) {
    avisarErro(erro instanceof Error ? erro.message : "Não foi possível desfazer. Tente de novo.");
  } finally {
    emVoo.current = false;
  }
}
