import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { SeletorPeriodoCapsula } from "./SeletorPeriodoCapsula";

describe("SeletorPeriodoCapsula", () => {
  it("abre a grade ao clicar no rótulo da cápsula", async () => {
    const user = userEvent.setup();
    render(
      <SeletorPeriodoCapsula
        modo="mes"
        valor={{ ano: "2026", mes: "out" }}
        onEscolher={() => {}}
      />,
    );

    const rotulo = screen.getByRole("button", { name: /out 2026/i });
    expect(screen.queryByRole("dialog")).toBeNull();

    await user.click(rotulo);
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByText("jan")).toBeInTheDocument();
    expect(screen.getByText("dez")).toBeInTheDocument();
  });

  it("navega na grade com setas e escolhe com Enter", async () => {
    const user = userEvent.setup();
    const onEscolher = vi.fn();
    render(
      <SeletorPeriodoCapsula
        modo="mes"
        valor={{ ano: "2026", mes: "out" }}
        onEscolher={onEscolher}
      />,
    );

    const rotulo = screen.getByRole("button", { name: /out 2026/i });
    await user.click(rotulo);

    const botaoOut = screen.getByRole("button", { name: "out" });
    expect(botaoOut).toHaveFocus();

    // Seta para a esquerda vai para set (mês 9)
    await user.keyboard("{ArrowLeft}");
    const botaoSet = screen.getByRole("button", { name: "set" });
    expect(botaoSet).toHaveFocus();

    // Enter escolhe o mês
    await user.keyboard("{Enter}");
    expect(onEscolher).toHaveBeenCalledWith({ ano: "2026", mes: "set" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("troca o ano com PgUp e PgDn", async () => {
    const user = userEvent.setup();
    render(
      <SeletorPeriodoCapsula
        modo="mes"
        valor={{ ano: "2026", mes: "out" }}
        onEscolher={() => {}}
      />,
    );

    await user.click(screen.getByRole("button", { name: /out 2026/i }));
    expect(screen.getByText("2026")).toBeInTheDocument();

    await user.keyboard("{PageUp}");
    expect(screen.getByText("2025")).toBeInTheDocument();

    await user.keyboard("{PageDown}");
    expect(screen.getByText("2026")).toBeInTheDocument();
  });

  it("Esc fecha a grade e devolve o foco ao rótulo", async () => {
    const user = userEvent.setup();
    render(
      <SeletorPeriodoCapsula
        modo="mes"
        valor={{ ano: "2026", mes: "out" }}
        onEscolher={() => {}}
      />,
    );

    const rotulo = screen.getByRole("button", { name: /out 2026/i });
    await user.click(rotulo);
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(rotulo).toHaveFocus();
  });

  it("mês apagado (sem dados) tem aria-disabled e não é escolhido", async () => {
    const user = userEvent.setup();
    const onEscolher = vi.fn();
    render(
      <SeletorPeriodoCapsula
        modo="mes"
        valor={{ ano: "2026", mes: "out" }}
        mesesDisponiveis={["out", "nov"]}
        onEscolher={onEscolher}
      />,
    );

    await user.click(screen.getByRole("button", { name: /out 2026/i }));

    const botaoJan = screen.getByRole("button", { name: "jan" });
    expect(botaoJan).toHaveAttribute("aria-disabled", "true");

    await user.click(botaoJan);
    expect(onEscolher).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("botão Ir para hoje escolhe o mês atual", async () => {
    const user = userEvent.setup();
    const onEscolher = vi.fn();
    const dataFixa = new Date(2026, 9, 25); // out 2026
    render(
      <SeletorPeriodoCapsula
        modo="mes"
        valor={{ ano: "2025", mes: "jan" }}
        hoje={dataFixa}
        onEscolher={onEscolher}
      />,
    );

    await user.click(screen.getByRole("button", { name: /jan 2025/i }));
    const botaoHoje = screen.getByRole("button", { name: "Ir para hoje" });
    await user.click(botaoHoje);

    expect(onEscolher).toHaveBeenCalledWith({ ano: "2026", mes: "out" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("modo ano exibe apenas o ano na cápsula e permite escolha", async () => {
    const user = userEvent.setup();
    const onEscolher = vi.fn();
    render(
      <SeletorPeriodoCapsula
        modo="ano"
        valor={{ ano: "2026" }}
        anosDisponiveis={["2024", "2025", "2026", "2027"]}
        onEscolher={onEscolher}
      />,
    );

    const rotulo = screen.getByRole("button", { name: "2026" });
    expect(rotulo).toBeInTheDocument();

    await user.click(rotulo);
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    const botao2025 = screen.getByRole("button", { name: "2025" });
    await user.click(botao2025);
    expect(onEscolher).toHaveBeenCalledWith({ ano: "2025" });
  });

  it("mês sem dado em outro ano fica apagado e não escolhe", async () => {
    const user = userEvent.setup();
    const onEscolher = vi.fn();
    render(
      <SeletorPeriodoCapsula
        modo="mes"
        valor={{ ano: "2026", mes: "out" }}
        mesesDisponiveis={["2026-out", "2025-dez"]}
        onEscolher={onEscolher}
      />,
    );

    await user.click(screen.getByRole("button", { name: /out 2026/i }));
    await user.keyboard("{PageUp}");
    expect(screen.getByText("2025")).toBeInTheDocument();

    const botaoJan = screen.getByRole("button", { name: "jan" });
    expect(botaoJan).toHaveAttribute("aria-disabled", "true");

    await user.click(botaoJan);
    expect(onEscolher).not.toHaveBeenCalled();

    const botaoDez = screen.getByRole("button", { name: "dez" });
    expect(botaoDez).not.toHaveAttribute("aria-disabled", "true");
    await user.click(botaoDez);
    expect(onEscolher).toHaveBeenCalledWith({ ano: "2025", mes: "dez" });
  });
});
