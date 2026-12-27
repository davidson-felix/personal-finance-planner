// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { ATALHOS, atalhoPorId, casaAtalho, escoposComAtalhos, temDialogoAberto } from "@/lib/atalhos";

afterEach(() => {
  document.body.innerHTML = "";
});

function tecla(init: Partial<Pick<KeyboardEvent, "key" | "ctrlKey" | "altKey" | "shiftKey">>) {
  return { key: "", ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...init };
}

describe("registro central de atalhos", () => {
  it("nenhum_par_de_teclas_se_repete_no_mesmo_escopo", () => {
    const vistos = new Set<string>();
    for (const atalho of ATALHOS) {
      const chave = `${atalho.escopo}|${atalho.teclas}`;
      expect(vistos.has(chave), chave).toBe(false);
      vistos.add(chave);
    }
  });

  it("todo_atalho_tem_id_unico_e_descricao", () => {
    expect(new Set(ATALHOS.map((a) => a.id)).size).toBe(ATALHOS.length);
    for (const atalho of ATALHOS) expect(atalho.descricao.length).toBeGreaterThan(3);
  });

  it("casa_so_a_combinacao_exata_de_modificadores", () => {
    expect(casaAtalho(tecla({ key: "P", ctrlKey: true, shiftKey: true }), "Ctrl+Shift+P")).toBe(true);
    expect(casaAtalho(tecla({ key: "p", ctrlKey: true, shiftKey: true }), "Ctrl+Shift+P")).toBe(true);
    expect(casaAtalho(tecla({ key: "p", ctrlKey: true }), "Ctrl+Shift+P")).toBe(false);
    expect(casaAtalho(tecla({ key: "P", ctrlKey: true, shiftKey: true, altKey: true }), "Ctrl+Shift+P")).toBe(false);
    expect(casaAtalho(tecla({ key: "?", shiftKey: true }), "?")).toBe(true);
    expect(casaAtalho(tecla({ key: "?", ctrlKey: true }), "?")).toBe(false);
  });

  it("agrupa_por_escopo_sem_perder_nenhum_atalho", () => {
    const total = escoposComAtalhos().reduce((soma, grupo) => soma + grupo.atalhos.length, 0);
    expect(total).toBe(ATALHOS.length);
  });

  it("atalho_desfazer_diz_onde_vale", () => {
    const desfazer = ATALHOS.find((a) => a.teclas === "Ctrl+Z");
    expect(desfazer?.descricao).toContain("Carteira");
    expect(desfazer?.descricao).toContain("Proteção");
  });

  it("visao_geral_lista_pagar_e_fechar_tabela_e_desfazer_cita_a_aba", () => {
    const visao = escoposComAtalhos().find((g) => g.escopo === "Visão Geral");
    expect(visao?.atalhos.map((a) => a.teclas)).toEqual(["Enter", "Esc"]);
    expect(ATALHOS.find((a) => a.teclas === "Ctrl+Z")?.descricao).toContain("Visão Geral");
  });

  it("atalho_desfazer_tem_escopo_geral_e_cobre_alteracoes", () => {
    const desfazer = ATALHOS.find((a) => a.teclas === "Ctrl+Z");
    expect(desfazer).toBeDefined();
    expect(desfazer?.escopo).toBe("Geral");
    expect(desfazer?.descricao).toContain("Desfazer");
  });

  it("calculadoras_lista_setas_enter_e_esc_da_mesa", () => {
    const calculadoras = escoposComAtalhos().find((g) => g.escopo === "Calculadoras");
    expect(calculadoras?.atalhos.map((a) => a.teclas)).toEqual(["Setas", "Enter", "Esc"]);
  });

  it("orcamentos_troca_o_mes_com_alt_e_as_setas", () => {
    const orcamentos = escoposComAtalhos().find((g) => g.escopo === "Orçamentos");
    expect(orcamentos?.atalhos.map((a) => [a.id, a.teclas])).toEqual([
      ["mes-anterior", "Alt+←"],
      ["mes-seguinte", "Alt+→"],
      ["orcamento-trocar-categoria", "↑ / ↓"],
      ["orcamento-abrir-detalhe", "Enter"],
      ["orcamento-fechar-detalhe", "Esc"],
    ]);
  });

  it("orcamentos_ensina_o_teclado_da_lista_no_dialogo", () => {
    const orcamentos = escoposComAtalhos().find((g) => g.escopo === "Orçamentos");
    expect(orcamentos?.atalhos.map((a) => [a.id, a.teclas, a.descricao])).toEqual([
      ["mes-anterior", "Alt+←", "Ir para o mês anterior"],
      ["mes-seguinte", "Alt+→", "Ir para o mês seguinte"],
      ["orcamento-trocar-categoria", "↑ / ↓", "Trocar de categoria"],
      ["orcamento-abrir-detalhe", "Enter", "Abrir o detalhe"],
      ["orcamento-fechar-detalhe", "Esc", "Fechar o detalhe"],
    ]);
  });

  it("renda_tem_escopo_proprio_com_alt_e_as_setas_sem_colidir_com_as_anotacoes", () => {
    const renda = escoposComAtalhos().find((g) => g.escopo === ("Extrato · Renda" as any));
    expect(renda).toBeUndefined();
    expect(ATALHOS.some((a) => (a.escopo as string) === "Extrato · Renda" || a.id.startsWith("renda-"))).toBe(false);
  });

  it("contracheque_tem_escopo_proprio_depois_da_renda_com_alt_nas_setas_sem_colidir", () => {
    const contracheque = escoposComAtalhos().find((g) => g.escopo === "Extrato · Contracheque");
    expect(contracheque?.atalhos.map((a) => [a.id, a.teclas, a.descricao])).toEqual([
      ["contracheque-ano-anterior", "Alt+←", "Ir para o ano anterior do Contracheque"],
      ["contracheque-ano-seguinte", "Alt+→", "Ir para o ano seguinte do Contracheque"],
      ["contracheque-abrir-pedaco", "Enter", "Abrir ou fechar as rubricas de um desconto do Contracheque"],
      ["contracheque-fechar-pedaco", "Esc", "Fechar as rubricas abertas do Contracheque"],
    ]);
    const nomes = escoposComAtalhos().map((g) => g.escopo);
    expect(nomes.indexOf("Extrato · Contracheque")).toBe(nomes.indexOf("Extrato") + 1);
  });

  it("o Ctrl+Z do «?» cita o Extrato", () => {
    const desfazer = ATALHOS.find((a) => a.id === "desfazer");
    expect(desfazer?.descricao).toContain("no Extrato");
  });

  it("nenhum atalho de sub-aba removida (Renda) aparece no «?»", () => {
    expect(ATALHOS.some((a) => a.descricao.includes("Renda") || a.id.includes("renda"))).toBe(false);
    expect(escoposComAtalhos().some((g) => (g.escopo as string).includes("Renda"))).toBe(false);
  });

  it("seta_do_registro_casa_com_a_tecla_ArrowLeft_e_ArrowRight_e_exige_o_alt", () => {
    expect(casaAtalho({ key: "ArrowLeft", altKey: true, ctrlKey: false, metaKey: false, shiftKey: false }, "Alt+←")).toBe(true);
    expect(casaAtalho({ key: "ArrowRight", altKey: true, ctrlKey: false, metaKey: false, shiftKey: false }, "Alt+→")).toBe(true);
    expect(casaAtalho({ key: "ArrowLeft", altKey: false, ctrlKey: false, metaKey: false, shiftKey: false }, "Alt+←")).toBe(false);
    expect(casaAtalho({ key: "ArrowLeft", altKey: true, ctrlKey: true, metaKey: false, shiftKey: false }, "Alt+←")).toBe(false);
  });
  // decisão D-VG-11 de 03/11: o «?» diz que o Enter paga só com o foco no botão.
  it("enter_da_visao_geral_explica_que_vale_com_o_foco_no_botao", () => {
    const pagar = ATALHOS.find((a) => a.id === "pagar-conta-da-vez");
    expect(pagar?.teclas).toBe("Enter");
    expect(pagar?.descricao).toBe("Marcar como paga (com o foco no botão, que é o foco inicial)");
  });

  // decisão I-CAR-4 de 14/11/2026: escopo Carteira lista Importar da B3 (Ctrl+I) e Buscar ativo (/) entre Orçamentos e Calculadoras
  it("carteira_tem_escopo_proprio_com_importar_b3_e_buscar_ativo_entre_orcamentos_e_calculadoras", () => {
    const carteira = escoposComAtalhos().find((g) => g.escopo === "Carteira");
    expect(carteira?.atalhos.map((a) => [a.id, a.teclas, a.descricao])).toEqual([
      ["carteira-importar-b3", "Ctrl+I", "Importar da B3"],
      ["carteira-buscar-ativo", "/", "Buscar ativo"],
    ]);
    const nomes = escoposComAtalhos().map((g) => g.escopo);
    expect(nomes.indexOf("Carteira")).toBe(nomes.indexOf("Orçamentos") + 1);
    expect(nomes.indexOf("Calculadoras")).toBe(nomes.indexOf("Carteira") + 1);
  });

  // decisão I-CAR-4 de 14/11/2026: atalhoPorId recupera os atalhos de importação da B3 e de busca de ativo da Carteira
  it("atalhoPorId_recupera_os_atalhos_da_carteira", () => {
    const importar = atalhoPorId("carteira-importar-b3");
    expect(importar).toEqual({
      id: "carteira-importar-b3",
      teclas: "Ctrl+I",
      descricao: "Importar da B3",
      escopo: "Carteira",
    });

    const buscar = atalhoPorId("carteira-buscar-ativo");
    expect(buscar).toEqual({
      id: "carteira-buscar-ativo",
      teclas: "/",
      descricao: "Buscar ativo",
      escopo: "Carteira",
    });
  });

  it("temDialogoAberto_detecta_dialog_e_alertdialog", () => {
    expect(temDialogoAberto()).toBe(false);

    const dialogo = document.createElement("div");
    dialogo.setAttribute("role", "dialog");
    document.body.appendChild(dialogo);
    expect(temDialogoAberto()).toBe(true);

    dialogo.remove();
    expect(temDialogoAberto()).toBe(false);

    const alerta = document.createElement("div");
    alerta.setAttribute("role", "alertdialog");
    document.body.appendChild(alerta);
    expect(temDialogoAberto()).toBe(true);
  });

  it("(INT-CSC-L6) mapeia Esc para Escape e valida shiftKey em dígitos e teclas nomeadas mantendo símbolos flexíveis", () => {
    expect(casaAtalho(tecla({ key: "Escape" }), "Esc")).toBe(true);
    expect(casaAtalho(tecla({ key: "Escape", shiftKey: true }), "Esc")).toBe(false);
    expect(casaAtalho(tecla({ key: "ArrowLeft", altKey: true, shiftKey: true }), "Alt+←")).toBe(false);
    expect(casaAtalho(tecla({ key: "ArrowRight", altKey: true, shiftKey: true }), "Alt+→")).toBe(false);
    expect(casaAtalho(tecla({ key: "0", ctrlKey: true, shiftKey: true }), "Ctrl+0")).toBe(false);
    expect(casaAtalho(tecla({ key: "0", ctrlKey: true, shiftKey: false }), "Ctrl+0")).toBe(true);
    expect(casaAtalho(tecla({ key: "Enter", shiftKey: true }), "Enter")).toBe(false);
    expect(casaAtalho(tecla({ key: "Enter", shiftKey: false }), "Enter")).toBe(true);
    expect(casaAtalho(tecla({ key: "?", shiftKey: true }), "?")).toBe(true);
    expect(casaAtalho(tecla({ key: "+", ctrlKey: true, shiftKey: true }), "Ctrl++")).toBe(true);
  });

  it("(INT-CSC-L8) temDialogoAberto ignora hidden, aria-hidden, data-closed e inert, e inclui dialog[open]", () => {
    const oculto = document.createElement("div");
    oculto.setAttribute("role", "dialog");
    oculto.setAttribute("hidden", "");
    document.body.appendChild(oculto);
    expect(temDialogoAberto()).toBe(false);
    oculto.remove();

    const ariaOculto = document.createElement("div");
    ariaOculto.setAttribute("role", "dialog");
    ariaOculto.setAttribute("aria-hidden", "true");
    document.body.appendChild(ariaOculto);
    expect(temDialogoAberto()).toBe(false);
    ariaOculto.remove();

    const fechando = document.createElement("div");
    fechando.setAttribute("role", "dialog");
    fechando.setAttribute("data-closed", "");
    document.body.appendChild(fechando);
    expect(temDialogoAberto()).toBe(false);
    fechando.remove();

    const ancestralInert = document.createElement("div");
    ancestralInert.setAttribute("inert", "");
    const dentroInert = document.createElement("div");
    dentroInert.setAttribute("role", "dialog");
    ancestralInert.appendChild(dentroInert);
    document.body.appendChild(ancestralInert);
    expect(temDialogoAberto()).toBe(false);
    ancestralInert.remove();

    const nativoFechado = document.createElement("dialog");
    document.body.appendChild(nativoFechado);
    expect(temDialogoAberto()).toBe(false);

    nativoFechado.setAttribute("open", "");
    expect(temDialogoAberto()).toBe(true);
  });
});
