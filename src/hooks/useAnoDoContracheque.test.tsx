import { StrictMode } from "react";
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useAnoDoContracheque } from "./useAnoDoContracheque";

function montar(opcoes: Partial<Parameters<typeof useAnoDoContracheque>[0]> = {}) {
  const selecionarAno = vi.fn();
  const props = { ano: "2026" as string | undefined, anos: ["2025", "2026", "2027"], ativo: true, selecionarAno, ...opcoes };
  renderHook((p: typeof props) => useAnoDoContracheque(p), { initialProps: props, wrapper: StrictMode });
  return { selecionarAno: props.selecionarAno };
}

function apertar(init: KeyboardEventInit) {
  const evento = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  act(() => {
    window.dispatchEvent(evento);
  });
  return evento;
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("useAnoDoContracheque", () => {
  it("Alt_seta_para_a_esquerda_vai_ao_ano_anterior_e_para_a_direita_ao_seguinte", () => {
    const { selecionarAno } = montar();
    apertar({ key: "ArrowLeft", altKey: true });
    expect(selecionarAno).toHaveBeenLastCalledWith("2025");
    apertar({ key: "ArrowRight", altKey: true });
    expect(selecionarAno).toHaveBeenLastCalledWith("2027");
    expect(selecionarAno).toHaveBeenCalledTimes(2);
  });

  it("anda_pela_lista_de_anos_mesmo_fora_de_ordem_e_com_buraco", () => {
    const { selecionarAno } = montar({ ano: "2026", anos: ["2028", "2024", "2026"] });
    apertar({ key: "ArrowLeft", altKey: true });
    expect(selecionarAno).toHaveBeenLastCalledWith("2024");
    apertar({ key: "ArrowRight", altKey: true });
    expect(selecionarAno).toHaveBeenLastCalledWith("2028");
  });

  it("fora_da_sub_aba_a_tecla_nao_faz_nada_e_nao_segura_o_voltar_do_webview", () => {
    const { selecionarAno } = montar({ ativo: false });
    const evento = apertar({ key: "ArrowLeft", altKey: true });
    expect(selecionarAno).not.toHaveBeenCalled();
    expect(evento.defaultPrevented).toBe(false);
  });

  it("na_ponta_nao_chama_selecionarAno_mas_segura_o_voltar_do_webview", () => {
    const { selecionarAno } = montar({ ano: "2025" });
    const evento = apertar({ key: "ArrowLeft", altKey: true });
    expect(selecionarAno).not.toHaveBeenCalled();
    expect(evento.defaultPrevented).toBe(true);
  });

  it("com_dialogo_aberto_nao_troca_o_ano_mas_segura_o_voltar_do_webview", () => {
    const dialogo = document.createElement("div");
    dialogo.setAttribute("role", "dialog");
    document.body.appendChild(dialogo);
    const { selecionarAno } = montar();
    const evento = apertar({ key: "ArrowRight", altKey: true });
    expect(selecionarAno).not.toHaveBeenCalled();
    expect(evento.defaultPrevented).toBe(true);
  });

  it("com_alertdialog_aberto_nao_troca_o_ano_mas_segura_o_voltar_do_webview", () => {
    const alerta = document.createElement("div");
    alerta.setAttribute("role", "alertdialog");
    document.body.appendChild(alerta);
    const { selecionarAno } = montar();
    const evento = apertar({ key: "ArrowRight", altKey: true });
    expect(selecionarAno).not.toHaveBeenCalled();
    expect(evento.defaultPrevented).toBe(true);
  });

  it("so_casa_com_alt_e_sem_outros_modificadores", () => {
    const { selecionarAno } = montar();
    apertar({ key: "ArrowLeft" });
    apertar({ key: "ArrowLeft", altKey: true, ctrlKey: true });
    apertar({ key: "ArrowDown", altKey: true });
    expect(selecionarAno).not.toHaveBeenCalled();
  });

  it("sem_ano_nao_faz_nada", () => {
    const { selecionarAno } = montar({ ano: undefined });
    apertar({ key: "ArrowRight", altKey: true });
    expect(selecionarAno).not.toHaveBeenCalled();
  });
});
