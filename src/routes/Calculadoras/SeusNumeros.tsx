import { ChevronRight } from "lucide-react";
import { type ComponentProps, type ReactNode, useEffect, useId, useState } from "react";
import { cn } from "@/lib/utils";
import { ALAVANCAS, type CalculadoraComAlavanca } from "./alavancas";
import { CampoComAlavanca } from "./CampoComAlavanca";
import type { CampoNumerico } from "./CampoNumerico";
import { ORDEM_PRESETS, aplicarPreset, presetAtivo } from "./presets";
import { type EstadoCampo, propsDoCampo } from "./useCampo";

/** Um campo da tela: o estado de `useCampo`, a chave dele no contrato e o que o controle mostra. */
export interface CampoDaTela
  extends Pick<ComponentProps<typeof CampoNumerico>, "id" | "rotulo" | "unidade" | "dica" | "porAno"> {
  campo: EstadoCampo;
  chave: string;
  /** Número secundário: fica recolhido em «Mais premissas» para manter o cartão limpo. */
  premissa?: boolean;
}

/**
 * «Seus números» (Opção 3): cartão OLED minimalista com sliders ao vivo +
 * edição numérica inline na ordem natural e estável (sem coluna «ajuda» e sem
 * pulos de reordenação). Premissas secundárias ficam recolhidas no rodapé.
 */
export function SeusNumeros({
  calculadora,
  campos,
  maisPremissas,
  resumoPremissas,
}: {
  calculadora: CalculadoraComAlavanca;
  campos: readonly CampoDaTela[];
  /** O que entra em «Mais premissas» além dos campos marcados (ex.: o modo do Amortizar). */
  maisPremissas?: ReactNode;
  /** Resumo discreto ao lado de «Mais premissas» quando recolhida (ex.: "Inflação 4,5%"). */
  resumoPremissas?: string;
}) {
  const idTitulo = useId();
  const idPremissas = useId();
  const [premissasAbertas, setPremissasAbertas] = useState(false);

  const definicoes = new Map(ALAVANCAS[calculadora].campos.map((c) => [c.campo as string, c]));
  const saldoAmortizar = campos.find((c) => c.chave === "saldoDevedorCentavos")?.campo.valor;

  const principais = campos.filter((c) => !c.premissa);
  const premissas = campos.filter((c) => c.premissa);
  const rotulosPremissas = premissas.map((p) => p.rotulo.toLowerCase()).join("|");
  const temPremissas = premissas.length > 0 || maisPremissas != null;
  // Premissa inválida ou vazia (digitada ou restaurada do histórico) nunca fica escondida: a conta para por ela.
  const temPremissaPendente = premissas.some((c) => c.campo.invalido || c.campo.valor === null);
  useEffect(() => {
    if (temPremissaPendente) setPremissasAbertas(true);
  }, [temPremissaPendente]);
  const mostrarPremissas = premissasAbertas || temPremissaPendente;
  const ativo = presetAtivo(calculadora, campos);

  const linha = ({ campo, chave, premissa: _premissa, ...visual }: CampoDaTela) => {
    const def = definicoes.get(chave);
    const minimo = def?.minimo ?? 0;
    const teto = def?.maximo;
    const maximo =
      chave === "valorExtraCentavos" && saldoAmortizar != null
        ? teto != null
          ? Math.min(teto, saldoAmortizar)
          : saldoAmortizar
        : teto;
    return (
      <CampoComAlavanca
        key={chave}
        {...visual}
        {...propsDoCampo(campo)}
        tipo={campo.tipo}
        valor={campo.valor}
        passo={def?.passo ?? 1}
        minimo={minimo}
        maximo={maximo}
        pisoSlider={def?.pisoSlider}
        tetoSlider={def?.tetoSlider ?? maximo ?? 100}
      />
    );
  };

  return (
    <section
      aria-labelledby={idTitulo}
      className="flex flex-col gap-3.5 rounded-xl border border-border-hover/60 bg-bg-elevated p-4"
    >
      <div className="flex items-baseline justify-between gap-2">
        <h3 id={idTitulo} className="text-selo font-semibold uppercase tracking-wider text-fg-muted">
          Seus números
        </h3>
        <span className="text-xs text-fg-subtle">Arraste ou digite</span>
      </div>
      <div role="group" aria-label="Perfis de simulação" className="grid grid-cols-3 gap-1 rounded-lg border border-border bg-surface p-1">
        {ORDEM_PRESETS.map((p) => {
          const selecionado = ativo === p.id;
          return (
            <button
              key={p.id}
              type="button"
              aria-pressed={selecionado}
              onClick={() => aplicarPreset(calculadora, p.id, campos)}
              className={cn(
                "min-h-7 rounded-md px-2 py-1 text-xs outline-none transition-colors duration-150 motion-reduce:transition-none focus-visible:ring-2 focus-visible:ring-cta/60",
                selecionado
                  ? "border border-cta/55 bg-surface-hover font-medium text-fg"
                  : "border border-transparent text-fg-muted hover:text-fg",
              )}
            >
              {p.rotulo}
            </button>
          );
        })}
      </div>
      <div className="flex flex-col gap-4">{principais.map(linha)}</div>
      {temPremissas && (
        <div className="border-t border-border pt-3">
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              aria-expanded={mostrarPremissas}
              aria-controls={idPremissas}
              data-premissas={rotulosPremissas}
              onClick={() => setPremissasAbertas((aberta) => (temPremissaPendente ? true : !aberta))}
              className="flex min-h-7 w-fit items-center gap-1.5 rounded text-xs font-medium text-fg-muted outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-cta/60"
            >
              <ChevronRight
                aria-hidden="true"
                className={cn(
                  "size-3.5 transition-transform duration-150 motion-reduce:transition-none",
                  mostrarPremissas && "rotate-90",
                )}
              />
              Mais premissas
            </button>
            {!mostrarPremissas && resumoPremissas && (
              <span className="truncate font-mono text-xs tabular-nums text-fg-subtle">{resumoPremissas}</span>
            )}
          </div>
          {mostrarPremissas && (
            <div id={idPremissas} className="mt-3 flex flex-col gap-4">
              {premissas.map(linha)}
              {maisPremissas && <div>{maisPremissas}</div>}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
