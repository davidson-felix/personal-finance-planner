/**
 * Regras compartilhadas para arrastar a janela sem moldura pelas bordas e pela
 * barra superior sem roubar cliques de botões, links, campos ou diálogos.
 */

export const SELETOR_INTERATIVO =
  'a, button, input, select, textarea, label, summary, [role="button"], [role="link"], [role="menuitem"], [role="option"], [role="tab"], [role="switch"], [role="checkbox"], [role="combobox"], [role="dialog"], [contenteditable="true"], [data-sem-arrastar]';

export interface EventoMouseArraste {
  button: number;
  detail: number;
  defaultPrevented: boolean;
  target: EventTarget | null;
}

export interface JanelaArrastavel {
  startDragging?: () => Promise<void>;
  toggleMaximize?: () => Promise<void>;
}

export function ehAlvoInterativo(alvo: EventTarget | null): boolean {
  return alvo instanceof Element && Boolean(alvo.closest(SELETOR_INTERATIVO));
}

export function iniciarArrasteSeLivre(
  evento: EventoMouseArraste,
  janela: JanelaArrastavel,
  opcoes?: { permitirDuploClique?: boolean; respeitarDragRegionNativo?: boolean },
): "arrastar" | "maximizar" | null {
  if (evento.defaultPrevented || evento.button !== 0 || ehAlvoInterativo(evento.target)) {
    return null;
  }
  if (
    opcoes?.respeitarDragRegionNativo &&
    evento.target instanceof Element &&
    evento.target.closest("[data-tauri-drag-region]")
  ) {
    return null;
  }
  if (opcoes?.permitirDuploClique && evento.detail >= 2) {
    void janela.toggleMaximize?.().catch(() => {});
    return "maximizar";
  }
  if (evento.detail <= 1) {
    void janela.startDragging?.().catch(() => {});
    return "arrastar";
  }
  return null;
}
