import { forwardRef, useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { LinkFonte } from "@/components/AuditoriaFonte";
import { useMostrarArquivoB3 } from "@/hooks/usePortfolioB3";
import { URL_AREA_INVESTIDOR } from "@/lib/b3";
import { avisarErro } from "@/lib/feedback";
import type { AvisoCarteira } from "@/lib/avisosCarteira";
import type { StatusB3 } from "@/types/domain";
import { PendenciasB3 } from "./PendenciasB3";

// Caixa de seleção, opção e botão não guardam texto digitado: neles o Esc fecha o painel.
const CAMPO_COM_RASCUNHO =
  'textarea, select, input:not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="submit"]):not([type="reset"])';

function formatarDataHoraImportacao(iso: string): string {
  const d = new Date(iso);
  if (!isNaN(d.getTime())) {
    const dia = String(d.getDate()).padStart(2, "0");
    const mes = String(d.getMonth() + 1).padStart(2, "0");
    const hora = String(d.getHours()).padStart(2, "0");
    const min = String(d.getMinutes()).padStart(2, "0");
    return `${dia}/${mes} ${hora}:${min}`;
  }
  return iso;
}

export interface BotaoAvisosCarteiraProps {
  totalAvisos: number;
  aberto: boolean;
  onToggle: () => void;
  className?: string;
}

export const BotaoAvisosCarteira = forwardRef<HTMLButtonElement, BotaoAvisosCarteiraProps>(
  function BotaoAvisosCarteira({ totalAvisos, aberto, onToggle, className }, ref) {
    const temAvisos = totalAvisos > 0;
    const rotulo = temAvisos ? `${totalAvisos} ${totalAvisos === 1 ? "aviso" : "avisos"}` : "Sem avisos";

    return (
      <Button
        ref={ref}
        variant="outline"
        size="sm"
        onClick={onToggle}
        aria-expanded={aberto}
        aria-controls="painel-avisos-carteira"
        className={
          temAvisos
            ? `border-warning/40 text-warning hover:border-warning/60 hover:text-warning ${className ?? ""}`
            : `text-fg-muted hover:text-fg ${className ?? ""}`
        }
      >
        {rotulo}
      </Button>
    );
  },
);

export interface PainelAvisosCarteiraProps {
  avisos: AvisoCarteira[];
  statusB3: StatusB3 | undefined;
  onAtualizarCotacoes: () => void;
  atualizandoCotacoes: boolean;
  onImportarB3?: () => void;
  importandoB3?: boolean;
  onClose: () => void;
}

export function PainelAvisosCarteira({
  avisos,
  statusB3,
  onAtualizarCotacoes,
  atualizandoCotacoes,
  onImportarB3,
  importandoB3,
  onClose,
}: PainelAvisosCarteiraProps) {
  // Id do aviso da B3 aberto: os dois avisos da B3 abrem a mesma lista, que só pode aparecer uma vez.
  const [resolvendoB3, setResolvendoB3] = useState<string | null>(null);
  const painelRef = useRef<HTMLElement | null>(null);
  const mostrarArquivoB3 = useMostrarArquivoB3();
  const abrindoArquivoRef = useRef(false);

  const focarPainelOuPrimeiro = useCallback(() => {
    const painel = painelRef.current;
    if (!painel) return;
    const proximo = painel.querySelector<HTMLElement>(
      'button:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])',
    );
    (proximo ?? painel).focus();
  }, []);

  useEffect(() => {
    if (!resolvendoB3) return;
    if (avisos.some((a) => a.id === resolvendoB3)) return;
    const rafId = window.requestAnimationFrame(() => {
      setResolvendoB3(null);
      focarPainelOuPrimeiro();
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [avisos, resolvendoB3, focarPainelOuPrimeiro]);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.defaultPrevented || e.isComposing || e.keyCode === 229 || e.repeat) return;
      if (e.key === "Escape") {
        if (document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]')) return;
        // Esc num campo é do campo (limpar busca, desistir de um valor): fechar o painel perderia o rascunho.
        if (
          e.target instanceof HTMLElement &&
          (e.target.isContentEditable ||
            e.target.contentEditable === "true" ||
            e.target.contentEditable === "" ||
            e.target.closest(CAMPO_COM_RASCUNHO) ||
            e.target.closest('[contenteditable]:not([contenteditable="false"])'))
        ) {
          return;
        }
        e.preventDefault();
        onClose();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const pendenciasB3Total =
    (statusB3?.semVinculo?.length ?? 0) + (statusB3?.incompletos?.length ?? 0);

  return (
    <section
      ref={painelRef}
      tabIndex={-1}
      id="painel-avisos-carteira"
      aria-label="Avisos da carteira"
      className="my-2 flex flex-col gap-2 rounded-[var(--radius-card)] border border-border bg-surface p-3 text-sm focus:outline-none"
    >
      {statusB3?.ultimaImportacao && (
        <p className="text-xs text-fg-muted">
          {`Última importação: ${formatarDataHoraImportacao(statusB3.ultimaImportacao.importadoEm)} · `}
          <button
            type="button"
            className="cursor-pointer underline hover:text-fg rounded-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta/60"
            aria-disabled={mostrarArquivoB3.isPending || undefined}
            aria-busy={mostrarArquivoB3.isPending ? "true" : undefined}
            onClick={() => {
              if (abrindoArquivoRef.current || mostrarArquivoB3.isPending) return;
              abrindoArquivoRef.current = true;
              mostrarArquivoB3.mutate(undefined, {
                onSettled: () => {
                  abrindoArquivoRef.current = false;
                },
                onError: () =>
                  avisarErro("Não foi possível abrir o arquivo. Confira se ele ainda está na pasta de onde foi importado."),
              });
            }}
          >
            {statusB3.ultimaImportacao.arquivoNome}
          </button>
        </p>
      )}

      {avisos.length === 0 ? (
        <p className="py-1 text-xs text-fg-muted">Nenhum aviso pendente na carteira.</p>
      ) : (
        <ul className="flex flex-col divide-y divide-border/40">
          {avisos.map((aviso) => {
            const ehB3 = aviso.acao === "resolver-b3";
            const abertoB3 = ehB3 && resolvendoB3 === aviso.id;
            return (
              <li key={aviso.id} className="flex flex-col gap-2 py-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-sm">
                    <span className="text-fg">{aviso.texto}</span>
                    {aviso.detalhe && <span className="text-fg-muted"> · {aviso.detalhe}</span>}
                  </div>

                  <div>
                    {aviso.acao === "abrir-area-investidor" && (
                      <div className="flex items-center gap-2">
                        <LinkFonte href={URL_AREA_INVESTIDOR}>Abrir Área do Investidor</LinkFonte>
                        {onImportarB3 && (
                          <Button
                            variant="outline"
                            size="xs"
                            onClick={() => {
                              if (!importandoB3) onImportarB3();
                            }}
                            aria-disabled={importandoB3 || undefined}
                            aria-busy={importandoB3 ? "true" : undefined}
                          >
                            {importandoB3 ? "Importando…" : "Importar da B3"}
                          </Button>
                        )}
                      </div>
                    )}

                    {ehB3 && (
                      <Button
                        variant="outline"
                        size="xs"
                        onClick={() => setResolvendoB3((prev) => (prev === aviso.id ? null : aviso.id))}
                        aria-expanded={abertoB3}
                        aria-controls="pendencias-b3-lista"
                      >
                        {abertoB3
                          ? "Recolher"
                          : aviso.id === "b3-renda-fixa" && pendenciasB3Total === 0
                            ? "Ver"
                            : "Resolver"}
                      </Button>
                    )}

                    {aviso.acao === "atualizar-cotacoes" && (
                      <Button
                        variant="outline"
                        size="xs"
                        onClick={() => {
                          if (!atualizandoCotacoes) onAtualizarCotacoes();
                        }}
                        aria-label={atualizandoCotacoes ? "Atualizando… cotações" : "Atualizar cotações"}
                        aria-disabled={atualizandoCotacoes || undefined}
                        aria-busy={atualizandoCotacoes ? "true" : undefined}
                      >
                        {atualizandoCotacoes ? "Atualizando…" : "Atualizar"}
                      </Button>
                    )}
                  </div>
                </div>

                {abertoB3 && statusB3 && (
                  <div className="w-full pt-1">
                    <PendenciasB3 status={statusB3} onSemPendencias={focarPainelOuPrimeiro} />
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
