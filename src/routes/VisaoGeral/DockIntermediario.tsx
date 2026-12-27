import { memo, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Link } from "react-router-dom";
import { CurrencyCell } from "@/components/currency-cell/CurrencyCell";
import { useCaixaPendentes } from "@/hooks/useCaixaEntrada";
import { usePrivacidade } from "@/hooks/usePrivacidade";
import { categoriasContraMeta } from "@/lib/analiseGastos";
import { dataEfetiva, valorExibido } from "@/lib/contas";
import { diaSemanaAbreviado, formatVencimento } from "@/lib/format";
import { comparativoOrcamento } from "@/lib/orcamento";
import { cn } from "@/lib/utils";
import type { ContaSaida } from "@/types/domain";
import { AnaliseGastos, type AnaliseGastosProps } from "./AnaliseGastos";

type Gaveta = "sobra" | "proximas" | "analise";

export interface DockIntermediarioProps {
  sobraCentavos: number | null;
  mostrarProximas: boolean;
  depois: ContaSaida[];
  pagas: number;
  total: number;
  hoje: Date;
  aoPriorizar: (id: string) => void;
  mostrarAnalise: boolean;
  analises: AnaliseGastosProps;
}

function formatarPrazoLinha(conta: ContaSaida, hoje: Date): string {
  const data = dataEfetiva(conta, hoje);
  if (!data) return "Sem vencimento";
  const sem = diaSemanaAbreviado(data);
  const diaMes = formatVencimento(data) ?? "";
  return sem ? `${sem} ${diaMes}`.trim() : diaMes;
}

function SegMeter({ pagas, total }: { pagas: number; total: number }) {
  return (
    <span className="seg-meter inline-flex flex-wrap items-center gap-1" aria-hidden="true">
      {Array.from({ length: total }, (_, i) => (
        <span
          key={i}
          className={cn(
            "seg-dot h-1 w-4 rounded-xs",
            i < pagas ? "done bg-positive" : "bg-hairline-strong",
          )}
        />
      ))}
    </span>
  );
}

/**
 * Dock 5 da Visão Geral OLED: três botões exclusivos entre si (Sobra, Próximas, Análise)
 * que abrem uma única gaveta de largura contida logo abaixo.
 */
export const DockIntermediario = memo(function DockIntermediario({
  sobraCentavos,
  mostrarProximas,
  depois,
  pagas,
  total,
  hoje,
  aoPriorizar,
  mostrarAnalise,
  analises,
}: DockIntermediarioProps) {
  usePrivacidade();
  const { data: pendentesCaixaData } = useCaixaPendentes();
  const pendentesCaixa = pendentesCaixaData?.length ?? 0;

  const [gaveta, setGaveta] = useState<Gaveta | null>(null);
  const botoesRef = useRef<Partial<Record<Gaveta, HTMLButtonElement | null>>>({});

  const temSobra = sobraCentavos != null;
  const falta = temSobra && sobraCentavos < 0;

  const hojeAnalise = analises.hoje ?? hoje;
  const categoriasAnalise = useMemo(
    () => categoriasContraMeta(comparativoOrcamento(analises.contas, analises.metas, hojeAnalise)),
    [analises.contas, analises.metas, hojeAnalise],
  );
  const alertasAnalise = useMemo(
    () => categoriasAnalise.filter((c) => c.acima).length,
    [categoriasAnalise],
  );

  function alternar(alvo: Gaveta) {
    setGaveta((atual) => (atual === alvo ? null : alvo));
  }

  function fecharComFoco(alvo: Gaveta) {
    setGaveta(null);
    botoesRef.current[alvo]?.focus();
  }

  function aoTeclarGaveta(evento: KeyboardEvent<HTMLDivElement>) {
    if (evento.key !== "Escape" || gaveta == null) return;
    evento.preventDefault();
    fecharComFoco(gaveta);
  }

  const gavetaEfetiva: Gaveta | null =
    gaveta === "sobra" && !temSobra
      ? null
      : gaveta === "proximas" && !mostrarProximas
        ? null
        : gaveta === "analise" && !mostrarAnalise
          ? null
          : gaveta;

  if (!temSobra && !mostrarProximas && !mostrarAnalise) return null;

  const btnClasse = (ativa: boolean) =>
    `text-rotulo ${cn(
      "dock-btn inline-flex h-9 items-center gap-2 rounded-md border px-3.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta",
      ativa
        ? "border-positive bg-surface-hover font-semibold text-fg"
        : "border-hairline text-fg-muted hover:border-hairline-strong hover:bg-surface hover:text-fg",
    )}`;

  return (
    <section aria-label="Resumo e análises">
      <div className="arch5-dock flex flex-wrap justify-center gap-2.5 border-b border-hairline px-7 py-4">
        {temSobra && (
          <button
            ref={(el) => {
              botoesRef.current.sobra = el;
            }}
            type="button"
            className={btnClasse(gavetaEfetiva === "sobra")}
            aria-expanded={gavetaEfetiva === "sobra"}
            aria-controls={gavetaEfetiva === "sobra" ? "gaveta-sobra" : undefined}
            onClick={() => alternar("sobra")}
          >
            <span>{falta ? "Faltam" : "Sobra"}</span>{" "}
            <strong className={cn("font-semibold tabular-nums", falta ? "text-negative" : "text-positive")}>
              <CurrencyCell centavos={Math.abs(sobraCentavos)} />
            </strong>
          </button>
        )}

        {mostrarProximas && (
          <button
            ref={(el) => {
              botoesRef.current.proximas = el;
            }}
            type="button"
            className={btnClasse(gavetaEfetiva === "proximas")}
            aria-expanded={gavetaEfetiva === "proximas"}
            aria-controls={gavetaEfetiva === "proximas" ? "gaveta-proximas" : undefined}
            onClick={() => alternar("proximas")}
          >
            Próximas ({depois.length})
          </button>
        )}

        {mostrarAnalise && (
          <button
            ref={(el) => {
              botoesRef.current.analise = el;
            }}
            type="button"
            data-nao-essencial
            className={btnClasse(gavetaEfetiva === "analise")}
            aria-expanded={gavetaEfetiva === "analise"}
            aria-controls={gavetaEfetiva === "analise" ? "gaveta-analise" : undefined}
            onClick={() => alternar("analise")}
          >
            <span>Análise ·</span>{" "}
            {alertasAnalise > 0 ? (
              <span className="text-coral-sobria">
                {alertasAnalise} {alertasAnalise === 1 ? "alerta" : "alertas"}
              </span>
            ) : (
              <span className="text-pos-sobria">Sem alertas</span>
            )}
          </button>
        )}
      </div>

      {gavetaEfetiva === "sobra" && sobraCentavos != null && (
        <div
          id="gaveta-sobra"
          onKeyDown={aoTeclarGaveta}
          className="drawer-band border-b border-hairline bg-bg-window"
        >
          <div className="mx-auto max-w-container-analise px-6 pt-5 pb-6">
            <div className="pulse-grid grid grid-cols-1 rounded-md border border-hairline md:grid-cols-3">
              <div className="pulse-cell flex flex-col gap-1 px-4 py-3.5">
                <span className="text-rotulo text-fg-muted">
                  {falta ? "Falta no mês" : "Sobra prevista"}
                </span>
                <strong
                  className={cn(
                    "text-lg font-semibold tabular-nums",
                    falta ? "text-negative" : "text-positive",
                  )}
                >
                  <CurrencyCell centavos={Math.abs(sobraCentavos)} />
                </strong>
              </div>

              <div className="pulse-cell flex flex-col gap-1 border-t border-hairline px-4 py-3.5 md:border-t-0 md:border-l">
                <span className="text-rotulo text-fg-muted">Progresso</span>
                <div className="mt-1 flex flex-wrap items-center gap-2">
                  <SegMeter pagas={pagas} total={total} />
                  <span className="text-rotulo tabular-nums text-fg">
                    {pagas} de {total} pagas
                  </span>
                </div>
              </div>

              <div className="pulse-cell flex flex-col gap-1 border-t border-hairline px-4 py-3.5 md:border-t-0 md:border-l">
                <span className="text-rotulo text-fg-muted">Comprovantes</span>
                <div className="mt-1">
                  <span className="text-rotulo tabular-nums text-fg">
                    {pendentesCaixa} {pendentesCaixa === 1 ? "pendente abaixo" : "pendentes abaixo"}
                  </span>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {gavetaEfetiva === "proximas" && (
        <div
          id="gaveta-proximas"
          onKeyDown={aoTeclarGaveta}
          className="drawer-band border-b border-hairline bg-bg-window"
        >
          <div className="mx-auto max-w-container-analise px-6 pt-5 pb-6">
            {depois.length === 0 ? (
              <p className="my-1 text-rotulo text-fg-muted">Nenhuma outra conta na fila deste mês.</p>
            ) : (
              <div className="fila-list flex flex-col">
                {depois.map((conta) => (
                  <button
                    key={conta.id}
                    type="button"
                    onClick={() => aoPriorizar(conta.id)}
                    className="fila-row flex min-h-10.5 w-full items-center justify-between gap-4 border-b border-hairline px-3.5 py-2 text-left text-rotulo text-fg transition-colors last:border-b-0 hover:bg-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta"
                  >
                    <span className="min-w-0 truncate">
                      {conta.entidadeNome} ·{" "}
                      <span className="text-fg-muted">{formatarPrazoLinha(conta, hoje)}</span>
                    </span>
                    <CurrencyCell centavos={valorExibido(conta, hoje)} className="text-fg" />
                  </button>
                ))}
              </div>
            )}
            <div className="mt-3 flex justify-end">
              <Link
                to="/extrato"
                className="rounded-sm text-rotulo text-fg-muted underline decoration-hairline-strong underline-offset-4 transition-colors hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta"
              >
                Ver todas no Extrato
              </Link>
            </div>
          </div>
        </div>
      )}

      {gavetaEfetiva === "analise" && (
        <div
          id="gaveta-analise"
          data-nao-essencial
          onKeyDown={aoTeclarGaveta}
          className="drawer-band border-b border-hairline bg-bg-window"
        >
          <AnaliseGastos
            {...analises}
            categorias={categoriasAnalise}
            aoFecharAnalise={() => fecharComFoco("analise")}
          />
        </div>
      )}
    </section>
  );
});
