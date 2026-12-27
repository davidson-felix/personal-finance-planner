import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { definirOculto } from "@/lib/privacidade";
import { chamadasDe, ipc, reiniciarIpc } from "@/test/protecaoIpc";
import { assentar } from "@/test/protecaoRender";
import { ModalResumoIA } from "./ModalResumoIA";

const { toastMock, previaControle } = vi.hoisted(() => ({
  toastMock: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), dismiss: vi.fn() }),
  previaControle: { segurar: false, soltar: null as (() => void) | null },
}));
vi.mock("sonner", () => ({ toast: toastMock }));
vi.mock("@/lib/tauri", async (importarOriginal) => {
  const original = await importarOriginal<typeof import("@/lib/tauri")>();
  const { responder: rustFalso } = await import("@/test/protecaoIpc");
  const interceptar = async (cmd: string, args?: Record<string, unknown>) => {
    if (cmd === "protecao_resumo_ia_previa" && previaControle.segurar) {
      previaControle.segurar = false;
      await new Promise<void>((r) => {
        previaControle.soltar = r;
      });
    }
    return rustFalso(cmd, args);
  };
  return {
    ...original,
    invokeCommand: interceptar,
    invokeProtecao: (cmd: string, args?: Record<string, unknown>) =>
      interceptar(cmd, args).catch((erro: unknown) => {
        throw original.comoErroDeProtecao(erro);
      }),
  };
});

// Stubs de jsdom que o Dialog do Base UI exige (mesmo molde de ModalBackupCifrado.test.tsx).
beforeEach(() => {
  reiniciarIpc();
  previaControle.segurar = false;
  previaControle.soltar = null;
  definirOculto(false);
  toastMock.success.mockReset();
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.setPointerCapture = () => {};
  Element.prototype.releasePointerCapture = () => {};
  Element.prototype.scrollIntoView = () => {};
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  definirOculto(false);
  window.location.hash = "";
});

/** Botão que abre o diálogo, como o interruptor da linha «Resumo para IA». */
function Bancada({ jaLigada = false }: { jaLigada?: boolean }) {
  const [aberto, setAberto] = useState(false);
  return (
    <>
      <button type="button" id="gatilho" onClick={() => setAberto(true)}>
        Abrir
      </button>
      <ModalResumoIA
        aberto={aberto}
        jaLigada={jaLigada}
        idDoGatilho="gatilho"
        aoAbrirCarteira={() => {
          window.location.hash = "#/carteira";
        }}
        aoFechar={() => setAberto(false)}
      />
    </>
  );
}

async function abrir(jaLigada = false) {
  const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={cliente}>
      <Bancada jaLigada={jaLigada} />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Abrir" }));
  // A prévia vem do Rust (falso) de forma assíncrona: espera o «Carregando…» sair em vez de contar milissegundos.
  await waitFor(() => expect(screen.queryByText("Carregando…")).toBeNull());
  await assentar();
}

const ligar = () => screen.getByRole("button", { name: "Ligar e gravar" });
const gravacoes = () => chamadasDe("protecao_resumo_ia_gravar");

describe("ModalResumoIA", () => {
  it("ligar_so_depois_da_previa_e_nada_e_gravado_ao_abrir", async () => {
    await abrir();
    const dialogo = within(screen.getByRole("dialog"));

    expect(dialogo.getByText("Patrimônio total")).toBeTruthy();
    expect(dialogo.getByText("Ações BR")).toBeTruthy();
    expect(dialogo.getByText("Por destino: sem dados ainda.")).toBeTruthy();
    expect(dialogo.getByText("Metas: sem dados ainda.")).toBeTruthy();
    expect(dialogo.getByText("Ver JSON exato")).toBeTruthy();
    expect(chamadasDe("protecao_resumo_ia_previa")).toHaveLength(1);
    expect(gravacoes()).toHaveLength(0);
    expect(ligar().className).toContain("bg-cta");

    fireEvent.click(ligar());
    await assentar();

    expect(gravacoes()).toHaveLength(1);
    expect(toastMock.success).toHaveBeenCalledWith("Resumo ligado e gravado.", { duration: 2000 });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("json_exato_e_o_mesmo_objeto_da_previa_sem_campo_de_posicao", async () => {
    await abrir();

    const texto = screen.getByRole("dialog").querySelector("pre")?.textContent ?? "";

    expect(JSON.parse(texto)).toEqual(ipc.resumoPrevia);
    expect(Object.keys(JSON.parse(texto)).sort()).toEqual([
      "geradoEm",
      "metasProgresso",
      "patrimonioTotalCentavosBrl",
      "porClasse",
      "porDestino",
    ]);
  });

  it("clique_duplo_em_ligar_grava_uma_vez", async () => {
    await abrir();
    ipc.segurarProximo = true;

    fireEvent.click(ligar());
    fireEvent.click(ligar());
    await waitFor(() => expect(ipc.soltar).not.toBeNull());
    await act(async () => ipc.soltar?.());
    await assentar();

    expect(gravacoes()).toHaveLength(1);
  });

  it("carteira_vazia_oferece_abrir_carteira_e_nao_oferece_ligar", async () => {
    ipc.resumoPrevia = { ...ipc.resumoPrevia, patrimonioTotalCentavosBrl: 0, porClasse: [] };
    await abrir();
    const dialogo = within(screen.getByRole("dialog"));

    expect(dialogo.getByText("Sem posições para resumir.")).toBeTruthy();
    expect(dialogo.queryByRole("button", { name: "Ligar e gravar" })).toBeNull();
    fireEvent.click(dialogo.getByRole("button", { name: "Abrir Carteira" }));

    expect(window.location.hash).toBe("#/carteira");
    expect(gravacoes()).toHaveLength(0);
  });

  it("erro_do_rust_fica_na_tela_e_o_dialogo_continua_aberto", async () => {
    await abrir();
    ipc.falharCom = { codigo: "PASTA_SINCRONIZADA_ALERTA", mensagem: "A pasta do app está na nuvem. Mova-a e tente de novo." };

    fireEvent.click(ligar());
    await assentar();

    expect(within(screen.getByRole("dialog")).getByRole("alert").textContent).toContain("está na nuvem");
    expect(toastMock.success).not.toHaveBeenCalled();
  });

  it("cancelar_nao_grava_e_o_foco_volta_ao_gatilho", async () => {
    await abrir();

    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Cancelar" }));
    await assentar();

    expect(gravacoes()).toHaveLength(0);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement?.id).toBe("gatilho");
  });

  it("camada_ja_ligada_atualiza_o_arquivo_em_vez_de_ligar", async () => {
    await abrir(true);

    expect(screen.queryByRole("button", { name: "Ligar e gravar" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Atualizar arquivo" }));
    await assentar();

    expect(toastMock.success).toHaveBeenCalledWith("Resumo atualizado.", { duration: 2000 });
  });

  it("com_valores_escondidos_a_tabela_e_o_json_nao_mostram_dinheiro", async () => {
    definirOculto(true);
    await abrir();
    const dialogo = screen.getByRole("dialog");

    expect(dialogo.textContent).not.toContain("10.000,00");
    expect(dialogo.querySelector("pre")).toBeNull();
    expect(dialogo.textContent).toContain("Mostre os valores no cabeçalho para ver o JSON.");
  });

  it("dialog_tem_limite_de_altura_e_rolagem_vertical_contida", async () => {
    await abrir();
    const dialogo = screen.getByRole("dialog");
    expect(dialogo).toHaveClass("max-h-[85vh]", "overflow-y-auto", "overflow-x-clip");
  });

  it("(B2-CFG-3) camada já ligada com carteira vazia mantém o botão Desligar resumo e permite desligar", async () => {
    reiniciarIpc((status) => {
      status.resumoIA = { ativo: true, caminhoArquivo: "D:\\Dados\\resumo-ia.json" };
      status.camadasLigadas += 1;
    });
    ipc.resumoPrevia = { ...ipc.resumoPrevia, patrimonioTotalCentavosBrl: 0, porClasse: [] };
    await abrir(true);

    const dialogo = within(screen.getByRole("dialog"));
    expect(dialogo.getByText("Sem posições para resumir.")).toBeInTheDocument();
    expect(dialogo.queryByRole("button", { name: "Atualizar arquivo" })).toBeNull();
    const btnDesligar = dialogo.getByRole("button", { name: "Desligar resumo" });
    expect(btnDesligar).toBeInTheDocument();

    fireEvent.click(btnDesligar);
    await assentar();

    fireEvent.change(screen.getByLabelText("PIN"), { target: { value: "1234" } });
    fireEvent.click(screen.getByRole("button", { name: "Desligar" }));
    await assentar();

    expect(ipc.status.resumoIA).toEqual({ ativo: false, caminhoArquivo: null });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("(B2-CFG-3) camada já ligada com falha na prévia mantém o botão Desligar resumo e permite desligar", async () => {
    reiniciarIpc((status) => {
      status.resumoIA = { ativo: true, caminhoArquivo: "D:\\Dados\\resumo-ia.json" };
      status.camadasLigadas += 1;
    });
    ipc.falharCom = { codigo: "ERRO_INTERNO", mensagem: "Não foi possível ler a carteira." };
    await abrir(true);

    const dialogo = within(screen.getByRole("dialog"));
    expect(dialogo.getByRole("alert").textContent).toContain("Não foi possível ler a carteira.");
    expect(dialogo.queryByRole("button", { name: "Atualizar arquivo" })).toBeNull();
    const btnDesligar = dialogo.getByRole("button", { name: "Desligar resumo" });
    expect(btnDesligar).toBeInTheDocument();

    ipc.falharCom = null;
    fireEvent.click(btnDesligar);
    await assentar();

    fireEvent.change(screen.getByLabelText("PIN"), { target: { value: "1234" } });
    fireEvent.click(screen.getByRole("button", { name: "Desligar" }));
    await assentar();

    expect(ipc.status.resumoIA).toEqual({ ativo: false, caminhoArquivo: null });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("(B2-CFG-8) desligar com PIN ativo e exportarPedePin false pede PIN antes do IPC, sem erro prévio, e marca aria-disabled", async () => {
    reiniciarIpc((status) => {
      status.resumoIA = { ativo: true, caminhoArquivo: "D:\\Dados\\resumo-ia.json" };
      status.camadasLigadas += 1;
    });
    ipc.temPin = true;
    ipc.exportarPedePin = false;
    await abrir(true);

    const btnDesligar = within(screen.getByRole("dialog")).getByRole("button", { name: "Desligar resumo" });
    fireEvent.click(btnDesligar);
    await assentar();

    expect(chamadasDe("protecao_camada_alternar")).toHaveLength(0);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(btnDesligar).toHaveAttribute("aria-disabled", "true");

    fireEvent.change(screen.getByLabelText("PIN"), { target: { value: "1234" } });
    fireEvent.click(screen.getByRole("button", { name: "Desligar" }));
    await assentar();

    expect(chamadasDe("protecao_camada_alternar")).toHaveLength(1);
    expect(chamadasDe("protecao_camada_alternar")[0]?.args).toEqual({
      requisicao: { camada: "resumoIA", ativar: false, pin: "1234" },
    });
    expect(toastMock.success).toHaveBeenCalledWith("Resumo para IA: desligado. Arquivo apagado.", {
      duration: 2000,
    });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("INT-CFG-P4: com exportarPedePin=true, gravar expõe aria-disabled coordenado nos 3 botões e Esc no PIN devolve foco", async () => {
    reiniciarIpc((status) => {
      status.resumoIA = { ativo: true, caminhoArquivo: "D:\\Dados\\resumo-ia.json" };
      status.camadasLigadas += 1;
    });
    ipc.temPin = true;
    ipc.exportarPedePin = true;
    await abrir(true);

    const btnGravar = screen.getByRole("button", { name: "Atualizar arquivo" });
    const btnDesligar = screen.getByRole("button", { name: "Desligar resumo" });
    const btnCancelar = screen.getByRole("button", { name: "Cancelar" });

    fireEvent.click(btnGravar);
    await waitFor(() => expect(screen.getByLabelText("PIN")).toBeInTheDocument());

    expect(btnGravar).toHaveAttribute("aria-disabled", "true");
    expect(btnDesligar).toHaveAttribute("aria-disabled", "true");
    expect(btnCancelar).toHaveAttribute("aria-disabled", "true");

    fireEvent.keyDown(screen.getByLabelText("PIN"), { key: "Escape" });
    await assentar();

    expect(screen.queryByLabelText("PIN")).toBeNull();
    expect(btnGravar).not.toHaveAttribute("aria-disabled");
    expect(btnDesligar).not.toHaveAttribute("aria-disabled");
    expect(btnCancelar).not.toHaveAttribute("aria-disabled");
    expect(document.activeElement).toBe(btnGravar);
  });

  it("INT-CFG-P7: Carregando… tem role=status polite e rodapé mantém role=status polite antes e durante gravação", async () => {
    previaControle.segurar = true;
    const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={cliente}>
        <Bancada />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Abrir" }));
    const carregando = await screen.findByText("Carregando…");
    expect(carregando).toHaveAttribute("role", "status");
    expect(carregando).toHaveAttribute("aria-live", "polite");

    await act(async () => previaControle.soltar?.());
    await waitFor(() => expect(screen.queryByText("Carregando…")).toBeNull());
    await assentar();

    const dialogo = within(screen.getByRole("dialog"));
    const status = dialogo.getByRole("status");
    expect(status).toHaveAttribute("aria-live", "polite");
    expect(status.textContent).toBe("");

    ipc.segurarProximo = true;
    fireEvent.click(ligar());
    await waitFor(() => expect(ipc.soltar).not.toBeNull());
    expect(status.textContent).toBe("Gravando…");

    await act(async () => ipc.soltar?.());
    await assentar();
  });

  it("INT-CFG-P6: mover foco antes do tick após fechar não rouba foco e desmontar não lança erro", async () => {
    const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { unmount } = render(
      <QueryClientProvider client={cliente}>
        <button type="button" id="outro-alvo">
          Outro
        </button>
        <Bancada />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Abrir" }));
    await waitFor(() => expect(screen.queryByText("Carregando…")).toBeNull());
    await assentar();

    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Cancelar" }));
    const outro = document.getElementById("outro-alvo") as HTMLButtonElement;
    outro.focus();
    await assentar();
    expect(document.activeElement).toBe(outro);

    fireEvent.click(screen.getByRole("button", { name: "Abrir" }));
    await assentar();
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Cancelar" }));
    unmount();
    await assentar();
  });

  it("(REV-REACT-1) alternar Atualizar arquivo -> cancelar PIN -> Desligar resumo -> cancelar PIN devolve foco ao botão Desligar resumo", async () => {
    reiniciarIpc((status) => {
      status.resumoIA = { ativo: true, caminhoArquivo: "D:\\Dados\\resumo-ia.json" };
      status.camadasLigadas += 1;
    });
    ipc.temPin = true;
    ipc.exportarPedePin = true;
    await abrir(true);

    const btnGravar = screen.getByRole("button", { name: "Atualizar arquivo" });
    const btnDesligar = screen.getByRole("button", { name: "Desligar resumo" });

    fireEvent.click(btnGravar);
    await waitFor(() => expect(screen.getByLabelText("PIN")).toBeInTheDocument());
    fireEvent.keyDown(screen.getByLabelText("PIN"), { key: "Escape" });
    await assentar();
    expect(document.activeElement).toBe(btnGravar);

    fireEvent.click(btnDesligar);
    await waitFor(() => expect(screen.getByLabelText("PIN")).toBeInTheDocument());
    fireEvent.keyDown(screen.getByLabelText("PIN"), { key: "Escape" });
    await assentar();
    expect(document.activeElement).toBe(btnDesligar);
  });

  it("VIS-CFG-S1: dialog usa sm:max-w-lg, rodapé com flex-wrap, Desligar com w-full sm:w-auto sm:mr-auto e summary com min-h-6", async () => {
    await abrir(true);
    const dialogo = screen.getByRole("dialog");
    expect(dialogo).toHaveClass("sm:max-w-lg");

    const btnDesligar = within(dialogo).getByRole("button", { name: "Desligar resumo" });
    expect(btnDesligar).toHaveClass("w-full", "sm:w-auto", "sm:mr-auto");
    expect(btnDesligar.parentElement).toHaveClass("flex-wrap");

    const summary = dialogo.querySelector("summary");
    expect(summary).toHaveClass("min-h-6");
    expect(summary?.className).not.toContain("min-h-[24px]");
  });
});
