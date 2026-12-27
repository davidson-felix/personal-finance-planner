import { useEffect, useRef, useState } from "react";
import { CurrencyCell } from "@/components/currency-cell/CurrencyCell";
import { Input } from "@/components/ui/input";
import { useOrcamentoSave } from "@/hooks/useOrcamento";
import { useOrcamentoMedias3m } from "@/hooks/useOrcamentoMedias";
import { usePrivacidade } from "@/hooks/usePrivacidade";
import { avisarErro } from "@/lib/feedback";
import { formatCentavos, formatCentavosInput, MESES_LABEL, ORDEM_MESES, parseCentavosInput } from "@/lib/format";
import { mensagemErroOrcamento } from "@/lib/mensagemErroOrcamento";
import { slugCategoria, type ItemVencimento } from "@/lib/orcamento";
import { cn } from "@/lib/utils";
import { COLUNAS, ESTADO } from "./layoutTabela";

/**
 * Edição rápida da meta na própria linha da categoria (sem abrir o detalhe).
 * Renderiza em `<div>` para nunca aninhar `<input>` ou `<button>` dentro do `<button>` da linha.
 */
export function MetaRapidaInline({
  item,
  mesNumero,
  semValor,
  ano,
  mes,
  onFechar,
  onAvancarSemMeta,
}: {
  item: ItemVencimento;
  mesNumero: number;
  semValor: boolean;
  ano?: string;
  mes: string;
  onFechar: (categoria: string, devolverFoco: boolean) => void;
  onAvancarSemMeta: (categoria: string) => void;
}) {
  usePrivacidade();
  const { linha, vencimento } = item;
  const categoria = linha.categoria;
  const valorAtual = linha.orcadoCentavos;
  const [texto, setTexto] = useState(() => formatCentavosInput(valorAtual));
  const [erro, setErro] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const tratadoRef = useRef(false);
  const orcamentoSave = useOrcamentoSave();

  const mediasQuery = useOrcamentoMedias3m(ano, mes, valorAtual == null && Boolean(ano));
  const mediaRaw = valorAtual == null ? mediasQuery.data?.[categoria] : undefined;
  const mediaCentavos = typeof mediaRaw === "number" && mediaRaw > 0 ? mediaRaw : 0;

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const slug = slugCategoria(categoria);
  const erroId = `meta-rapida-erro-${slug}`;
  const estado = ESTADO[linha.status];
  const Icone = estado.icone;
  const [, mm, dd] = vencimento ? vencimento.split("-").map(Number) : [];
  const outroMes = mm != null && mm !== mesNumero ? MESES_LABEL[ORDEM_MESES[mm - 1]]?.slice(0, 3).toLowerCase() : null;

  function parsear(): number | null {
    const lido = parseCentavosInput(texto);
    return lido === 0 ? null : lido;
  }

  function salvarSeMudou(centavos: number | null) {
    if (centavos === valorAtual) return;
    // mutateAsync().then garante aviso mesmo após desmontar ao fechar a edição rápida.
    void orcamentoSave.mutateAsync({ categoria, valorCentavos: centavos }).then(
      (r) => {
        if (!r.ok) {
          avisarErro(mensagemErroOrcamento(r.erro ?? "", `Não foi possível salvar a meta de ${categoria}.`));
        }
      },
      (e: unknown) => {
        avisarErro(mensagemErroOrcamento(e, `Não foi possível salvar a meta de ${categoria}.`));
      },
    );
  }

  const falhaMutacao =
    orcamentoSave.variables?.categoria !== categoria || orcamentoSave.variables?.desfazendo
      ? null
      : orcamentoSave.isError
        ? mensagemErroOrcamento(orcamentoSave.error, `Não foi possível salvar a meta de ${categoria}.`)
        : orcamentoSave.data && !orcamentoSave.data.ok
          ? mensagemErroOrcamento(orcamentoSave.data.erro ?? "", `Não foi possível salvar a meta de ${categoria}.`)
          : null;
  const erroAtivo = erro || falhaMutacao != null;

  const saldo = valorAtual != null ? valorAtual - linha.realizadoCentavos : null;

  return (
    <div
      style={COLUNAS}
      className={cn(
        "flex min-h-14 flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-card border-l-2 bg-surface px-2 py-2 @lg:grid @lg:items-center @lg:gap-4",
        semValor ? "border-warning" : "border-transparent",
      )}
    >
      <span className="flex shrink-0 flex-col items-center leading-none">
        {dd != null ? (
          <span className="text-2xl font-semibold tabular-nums text-fg">{dd}</span>
        ) : (
          <span aria-hidden="true" className="text-2xl text-fg-muted">
            –
          </span>
        )}
        {outroMes && <span className="text-xs text-fg-muted">{outroMes}</span>}
      </span>

      <span className="flex min-w-0 flex-1 basis-40 flex-col gap-1">
        <span className="truncate font-medium text-fg">{categoria}</span>
        <span className="flex flex-wrap items-center gap-1 text-sm text-fg-muted">
          <Icone className={cn("size-4", estado.cor)} aria-hidden />
          {estado.rotulo}
          {semValor && (
            <span className="text-warning">
              <span aria-hidden="true"> · </span>sem valor
            </span>
          )}
        </span>
      </span>

      {semValor && linha.realizadoCentavos === 0 ? (
        <span aria-hidden="true" className="justify-self-end text-fg-muted">
          —
        </span>
      ) : (
        <CurrencyCell centavos={linha.realizadoCentavos} className="justify-self-end text-fg" />
      )}

      <div className="flex flex-col items-end gap-1 justify-self-end">
        <Input
          ref={inputRef}
          autoFocus
          inputMode="decimal"
          placeholder="0,00"
          aria-label={`Meta rápida de ${categoria}`}
          aria-invalid={erroAtivo || undefined}
          aria-describedby={erroAtivo ? erroId : undefined}
          className="h-9 w-28 text-right tabular-nums"
          value={texto}
          onChange={(e) => {
            tratadoRef.current = false;
            setErro(false);
            setTexto(e.target.value);
          }}
          onBlur={() => {
            if (tratadoRef.current) {
              tratadoRef.current = false;
              return;
            }
            const centavos = parsear();
            if (!Number.isNaN(centavos)) {
              salvarSeMudou(centavos);
            }
            onFechar(categoria, false);
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.key === "Enter" && !e.repeat) {
              e.preventDefault();
              const centavos = parsear();
              if (Number.isNaN(centavos)) {
                setErro(true);
                return;
              }
              tratadoRef.current = true;
              salvarSeMudou(centavos);
              onFechar(categoria, true);
              return;
            }
            if (e.key === "Tab" && !e.shiftKey) {
              e.preventDefault();
              const centavos = parsear();
              if (Number.isNaN(centavos)) {
                setErro(true);
                return;
              }
              tratadoRef.current = true;
              salvarSeMudou(centavos);
              onAvancarSemMeta(categoria);
              return;
            }
            if (e.key === "Escape") {
              e.preventDefault();
              tratadoRef.current = true;
              onFechar(categoria, true);
            }
          }}
        />
        {(erro || falhaMutacao) && (
          <p id={erroId} role="alert" className="text-xs text-negative">
            {erro ? "Valor inválido. Use números, ex.: 450,00" : falhaMutacao}
          </p>
        )}
        {mediaCentavos > 0 && (
          <button
            type="button"
            className="rounded-pill border border-border px-2.5 py-0.5 text-xs text-fg-muted outline-none hover:bg-surface-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-focus"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              if (tratadoRef.current) return;
              tratadoRef.current = true;
              salvarSeMudou(mediaCentavos);
              onFechar(categoria, true);
            }}
          >
            Média 3m: {formatCentavos(mediaCentavos)}
          </button>
        )}
      </div>

      {saldo == null ? (
        <span aria-hidden="true" className="justify-self-end rounded-pill border border-border px-3 py-1 text-sm text-fg-muted">
          sem meta
        </span>
      ) : (
        <span
          className={cn(
            "justify-self-end rounded-pill border px-3 py-1 text-sm",
            saldo < 0 ? "border-negative text-fg" : saldo === 0 ? "border-border text-fg-muted" : "border-positive text-fg",
          )}
        >
          <CurrencyCell centavos={saldo} />
        </span>
      )}
    </div>
  );
}
