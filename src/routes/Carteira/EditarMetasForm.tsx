import { type FormEvent, useEffect, useRef, useState } from "react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { BP_TOTAL, formatPercentualBp, formatPercentualInput, parsePercentualInput } from "@/lib/format";
import { mensagemErroCarteira } from "@/lib/mensagemErroCarteira";
import type { ClasseAlocacaoDetalhe, MetaAlocacao } from "@/types/domain";

/** Meta válida: número entre 0% e 100%. `null` = campo vazio ou inválido. */
function lerMeta(texto: string): number | null {
  const bp = parsePercentualInput(texto);
  return bp === null || Number.isNaN(bp) || bp > BP_TOTAL ? null : bp;
}

/**
 * Uma meta em % por classe, com a soma ao vivo: só salva quando todas são
 * válidas e somam exatamente 100%. O Rust confere de novo na gravação.
 */
export function EditarMetasForm({
  classes,
  salvando,
  erro,
  onLimparErro,
  onSalvar,
  onCancelar,
}: {
  classes: readonly ClasseAlocacaoDetalhe[];
  salvando: boolean;
  erro: string | null;
  onLimparErro?: () => void;
  onSalvar: (metas: MetaAlocacao[]) => void;
  onCancelar: () => void;
}) {
  const [textos, setTextos] = useState<Record<string, string>>(() =>
    Object.fromEntries(classes.map((c) => [c.classe, formatPercentualInput(c.alvoBp)])),
  );

  const metas = classes.map((c) => ({ classe: c.classe, alvoBp: lerMeta(textos[c.classe] ?? "") }));
  const todasValidas = metas.every((m) => m.alvoBp !== null);
  const somaBp = metas.reduce((soma, m) => soma + (m.alvoBp ?? 0), 0);
  const podeSalvar = todasValidas && somaBp === BP_TOTAL;
  const diferencaBp = BP_TOTAL - somaBp;

  // `salvando` só muda no render seguinte: a guarda síncrona segura dois Enter no mesmo instante
  // e é liberada a cada render, quando `salvando` já responde.
  const enviandoRef = useRef(false);
  useEffect(() => {
    enviandoRef.current = false;
  });

  const primeiroInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const timer = setTimeout(() => {
      const input = primeiroInputRef.current;
      if (input) {
        input.focus();
        input.scrollIntoView?.({ block: "nearest" });
      }
    }, 0);
    return () => clearTimeout(timer);
  }, []);

  function enviar(evento: FormEvent) {
    evento.preventDefault();
    if (salvando || enviandoRef.current) return;
    if (!podeSalvar) return;
    enviandoRef.current = true;
    onSalvar(metas.map((m) => ({ classe: m.classe, alvoBp: m.alvoBp ?? 0 })));
  }

  function handleKeyDown(evento: React.KeyboardEvent) {
    if (evento.nativeEvent.isComposing || evento.keyCode === 229 || evento.repeat) return;
    if (evento.key === "Escape") {
      evento.preventDefault();
      if (!salvando) onCancelar();
    }
  }

  return (
    <form className="mt-3 space-y-2" onSubmit={enviar} onKeyDown={handleKeyDown}>
      {classes.map((c, index) => {
        const id = `meta-${c.classe.replace(/\s+/g, "-")}`;
        const invalida = lerMeta(textos[c.classe] ?? "") === null;
        return (
          <div key={c.classe} className="flex items-center justify-between gap-2">
            <label htmlFor={id} className="text-xs text-fg-muted">
              {c.classe}
            </label>
            <div className="flex items-center gap-1">
              <Input
                ref={index === 0 ? primeiroInputRef : undefined}
                id={id}
                aria-label={`Meta de ${c.classe} (%)`}
                inputMode="decimal"
                className="h-7 w-16 text-right font-mono text-xs tabular-nums"
                value={textos[c.classe] ?? ""}
                aria-invalid={invalida}
                aria-describedby={[invalida ? "editar-metas-soma" : null, erro ? "editar-metas-erro" : null].filter(Boolean).join(" ") || undefined}
                readOnly={salvando}
                aria-busy={salvando ? "true" : undefined}
                onChange={(e) => {
                  if (salvando) return;
                  onLimparErro?.();
                  setTextos((atual) => ({ ...atual, [c.classe]: e.target.value }));
                }}
              />
              <span className="text-xs text-fg-muted">%</span>
            </div>
          </div>
        );
      })}

      <p
        id="editar-metas-soma"
        aria-live="polite"
        className={cn("font-mono text-xs tabular-nums", podeSalvar ? "text-positive" : "text-warning")}
      >
        {podeSalvar ? (
          "Soma 100%: pode salvar."
        ) : (
          <>
            Soma: {formatPercentualBp(somaBp, 1)}
            {todasValidas && diferencaBp > 0 && ` · faltam ${formatPercentualBp(diferencaBp, 1)}`}
            {todasValidas && diferencaBp < 0 && ` · sobram ${formatPercentualBp(-diferencaBp, 1)}`}
            {!todasValidas && " · confira os campos"}
          </>
        )}
      </p>
      {erro && (
        <p id="editar-metas-erro" role="alert" className="text-xs text-negative">
          {mensagemErroCarteira(erro)}
        </p>
      )}

      <div className="flex justify-end gap-2 pt-1">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => {
            if (!salvando) onCancelar();
          }}
          aria-disabled={salvando}
        >
          Cancelar
        </Button>
        <Button
          type="submit"
          size="sm"
          disabled={!podeSalvar && !salvando}
          aria-disabled={salvando}
        >
          {salvando ? "Salvando…" : "Salvar metas"}
        </Button>
      </div>
    </form>
  );
}
