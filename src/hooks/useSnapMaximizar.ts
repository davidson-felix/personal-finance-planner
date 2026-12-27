import { useEffect, useRef, useState, type RefObject } from "react";
import { listen } from "@tauri-apps/api/event";
import { invokeCommand } from "@/lib/tauri";
import { EVENTO_SNAP, mesmoRetangulo, retanguloFisico, type RetanguloFisico, type SinalSnap } from "@/lib/janelaSnap";

/**
 * Faz o Windows 11 abrir os layouts de encaixe no hover do botão Maximizar.
 * Mede o botão e avisa o Rust (que cobre o botão com uma janela filha transparente); recebe de volta
 * hover/clique, porque com a janela filha por cima o botão HTML deixa de receber o mouse.
 * Só medidas novas viram IPC e só mudança de hover/pressão vira render (plano Orçamentos, Q2–Q4).
 */
export function useSnapMaximizar(botao: RefObject<HTMLButtonElement | null>, aoClicar: () => void) {
  const [sobre, setSobre] = useState(false);
  const [pressionado, setPressionado] = useState(false);
  const ultimo = useRef<RetanguloFisico | null>(null);

  useEffect(() => {
    const el = botao.current;
    if (!el) return;
    let quadro = 0;
    let ativo = true;
    let desligar: (() => void) | undefined;

    const medir = () => {
      quadro = 0;
      const r = retanguloFisico(el.getBoundingClientRect(), window.devicePixelRatio);
      if (mesmoRetangulo(ultimo.current, r)) return;
      ultimo.current = r;
      invokeCommand("janela_snap_posicionar", { ...r }).catch(() => {
        ultimo.current = null; // tenta de novo na próxima medida
      });
    };
    const agendar = () => {
      if (!quadro) quadro = requestAnimationFrame(medir);
    };

    const observador = new ResizeObserver(agendar);
    observador.observe(el);
    observador.observe(document.documentElement);
    window.addEventListener("resize", agendar); // DPI e zoom mudam o devicePixelRatio sem mudar o layout
    agendar();

    void listen<SinalSnap>(EVENTO_SNAP, ({ payload }) => {
      if (payload === "enter") setSobre(true);
      else if (payload === "down") setPressionado(true);
      else if (payload === "leave") {
        setSobre(false);
        setPressionado(false);
      } else if (payload === "click") {
        setPressionado(false);
        aoClicar();
      }
    })
      .catch(() => null)
      .then((fn) => {
        if (ativo) desligar = fn ?? undefined;
        else fn?.();
      })
      .catch(() => {});

    return () => {
      ativo = false;
      desligar?.();
      observador.disconnect();
      window.removeEventListener("resize", agendar);
      if (quadro) cancelAnimationFrame(quadro);
    };
  }, [botao, aoClicar]);

  return { sobre, pressionado };
}
