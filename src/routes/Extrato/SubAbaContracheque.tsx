import { memo, useId, useMemo, useState, type KeyboardEvent } from "react";
import { ChevronDown } from "lucide-react";
import { corDaSerie } from "@/components/charts/estiloSerie";
import { CurrencyCell } from "@/components/currency-cell/CurrencyCell";
import { Button } from "@/components/ui/button";
import { useContrachequeDoAno } from "@/hooks/useRenda";
import { usePrivacidade } from "@/hooks/usePrivacidade";
import { formatCentavos, MESES_LABEL, ORDEM_MESES } from "@/lib/format";
import { MASCARA_OCULTA } from "@/lib/privacidade";
import { cn } from "@/lib/utils";
import { faixaDeMeses, pedacosDoContracheque, type ChavePedaco, type CorDoPedaco, type Pedaco } from "./pedacosDoContracheque";

const DICA_RELER = "Em Contas, use ⋯ → Ler valores dos PDFs de novo.";

const corCss = (cor: CorDoPedaco) =>
  cor === "cta" ? "var(--color-cta)" : cor === "neutra" ? "var(--color-fg-subtle)" : corDaSerie(cor);

function nomeDoMes(mes: string): string {
  const chave = ORDEM_MESES[parseInt(mes, 10) - 1];
  return chave ? (MESES_LABEL[chave] ?? mes) : mes;
}

const tresLetras = (mes: string) => nomeDoMes(mes).slice(0, 3);

const abreviado = (mes: string) => tresLetras(mes).toLowerCase();

const textoDosMeses = (n: number) => (n === 1 ? "1 mês" : `${n} meses`);

// o maior resto serve para a lista somar 100; o número grande diz o arredondamento real
const percentualDoBruto = (liquido: number, bruto: number) => (bruto > 0 && liquido > 0 ? Math.round((liquido * 100) / bruto) : 0);

/**
 * Contracheque de pagamento do ano: o líquido em destaque, uma barra do bruto ao líquido e, sob demanda, as rubricas de
 * cada desconto. A conta de cada mês é do Rust (`contracheque_do_ano`); o período escolhido só filtra e soma aqui.
 */
export const SubAbaContracheque = memo(function SubAbaContracheque({
  ano,
  aoIrParaContas,
}: {
  ano: string | undefined;
  aoIrParaContas: () => void;
}) {
  return (
    <>
      {/* Fora do conteúdo: ele troca de estado a cada ano, e região viva que nasce preenchida não é lida. */}
      <p role="status" className="sr-only">
        {ano ? `Contracheque de pagamento de ${ano}` : ""}
      </p>
      {ano ? (
        <h2 className="sr-only">Contracheque de pagamento de {ano}</h2>
      ) : null}
      {/* A chave zera período e linha aberta quando o ano muda por fora. */}
      <ConteudoContracheque key={ano ?? ""} ano={ano} aoIrParaContas={aoIrParaContas} />
    </>
  );
});

function ConteudoContracheque({ ano, aoIrParaContas }: { ano: string | undefined; aoIrParaContas: () => void }) {
  const contracheque = useContrachequeDoAno(ano);
  const oculto = usePrivacidade();
  const [de, setDe] = useState("01");
  const [ate, setAte] = useState("12");
  const [aberto, setAberto] = useState<ChavePedaco | null>(null);
  const idPainel = useId();

  const anoTodo = de === "01" && ate === "12";
  const mesesDaFaixa = useMemo(() => faixaDeMeses(de, ate), [de, ate]);

  const doAno = useMemo(() => (contracheque.data ? pedacosDoContracheque(contracheque.data, null) : null), [contracheque.data]);
  const doPeriodo = useMemo(
    () => (contracheque.data ? pedacosDoContracheque(contracheque.data, anoTodo ? null : mesesDaFaixa) : null),
    [contracheque.data, anoTodo, mesesDaFaixa],
  );

  if (!ano) return <p role="status" className="text-sm text-fg-muted">Nenhum ano disponível.</p>;
  if (contracheque.isLoading && contracheque.errorUpdateCount === 0) return <p role="status" className="text-sm text-fg-muted">Carregando o contracheque…</p>;
  if (!contracheque.data || !doAno || !doPeriodo) {
    return (
      <div role="alert" className="flex flex-wrap items-center gap-3 text-sm text-negative">
        <p>Não consegui carregar o contracheque.</p>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-disabled={contracheque.isFetching}
          aria-busy={contracheque.isFetching || undefined}
          onClick={() => !contracheque.isFetching && void contracheque.refetch()}
        >
          Tentar de novo
        </Button>
      </div>
    );
  }

  const alertaAtualizacao = contracheque.isError ? (
    <div role="alert" className="flex flex-wrap items-center gap-3 text-sm text-negative">
      <p>Não consegui atualizar o contracheque. Os valores abaixo são da última leitura.</p>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        aria-disabled={contracheque.isFetching}
        aria-busy={contracheque.isFetching || undefined}
        onClick={() => !contracheque.isFetching && void contracheque.refetch()}
      >
        Tentar de novo
      </Button>
    </div>
  ) : null;

  if (doAno.soma === null) {
    return (
      <div className="flex flex-col items-start gap-3">
        {alertaAtualizacao}
        <p className="text-sm text-fg-muted">
          Nenhum contracheque de pagamento lido em {ano}. {DICA_RELER}
        </p>
        <Button type="button" variant="secondary" size="sm" onClick={aoIrParaContas}>
          Ir para Contas
        </Button>
      </div>
    );
  }

  const { soma } = doPeriodo;

  function escolherDe(novo: string) {
    setAberto(null);
    setDe(novo);
    if (novo > ate) {
      setAte(novo);
    }
  }

  function escolherAte(novo: string) {
    setAberto(null);
    setAte(novo);
    if (novo < de) {
      setDe(novo);
    }
  }

  function aoTeclar(evento: KeyboardEvent<HTMLDivElement>) {
    if (evento.key !== "Escape" || aberto === null) return;
    evento.preventDefault();
    evento.stopPropagation();
    // O foco já está na linha (ou no painel dela): fechar não o tira do lugar.
    setAberto(null);
  }

  const pedacoAberto = soma?.pedacos.find((p) => p.chave === aberto);
  const periodo = anoTodo ? ano : `${textoDosMeses(doPeriodo.cobertura.lidos)} de ${ano}`;

  return (
    <div className="flex flex-col gap-4">
      {alertaAtualizacao}
      <div className="flex flex-col gap-3 border-b border-border pb-4">
        <div role="group" aria-label="Período do contracheque" className="flex flex-wrap items-center gap-2 text-sm text-fg-muted">
          Período
          <select
            aria-label="Do mês"
            value={de}
            onChange={(e) => escolherDe(e.target.value)}
            className="h-8 w-24 rounded border border-field-border bg-bg px-1.5 text-sm text-fg focus:outline-none focus:ring-1 focus:ring-cta"
          >
            {ORDEM_MESES.map((_, i) => {
              const mes = String(i + 1).padStart(2, "0");
              return (
                <option key={mes} value={mes}>
                  {tresLetras(mes)}
                </option>
              );
            })}
          </select>
          até
          <select
            aria-label="Até o mês"
            value={ate}
            onChange={(e) => escolherAte(e.target.value)}
            className="h-8 w-24 rounded border border-field-border bg-bg px-1.5 text-sm text-fg focus:outline-none focus:ring-1 focus:ring-cta"
          >
            {ORDEM_MESES.map((_, i) => {
              const mes = String(i + 1).padStart(2, "0");
              return (
                <option key={mes} value={mes}>
                  {tresLetras(mes)}
                </option>
              );
            })}
          </select>
          de {ano}
        </div>
      </div>

      <p role="status" className={soma === null ? "text-sm text-fg-muted" : "sr-only"}>
        {soma === null ? "Nenhum contracheque lido nesse período." : ""}
      </p>
      {soma !== null && (
        <>
          <div>
            <div className="text-xs font-medium uppercase tracking-wider text-fg-muted">Líquido recebido</div>
            <div
              role="group"
              aria-label="Líquido recebido"
              className="mt-1 font-mono text-4xl font-semibold tabular-nums tracking-tight text-fg"
            >
              {formatCentavos(soma.liquidoCentavos)}
            </div>
            <p className="mt-1 text-sm text-fg-muted">
              {oculto ? MASCARA_OCULTA : `${percentualDoBruto(soma.liquidoCentavos, soma.brutoCentavos)}%`} do bruto de {formatCentavos(soma.brutoCentavos)}
            </p>
          </div>

          <div
            aria-hidden="true"
            data-barra-contracheque
            className="flex h-5 gap-0.5 overflow-hidden rounded-full bg-bg"
          >
            {soma.pedacos.map((p) => (
              <div
                key={p.chave}
                data-pedaco={p.chave}
                className="h-full"
                style={{
                  width: oculto
                    ? `${100 / soma.pedacos.length}%`
                    : soma.liquidoCentavos <= 0 || soma.brutoCentavos <= 0
                      ? "0%"
                      : `${(Math.max(0, p.centavos) * 100) / soma.brutoCentavos}%`,
                  background: corCss(p.cor),
                }}
              />
            ))}
          </div>

          <div onKeyDown={aoTeclar} className="flex flex-col gap-2">
            <ul aria-label="Pedaços do contracheque" className="flex flex-col">
              {soma.pedacos.map((p) =>
                p.chave === "liquido" ? (
                  <li key={p.chave} className="flex items-center gap-3 px-2 py-2">
                    <ConteudoDaLinha pedaco={p} />
                  </li>
                ) : (
                  <li key={p.chave}>
                    <button
                      type="button"
                      aria-expanded={aberto === p.chave}
                      aria-controls={idPainel}
                      onClick={() => setAberto((atual) => (atual === p.chave ? null : p.chave))}
                      className="flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-cta"
                    >
                      <ConteudoDaLinha pedaco={p} />
                      <ChevronDown
                        aria-hidden
                        className={cn(
                          "size-4 shrink-0 text-fg-muted transition-transform duration-150 motion-reduce:transition-none",
                          aberto === p.chave && "rotate-180",
                        )}
                      />
                    </button>
                  </li>
                ),
              )}
            </ul>
            <div id={idPainel}>
              {pedacoAberto && (
                <div className="flex flex-col gap-2 rounded-[var(--radius-card)] border border-border bg-surface p-4">
                  <h3 className="text-sm font-medium text-fg">
                    Rubricas de {pedacoAberto.rotulo} · {periodo}
                  </h3>
                  {pedacoAberto.rubricas.length === 0 ? (
                    <p className="text-sm text-fg-muted">O extrator não separou rubricas neste pedaço.</p>
                  ) : (
                    <ul className="flex flex-col gap-1">
                      {pedacoAberto.rubricas.map((r) => (
                        <li key={r.nome} className="flex items-center justify-between gap-3 text-sm">
                          <span className="text-fg-muted">
                            {r.nome} · {textoDosMeses(r.meses)}
                          </span>
                          <CurrencyCell centavos={r.centavos} className="text-fg" />
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </div>
          </div>
        </>
      )}

      {doAno.cobertura.fora.length > 0 && (
        <p className="text-sm text-fg-muted">
          {doAno.cobertura.lidos} de {doAno.cobertura.comContracheque} meses lidos. Sem leitura:{" "}
          {doAno.cobertura.fora.map((m) => abreviado(m.mes)).join(", ")}. {DICA_RELER}
        </p>
      )}
    </div>
  );
}

function ConteudoDaLinha({ pedaco }: { pedaco: Pedaco }) {
  // percentual revela a faixa de renda: some junto com o valor
  const oculto = usePrivacidade();
  return (
    <>
      <span aria-hidden className="size-2.5 shrink-0 rounded-full" style={{ background: corCss(pedaco.cor) }} />
      <span className="flex-1 text-sm text-fg">{pedaco.rotulo}</span>
      <CurrencyCell centavos={pedaco.centavos} className="text-sm text-fg" />
      <span className="w-12 text-right text-sm tabular-nums text-fg-muted">
        {oculto ? MASCARA_OCULTA : `${pedaco.percentual}%`}
      </span>
    </>
  );
}
