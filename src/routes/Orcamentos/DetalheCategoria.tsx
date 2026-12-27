import { useLayoutEffect, useMemo, useRef } from "react";
import { Link } from "react-router-dom";
import { CircleAlert } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { useOrcamentoSave } from "@/hooks/useOrcamento";
import { useOrcamentoMedias3m } from "@/hooks/useOrcamentoMedias";
import { usePrivacidade } from "@/hooks/usePrivacidade";
import { normalizarSiglaMes } from "@/hooks/useRenda";
import { estaPaga, valorExibido } from "@/lib/contas";
import { ehCtrlZ } from "@/lib/desfazerProtecao";
import { formatCentavos, MESES_LABEL } from "@/lib/format";
import { mensagemErroOrcamento } from "@/lib/mensagemErroOrcamento";
import type { LinhaOrcamento } from "@/lib/orcamento";
import type { ContaSaida } from "@/types/domain";
import { CampoMeta } from "./CampoMeta";
import { quandoVence } from "./TopoOrcamento";

/** Pela data; sem vencimento por último; empate pelo nome. */
function ordenarPorVencimento(contas: ContaSaida[]): ContaSaida[] {
  return [...contas].sort((a, b) => {
    if (a.vencimento !== b.vencimento) {
      if (a.vencimento == null) return 1;
      if (b.vencimento == null) return -1;
      return a.vencimento.localeCompare(b.vencimento);
    }
    return a.entidadeNome.localeCompare(b.entidadeNome, "pt-BR");
  });
}

function SaldoDaMeta({ linha }: { linha: LinhaOrcamento }) {
  if (linha.orcadoCentavos == null) return null;
  const diferenca = linha.orcadoCentavos - linha.realizadoCentavos;
  return (
    <p data-testid="detalhe-saldo" className="flex items-center gap-2 text-sm text-fg">
      {linha.status === "limite" ? (
        <span className="text-fg-muted">No limite da meta</span>
      ) : diferenca < 0 ? (
        <>
          <CircleAlert className="size-4 text-negative" aria-hidden />
          Passou <span className="tabular-nums">{formatCentavos(-diferenca)}</span>
        </>
      ) : (
        <>
          Ainda cabe <span className="tabular-nums">{formatCentavos(diferenca)}</span>
        </>
      )}
    </p>
  );
}

/**
 * N3 da aba (plano-redesenho-orcamentos.md §3.1): abre embaixo da linha com as contas da
 * categoria, o gasto contra a meta e a meta editável. Valor de cada conta por `valorExibido`
 * em `hoje`, o mesmo da linha no Extrato. Conta sem valor ficou fora da conta do topo: o
 * detalhe leva ao Extrato para preenchê-la. `mes` é a chave de três letras (OUT).
 */
export function DetalheCategoria({
  linha,
  contas,
  hoje,
  ano,
  mes,
}: {
  linha: LinhaOrcamento;
  /** Só as contas desta categoria, no mês da lista. */
  contas: ContaSaida[];
  hoje: Date;
  ano?: string;
  mes: string;
}) {
  usePrivacidade();
  const orcamentoSave = useOrcamentoSave();
  const mediasQuery = useOrcamentoMedias3m(ano, mes, Boolean(ano && linha.orcadoCentavos == null));
  const mediaRaw = linha.orcadoCentavos == null ? mediasQuery.data?.[linha.categoria] : undefined;
  const mediaCentavos = typeof mediaRaw === "number" && mediaRaw > 0 ? mediaRaw : 0;
  const caixaRef = useRef<HTMLDivElement>(null);
  // Campo que tinha o foco ao gravar: a meta nova remonta o campo (`key`) e o foco cairia no body.
  const focoPendente = useRef<Element | null>(null);
  const siglaMes = normalizarSiglaMes(mes);
  const nomeMes = siglaMes ? MESES_LABEL[siglaMes].toLowerCase() : mes;
  const ordenadas = useMemo(() => ordenarPorVencimento(contas), [contas]);
  const algumaSemValor = ordenadas.some((c) => valorExibido(c, hoje) == null);

  useLayoutEffect(() => {
    const campo = focoPendente.current;
    if (!campo || campo.isConnected) return; // ainda não remontou (ou a gravação falhou)
    focoPendente.current = null;
    const ativo = document.activeElement;
    if (ativo && ativo !== document.body) return; // já foi para outro lugar: não rouba
    caixaRef.current?.querySelector("input")?.focus();
  });

  function salvarMeta(valorCentavos: number | null, aoSucesso?: () => void) {
    const ativo = document.activeElement;
    if (ativo && caixaRef.current?.contains(ativo)) focoPendente.current = ativo;
    orcamentoSave.mutate(
      { categoria: linha.categoria, valorCentavos },
      {
        onSuccess: (r) => {
          if (r.ok) aoSucesso?.();
        },
      },
    );
  }

  const falha = orcamentoSave.variables?.desfazendo
    ? null
    : orcamentoSave.isError
      ? mensagemErroOrcamento(orcamentoSave.error, "Não foi possível salvar a meta.")
      : orcamentoSave.data && !orcamentoSave.data.ok
        ? mensagemErroOrcamento(orcamentoSave.data.erro ?? "", "Não foi possível salvar a meta.")
        : null;

  return (
    <div
      ref={caixaRef}
      onKeyDownCapture={(e) => {
        if (!ehCtrlZ(e) || e.repeat || orcamentoSave.isPending) return;
        const ativo = document.activeElement;
        if (ativo && caixaRef.current?.contains(ativo)) focoPendente.current = ativo;
      }}
      className="flex flex-col gap-4 rounded-card bg-surface p-4"
    >
      {ordenadas.length === 0 ? (
        <p className="text-sm text-fg-muted">
          Nenhuma conta de {linha.categoria} em {nomeMes}.
        </p>
      ) : (
        <ul aria-label={`Contas de ${linha.categoria}`} className="flex flex-col gap-2">
          {ordenadas.map((c) => {
            const valor = valorExibido(c, hoje);
            return (
              <li key={c.id} className="flex flex-wrap items-baseline gap-x-4 gap-y-1 text-sm">
                <span className="min-w-28 tabular-nums text-fg-muted">
                  {c.vencimento ? quandoVence(c.vencimento, mes) : "sem vencimento"}
                </span>
                <span className="flex-1 text-fg">{c.entidadeNome}</span>
                <span className={valor == null ? "text-warning" : "tabular-nums text-fg"}>
                  {valor == null ? "sem valor" : formatCentavos(valor)}
                </span>
                <span className="min-w-16 text-right text-fg-muted">{estaPaga(c) ? "paga" : "pendente"}</span>
              </li>
            );
          })}
        </ul>
      )}

      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex flex-col gap-1">
          <p className="text-sm text-fg-muted">
            Gasto <span className="tabular-nums text-fg">{formatCentavos(linha.realizadoCentavos)}</span>
          </p>
          <SaldoDaMeta linha={linha} />
        </div>
        <div className="flex flex-col items-end gap-2">
          <CampoMeta
            key={linha.orcadoCentavos ?? "sem"}
            categoria={linha.categoria}
            valorAtual={linha.orcadoCentavos}
            salvando={orcamentoSave.isPending}
            falha={falha}
            onLimparFalha={() => {
              if (!orcamentoSave.isPending) orcamentoSave.reset();
            }}
            onSalvar={salvarMeta}
          />
          {mediaCentavos > 0 && (
            <button
              type="button"
              aria-disabled={orcamentoSave.isPending || undefined}
              className="h-8 rounded-pill border border-border px-3 text-xs text-fg-muted outline-none hover:bg-surface-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-focus"
              onClick={() => {
                if (!orcamentoSave.isPending) salvarMeta(mediaCentavos);
              }}
            >
              Usar média 3 meses: {formatCentavos(mediaCentavos)}
            </button>
          )}
        </div>
      </div>

      {algumaSemValor && (
        <Link to="/extrato" className={buttonVariants({ size: "sm", variant: "outline", className: "w-fit" })}>
          Preencher no Extrato
        </Link>
      )}
    </div>
  );
}
