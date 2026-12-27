import { useEffect, useSyncExternalStore } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import {
  lerZoomSalvo,
  normalizarZoom,
  proximoNivelZoom,
  salvarZoom,
  ZOOM_PADRAO,
} from "@/lib/zoom";

/**
 * Deslocamento acumulado da roda que vale um degrau. Um "clique" de mouse
 * comum = 100px (passa direto); touchpad e pinça mandam deltas de 2–10px e
 * precisam acumular. Sem isso, uma pinçada pulava 10 degraus de uma vez.
 */
const LIMIAR_RODA_PX = 50;

let fatorAtual = lerZoomSalvo();
const ouvintes = new Set<() => void>();
let filaAplicacao: Promise<void> = Promise.resolve();

function assinar(ouvinte: () => void) {
  ouvintes.add(ouvinte);
  return () => {
    ouvintes.delete(ouvinte);
  };
}

function lerFator() {
  return fatorAtual;
}

/**
 * Contador de "o zoom foi mexido": o visor assina e reaparece a cada aviso, inclusive
 * quando o fator não muda (Ctrl + roda no limite de 50% ou 200%).
 */
let avisos = 0;
const ouvintesAviso = new Set<() => void>();

function assinarAviso(ouvinte: () => void) {
  ouvintesAviso.add(ouvinte);
  return () => {
    ouvintesAviso.delete(ouvinte);
  };
}

function lerAvisos() {
  return avisos;
}

function avisarZoom() {
  avisos += 1;
  ouvintesAviso.forEach((ouvinte) => ouvinte());
}

/** Serializa as chamadas IPC: girar a roda rápido dispara vários setZoom, e uma resposta atrasada não pode sobrescrever um fator mais novo. */
function aplicarNoWebview(fator: number) {
  filaAplicacao = filaAplicacao
    .then(() => getCurrentWebview().setZoom(fator))
    .catch((erro: unknown) => {
      console.error("[zoom] não foi possível aplicar o zoom no webview", erro);
    });
}

export function definirZoom(fator: number) {
  const novo = normalizarZoom(fator);
  if (novo === fatorAtual) {
    avisarZoom();
    return;
  }
  fatorAtual = novo;
  salvarZoom(novo);
  aplicarNoWebview(novo);
  ouvintes.forEach((ouvinte) => ouvinte());
  avisarZoom();
}

export function aumentarZoom() {
  definirZoom(proximoNivelZoom(fatorAtual, 1));
}

export function diminuirZoom() {
  definirZoom(proximoNivelZoom(fatorAtual, -1));
}

export function redefinirZoom() {
  definirZoom(ZOOM_PADRAO);
}

/** Chamado uma vez em `main.tsx`, antes do render: reaplica o zoom da última sessão. */
export function aplicarZoomSalvo() {
  if (fatorAtual !== ZOOM_PADRAO) aplicarNoWebview(fatorAtual);
}

export function useZoomFator(): number {
  return useSyncExternalStore(assinar, lerFator);
}

/** Muda a cada ajuste de zoom (mesmo sem mudar o fator). Só o visor usa. */
export function useZoomAvisos(): number {
  return useSyncExternalStore(assinarAviso, lerAvisos);
}

/**
 * Ctrl + roda do mouse (ou pinça do touchpad, que o Chromium entrega como
 * wheel + ctrlKey) e Ctrl + "+" / "=" / "-" / "0", inclusive no teclado
 * numérico. Montado UMA vez em `App`, então vale também na tela de bloqueio.
 */
export function useAtalhosZoom() {
  useEffect(() => {
    let acumulado = 0;

    function aoRolar(evento: WheelEvent) {
      if (!evento.ctrlKey) return;
      evento.preventDefault();
      if (Math.sign(evento.deltaY) !== Math.sign(acumulado)) acumulado = 0;
      acumulado += evento.deltaY;
      if (Math.abs(acumulado) < LIMIAR_RODA_PX) return;
      if (acumulado < 0) aumentarZoom();
      else diminuirZoom();
      acumulado = 0;
    }

    function aoTeclar(evento: KeyboardEvent) {
      if (evento.isComposing || evento.keyCode === 229) return;
      if (!(evento.ctrlKey || evento.metaKey) || evento.altKey) return;
      const { key, code } = evento;
      if (key === "+" || key === "=" || code === "NumpadAdd") {
        evento.preventDefault();
        aumentarZoom();
      } else if (key === "-" || code === "NumpadSubtract") {
        evento.preventDefault();
        diminuirZoom();
      } else if (key === "0" || code === "Numpad0") {
        evento.preventDefault();
        redefinirZoom();
      }
    }

    // passive: false é obrigatório, senão o preventDefault da roda é ignorado.
    window.addEventListener("wheel", aoRolar, { passive: false });
    window.addEventListener("keydown", aoTeclar);
    return () => {
      window.removeEventListener("wheel", aoRolar);
      window.removeEventListener("keydown", aoTeclar);
    };
  }, []);
}
