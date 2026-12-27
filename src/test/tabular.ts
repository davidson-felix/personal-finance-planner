import { act } from "@testing-library/react";

/** Conteúdo de `<details>` fechado não é desenhado, então o navegador só para no `<summary>` dele. */
function visivelNoDetails(el: HTMLElement): boolean {
  const recolhido = el.closest("details:not([open])");
  return !recolhido || (el.tagName === "SUMMARY" && el.parentElement === recolhido);
}

/** O que o Tab do navegador visita, em ordem de DOM. */
export function tabbaveis(): HTMLElement[] {
  const seletor = "a[href], button, input, select, textarea, summary, [tabindex]";
  return Array.from(document.body.querySelectorAll<HTMLElement>(seletor)).filter(
    (el) => !el.hasAttribute("disabled") && el.getAttribute("tabindex") !== "-1" && visivelNoDetails(el),
  );
}

/** Tab / Shift+Tab nativos: o jsdom não move o foco sozinho, então o teste move como o navegador moveria. */
export function tab(voltar = false) {
  const lista = tabbaveis();
  const ativo = document.activeElement as HTMLElement;
  let proximo: HTMLElement | undefined;
  if (lista.includes(ativo)) {
    const atual = lista.indexOf(ativo);
    proximo = voltar ? lista[atual <= 0 ? lista.length - 1 : atual - 1] : lista[(atual + 1) % lista.length];
  } else {
    // Foco num alvo programático (tabindex=-1, ex.: título da seção): o navegador segue a ordem do DOM a partir dele.
    const depois = (el: HTMLElement) => Boolean(ativo.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING);
    proximo = voltar ? [...lista].reverse().find((el) => !depois(el)) : lista.find(depois);
  }
  const alvo = proximo;
  if (alvo) act(() => alvo.focus());
}

/** Nome acessível curto do elemento focado (aria-label ou texto). */
export function focado(): string {
  const el = document.activeElement as HTMLElement;
  return (el.getAttribute("aria-label") ?? el.textContent ?? "").trim();
}
