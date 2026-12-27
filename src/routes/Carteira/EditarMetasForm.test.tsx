import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ClasseAlocacaoDetalhe } from "@/types/domain";
import { EditarMetasForm } from "./EditarMetasForm";

const classe = (nome: string, alvoBp: number): ClasseAlocacaoDetalhe => ({
  classe: nome,
  valorAtualCentavosBrl: 0,
  atualBp: 0,
  alvoBp,
  desvioBp: 0,
});

describe("EditarMetasForm — validação e comportamento", () => {
  it("valores iniciais vêm de alvoBp formatados ('37,5', '40')", () => {
    render(
      <EditarMetasForm
        classes={[classe("Brasil", 3_750), classe("Internacional", 4_000), classe("FIIs", 2_250)]}
        salvando={false}
        erro={null}
        onSalvar={() => {}}
        onCancelar={() => {}}
      />,
    );
    expect((screen.getByLabelText("Meta de Brasil (%)") as HTMLInputElement).value).toBe("37,5");
    expect((screen.getByLabelText("Meta de Internacional (%)") as HTMLInputElement).value).toBe("40");
    expect((screen.getByLabelText("Meta de FIIs (%)") as HTMLInputElement).value).toBe("22,5");
  });

  it("soma 99,9 desabilita Salvar e diz 'faltam 0,1%'", () => {
    render(
      <EditarMetasForm
        classes={[classe("Brasil", 5_000), classe("Internacional", 5_000)]}
        salvando={false}
        erro={null}
        onSalvar={() => {}}
        onCancelar={() => {}}
      />,
    );
    fireEvent.change(screen.getByLabelText("Meta de Brasil (%)"), { target: { value: "50" } });
    fireEvent.change(screen.getByLabelText("Meta de Internacional (%)"), { target: { value: "49,9" } });

    expect(screen.getByText(/faltam 0,1%/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Salvar metas" })).toBeDisabled();
  });

  it("soma 100,1 desabilita Salvar e diz 'sobram 0,1%'", () => {
    render(
      <EditarMetasForm
        classes={[classe("Brasil", 5_000), classe("Internacional", 5_000)]}
        salvando={false}
        erro={null}
        onSalvar={() => {}}
        onCancelar={() => {}}
      />,
    );
    fireEvent.change(screen.getByLabelText("Meta de Brasil (%)"), { target: { value: "50" } });
    fireEvent.change(screen.getByLabelText("Meta de Internacional (%)"), { target: { value: "50,1" } });

    expect(screen.getByText(/sobram 0,1%/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Salvar metas" })).toBeDisabled();
  });

  it("'abc' desabilita Salvar e mostra 'confira os campos'", () => {
    render(
      <EditarMetasForm
        classes={[classe("Brasil", 5_000), classe("Internacional", 5_000)]}
        salvando={false}
        erro={null}
        onSalvar={() => {}}
        onCancelar={() => {}}
      />,
    );
    fireEvent.change(screen.getByLabelText("Meta de Brasil (%)"), { target: { value: "abc" } });

    expect(screen.getByText(/confira os campos/)).toBeInTheDocument();
    expect(screen.getByLabelText("Meta de Brasil (%)")).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByRole("button", { name: "Salvar metas" })).toBeDisabled();
  });

  it("campo inválido associa aria-describedby a editar-metas-soma e campo válido não tem aria-describedby", () => {
    render(
      <EditarMetasForm
        classes={[classe("Brasil", 5_000), classe("Internacional", 5_000)]}
        salvando={false}
        erro={null}
        onSalvar={() => {}}
        onCancelar={() => {}}
      />,
    );
    fireEvent.change(screen.getByLabelText("Meta de Brasil (%)"), { target: { value: "abc" } });

    const campoBrasil = screen.getByLabelText("Meta de Brasil (%)");
    expect(campoBrasil.getAttribute("aria-describedby")).toContain("editar-metas-soma");

    const elementoSoma = document.getElementById("editar-metas-soma");
    expect(elementoSoma).toBeInTheDocument();
    expect(elementoSoma?.textContent).toContain("confira os campos");

    const campoInternacional = screen.getByLabelText("Meta de Internacional (%)");
    expect(campoInternacional).not.toHaveAttribute("aria-describedby");
  });

  it("'100,01' é inválido (> 100%)", () => {
    render(
      <EditarMetasForm
        classes={[classe("Brasil", 5_000), classe("Internacional", 5_000)]}
        salvando={false}
        erro={null}
        onSalvar={() => {}}
        onCancelar={() => {}}
      />,
    );
    fireEvent.change(screen.getByLabelText("Meta de Brasil (%)"), { target: { value: "100,01" } });

    expect(screen.getByLabelText("Meta de Brasil (%)")).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByText(/confira os campos/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Salvar metas" })).toBeDisabled();
  });

  it('"62.5" é lido como 62,5% (não 625%) e a soma fecha 100%', () => {
    const onSalvar = vi.fn();
    render(
      <EditarMetasForm
        classes={[classe("Brasil", 5_000), classe("Internacional", 5_000)]}
        salvando={false}
        erro={null}
        onSalvar={onSalvar}
        onCancelar={() => {}}
      />,
    );
    fireEvent.change(screen.getByLabelText("Meta de Brasil (%)"), { target: { value: "62.5" } });
    fireEvent.change(screen.getByLabelText("Meta de Internacional (%)"), { target: { value: "37,5" } });

    expect(screen.getByText("Soma 100%: pode salvar.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Salvar metas" }));
    expect(onSalvar).toHaveBeenCalledWith([
      { classe: "Brasil", alvoBp: 6_250 },
      { classe: "Internacional", alvoBp: 3_750 },
    ]);
  });

  it("Enter com tudo certo chama onSalvar com as 5 classes na ordem recebida e alvoBp inteiro", () => {
    const onSalvar = vi.fn();
    const cincoClasses = [
      classe("Ações Brasil", 3_000),
      classe("FIIs", 2_000),
      classe("Renda Fixa", 2_000),
      classe("Internacional", 2_000),
      classe("Cripto", 1_000),
    ];
    render(
      <EditarMetasForm
        classes={cincoClasses}
        salvando={false}
        erro={null}
        onSalvar={onSalvar}
        onCancelar={() => {}}
      />,
    );

    const form = screen.getByRole("button", { name: "Salvar metas" }).closest("form")!;
    fireEvent.submit(form);

    expect(onSalvar).toHaveBeenCalledWith([
      { classe: "Ações Brasil", alvoBp: 3_000 },
      { classe: "FIIs", alvoBp: 2_000 },
      { classe: "Renda Fixa", alvoBp: 2_000 },
      { classe: "Internacional", alvoBp: 2_000 },
      { classe: "Cripto", alvoBp: 1_000 },
    ]);
  });

  it("Enter com salvando não chama onSalvar", () => {
    const onSalvar = vi.fn();
    render(
      <EditarMetasForm
        classes={[classe("Brasil", 5_000), classe("Internacional", 5_000)]}
        salvando={true}
        erro={null}
        onSalvar={onSalvar}
        onCancelar={() => {}}
      />,
    );

    const form = screen.getByRole("button", { name: "Salvando…" }).closest("form")!;
    fireEvent.submit(form);

    expect(onSalvar).not.toHaveBeenCalled();
  });

  it("tecla Escape no formulário dispara onCancelar", () => {
    const onCancelar = vi.fn();
    render(
      <EditarMetasForm
        classes={[classe("Brasil", 5_000), classe("Internacional", 5_000)]}
        salvando={false}
        erro={null}
        onSalvar={() => {}}
        onCancelar={onCancelar}
      />,
    );

    const input = screen.getByLabelText("Meta de Brasil (%)");
    fireEvent.keyDown(input, { key: "Escape" });
    expect(onCancelar).toHaveBeenCalledTimes(1);
  });

  // B-CAR-7 (14/11/2026): `salvando` só muda no render seguinte, e dois Enter no mesmo instante gravavam duas vezes.
  it("dois envios no mesmo instante chamam onSalvar uma vez", () => {
    const onSalvar = vi.fn();
    render(
      <EditarMetasForm
        classes={[classe("Brasil", 6_000), classe("FIIs", 4_000)]}
        salvando={false}
        erro={null}
        onSalvar={onSalvar}
        onCancelar={() => {}}
      />,
    );
    const formulario = screen.getByLabelText("Meta de Brasil (%)").closest("form") as HTMLFormElement;

    fireEvent.submit(formulario);
    fireEvent.submit(formulario);

    expect(onSalvar).toHaveBeenCalledTimes(1);
  });

  it("INT-CAR-P3 · editar campo chama onLimparErro fora de salvando e não chama enquanto salvando", () => {
    const onLimparErro = vi.fn();
    const { rerender } = render(
      <EditarMetasForm
        classes={[classe("Brasil", 5_000), classe("Internacional", 5_000)]}
        salvando={false}
        erro="falha"
        onLimparErro={onLimparErro}
        onSalvar={() => {}}
        onCancelar={() => {}}
      />,
    );

    fireEvent.change(screen.getByLabelText("Meta de Brasil (%)"), { target: { value: "40" } });
    expect(onLimparErro).toHaveBeenCalledTimes(1);

    rerender(
      <EditarMetasForm
        classes={[classe("Brasil", 5_000), classe("Internacional", 5_000)]}
        salvando={true}
        erro="falha"
        onLimparErro={onLimparErro}
        onSalvar={() => {}}
        onCancelar={() => {}}
      />,
    );
    fireEvent.change(screen.getByLabelText("Meta de Brasil (%)"), { target: { value: "50" } });
    expect(onLimparErro).toHaveBeenCalledTimes(1);
  });

  it("INT-CAR-P7 · Escape com isComposing, keyCode 229 ou repeat não fecha o formulário", () => {
    const onCancelar = vi.fn();
    render(
      <EditarMetasForm
        classes={[classe("Brasil", 5_000), classe("Internacional", 5_000)]}
        salvando={false}
        erro={null}
        onSalvar={() => {}}
        onCancelar={onCancelar}
      />,
    );

    const input = screen.getByLabelText("Meta de Brasil (%)");
    fireEvent.keyDown(input, { key: "Escape", isComposing: true });
    fireEvent.keyDown(input, { key: "Escape", keyCode: 229 });
    fireEvent.keyDown(input, { key: "Escape", repeat: true });
    expect(onCancelar).not.toHaveBeenCalled();
  });
});
