import { useEffect, useRef, useState } from "react";
import { Check } from "lucide-react";
import { cn } from "cn";
import { useCaixaDesfazer, useCaixaOrganizados, useCaixaPendentes, type Organizado } from "@/hooks/useCaixaEntrada";
import { useTravaDeEnvio } from "@/hooks/useAcaoInline";
import { usePrivacidade } from "@/hooks/usePrivacidade";
import { isoParaBr } from "@/lib/caixa";
import { mensagemDeErro } from "@/lib/erros";
import { avisarErro, avisarGravado } from "@/lib/feedback";
import { formatCentavos } from "@/lib/format";

interface Props {
  aoAbrir: (caminho?: string) => void;
  /** O painel da caixa está aberto (vira `aria-expanded` nos itens). */
  aberta: boolean;
}

type VisaoC8 = "pendentes" | "organizados";

function nomeArquivo(destino: string): string {
  return destino.split("/").pop() ?? destino;
}

function detalheOrganizado(item: Organizado): string {
  const rotuloTipo =
    item.tipo === "nao_gasto"
      ? "Não é gasto"
      : item.categoria ?? (item.automatico ? "Automático" : "Confirmado");
  const dataBr = isoParaBr(item.registradoEm.slice(0, 10));
  return `${rotuloTipo} · ${dataBr}`;
}

/**
 * Seção Comprovantes C8 na Visão Geral:
 * - Lista pendentes em filetes clicáveis que abrem a Janela Focada J6 direto no item.
 * - Alterna para Organizados com check esmeralda e ação Desfazer.
 * - Oculta quando não há pendentes nem organizados.
 */
export function LinhaCaixaEntrada({ aoAbrir, aberta }: Props) {
  usePrivacidade();
  const [visao, setVisao] = useState<VisaoC8>("pendentes");
  const [desfazendoId, setDesfazendoId] = useState<number | null>(null);
  const pendentesQuery = useCaixaPendentes();
  const organizadosQuery = useCaixaOrganizados(true);
  const desfazerMutacao = useCaixaDesfazer();
  const travar = useTravaDeEnvio();
  const areaOrganizadosRef = useRef<HTMLDivElement>(null);
  const botoesDesfazerRef = useRef<Record<number, HTMLButtonElement | null>>({});
  const pendenteFocoRef = useRef<{ id: number; indice: number } | null>(null);

  const pendentes = Array.isArray(pendentesQuery.data) ? pendentesQuery.data : [];
  const organizadosTodos = Array.isArray(organizadosQuery.data) ? organizadosQuery.data : [];
  const organizados = organizadosTodos.filter((o) => !o.desfeito);
  const total = pendentes.length + organizados.length;

  useEffect(() => {
    const pendente = pendenteFocoRef.current;
    if (!pendente) return;
    if (organizados.some((o) => o.id === pendente.id)) return;
    pendenteFocoRef.current = null;
    const proximo = organizados[pendente.indice] ?? organizados[pendente.indice - 1];
    if (proximo && botoesDesfazerRef.current[proximo.id]) {
      botoesDesfazerRef.current[proximo.id]?.focus();
    } else {
      areaOrganizadosRef.current?.focus();
    }
  }, [organizados]);

  if (total === 0) return null;

  function desfazerOrganizado(id: number, indice: number) {
    if (desfazendoId !== null) return;
    travar((liberar) => {
      pendenteFocoRef.current = { id, indice };
      setDesfazendoId(id);
      desfazerMutacao
        .mutateAsync(id)
        .then(() => {
          avisarGravado("Voltou para a caixa de entrada.");
        })
        .catch((erro: unknown) => {
          if (pendenteFocoRef.current?.id === id) {
            pendenteFocoRef.current = null;
          }
          const motivo = mensagemDeErro(erro).trim();
          avisarErro(motivo ? `Não deu para desfazer. ${motivo}` : "Não deu para desfazer.");
        })
        .finally(() => {
          setDesfazendoId(null);
          liberar();
        });
    });
  }

  return (
    <section
      aria-label="Comprovantes para confirmar"
      className="mx-auto w-full max-w-container-foco px-4 pb-6"
    >
      <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex items-center gap-3 text-rotulo">
          <span className="text-fg-muted">Comprovantes</span>
          <span className="text-fg-muted tabular-nums">
            {organizados.length} de {total} confirmados
          </span>
        </div>
        <button
          type="button"
          onClick={() => setVisao((atual) => (atual === "pendentes" ? "organizados" : "pendentes"))}
          className="text-rotulo text-fg-muted underline decoration-white/25 underline-offset-4 outline-none transition-colors hover:text-fg focus-visible:ring-2 focus-visible:ring-focus"
        >
          {visao === "pendentes" ? `Organizados (${organizados.length})` : `Para confirmar (${pendentes.length})`}
        </button>
      </div>

      {visao === "pendentes" ? (
        pendentes.length === 0 ? (
          <p className="py-2 text-rotulo text-pos-sobria">
            {total} de {total} comprovantes confirmados.
          </p>
        ) : (
          <div className="overflow-hidden rounded-md border border-hairline">
            {pendentes.map((pendente) => {
              const dataCurta = pendente.dataPagamento ? isoParaBr(pendente.dataPagamento).slice(0, 5) : null;
              const titulo = pendente.nomeSugerido || pendente.arquivo;
              const valorTexto = pendente.valorCentavos != null ? formatCentavos(pendente.valorCentavos) : null;
              return (
                <button
                  key={pendente.caminho}
                  type="button"
                  aria-haspopup="dialog"
                  aria-expanded={aberta}
                  aria-controls="painel-caixa-entrada"
                  onClick={() => aoAbrir(pendente.caminho)}
                  className="flex w-full items-center justify-between gap-3 border-b border-hairline px-3.5 py-2.5 text-left text-rotulo outline-none transition-colors last:border-b-0 hover:bg-surface focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus"
                >
                  <span className="flex min-w-0 items-center gap-2.5">
                    <span
                      aria-hidden="true"
                      className="inline-flex size-4 shrink-0 items-center justify-center rounded-xs border border-hairline-strong"
                    />
                    <span className="truncate">
                      <strong className="font-semibold text-fg">{titulo}</strong>
                      <span className="text-fg-muted"> · {dataCurta ?? pendente.motivo}</span>
                    </span>
                  </span>
                  <span className="flex shrink-0 items-center gap-3">
                    {valorTexto && <span className="text-fg-muted tabular-nums">{valorTexto}</span>}
                    <span className="text-fg-muted underline decoration-white/25 underline-offset-4">Confirmar</span>
                  </span>
                </button>
              );
            })}
          </div>
        )
      ) : (
        <div ref={areaOrganizadosRef} tabIndex={-1} className="outline-none">
          {organizados.length === 0 ? (
            <p className="py-2 text-rotulo text-fg-muted">Nenhum comprovante organizado nesta sessão ainda.</p>
          ) : (
            <ul className="overflow-hidden rounded-md border border-hairline">
              {organizados.map((item, indice) => {
                const nome = nomeArquivo(item.destino);
                const ocupado = desfazendoId === item.id;
                return (
                  <li
                    key={item.id}
                    className="flex items-center justify-between gap-3 border-b border-hairline px-3.5 py-2.5 text-rotulo last:border-b-0"
                  >
                    <span className="flex min-w-0 items-center gap-2.5">
                      <span
                        aria-hidden="true"
                        className="inline-flex size-4 shrink-0 items-center justify-center rounded-xs border border-esmeralda-border bg-esmeralda-bg text-esmeralda-fg"
                      >
                        <Check className="size-3" />
                      </span>
                      <span className="truncate">
                        <strong className="font-semibold text-fg">{nome}</strong>
                        <span className="text-fg-muted"> · {detalheOrganizado(item)}</span>
                      </span>
                    </span>
                    <button
                      ref={(el) => {
                        botoesDesfazerRef.current[item.id] = el;
                      }}
                      type="button"
                      aria-label={`Desfazer ${nome}`}
                      aria-disabled={ocupado || undefined}
                      onClick={() => !ocupado && desfazerOrganizado(item.id, indice)}
                      className={cn(
                        "shrink-0 text-rotulo text-fg-muted underline decoration-white/25 underline-offset-4 outline-none transition-colors hover:text-fg focus-visible:ring-2 focus-visible:ring-focus",
                        ocupado && "cursor-progress opacity-50",
                      )}
                    >
                      Desfazer
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
