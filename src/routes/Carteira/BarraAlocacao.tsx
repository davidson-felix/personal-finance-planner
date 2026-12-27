import { memo, useCallback, useEffect, useRef, type RefObject } from "react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { usePortfolioMetasSalvar } from "@/hooks/usePortfolio";
import {
  CLASSES_CARTEIRA,
  respostaMeta,
  type ClasseCarteira,
} from "@/lib/alocacao";
import { avisarErro, avisarGravado } from "@/lib/feedback";
import { oferecerDesfazer } from "@/lib/desfazerProtecao";
import type { ClasseAlocacaoDetalhe, MetaAlocacao, PosicaoComCotacao } from "@/types/domain";
import { EditarMetasForm } from "./EditarMetasForm";
import { usePrivacidade } from "@/hooks/usePrivacidade";

export const ROTULO_ALOCACAO_CLASSES = "Alocação por classe";

export const COR_BG_POR_CLASSE: Record<ClasseCarteira, string> = {
  "Renda Fixa": "bg-classe-renda-fixa",
  "Ações BR": "bg-classe-acoes-br",
  FIIs: "bg-classe-fiis",
  Internacional: "bg-classe-internacional",
  Cripto: "bg-classe-cripto",
};

function textoEstadoMeta(
  carregandoAlocacao: boolean,
  erroAlocacao: boolean | undefined,
  classes: readonly ClasseAlocacaoDetalhe[] | undefined,
  somaAtualBp: number,
  todasMetasZero: boolean,
  onAbrirEditarMetas?: () => void,
  editandoMetas?: boolean,
  botaoEditarMetasRef?: RefObject<HTMLButtonElement | null>,
) {
  if (carregandoAlocacao) {
    return (
      <>
        <span className="text-fg-muted" aria-hidden="true">—</span>
        <span className="sr-only">Carregando…</span>
      </>
    );
  }

  if (erroAlocacao || !classes || classes.length === 0 || somaAtualBp === 0) {
    return <span className="text-fg-muted" aria-hidden="true">—</span>;
  }

  const resposta = respostaMeta(classes);

  if (todasMetasZero) {
    return (
      <>
        <span className="text-fg-muted">Sem meta definida</span>
        {onAbrirEditarMetas && !editandoMetas && <span aria-hidden="true" className="mx-1">·</span>}
        {onAbrirEditarMetas && !editandoMetas && (
          <Button ref={botaoEditarMetasRef} variant="ghost" size="xs" onClick={onAbrirEditarMetas}>
            Editar metas
          </Button>
        )}
      </>
    );
  }

  if (resposta.nivel === "sim") {
    return <span className="text-positive font-medium">Na meta</span>;
  }

  const n = Math.ceil(Math.abs(resposta.desvioBp) / 100);
  const unidade = n === 1 ? "ponto" : "pontos";
  const direcao = resposta.desvioBp < 0 ? "abaixo" : "acima";
  const cor = resposta.nivel === "quase" ? "text-warning" : "text-negative";
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className={cn("font-medium", cor)}>
        {`Fora da meta: ${resposta.classe ?? ""} ${n} ${unidade} ${direcao}`}
      </span>
      {onAbrirEditarMetas && !editandoMetas && (
        <Button ref={botaoEditarMetasRef} variant="ghost" size="xs" onClick={onAbrirEditarMetas}>
          Editar metas
        </Button>
      )}
    </span>
  );
}

export interface BarraAlocacaoProps {
  classes: readonly ClasseAlocacaoDetalhe[] | undefined;
  carregandoAlocacao: boolean;
  erroAlocacao?: boolean;
  classeSelecionada: ClasseCarteira | null;
  onSelecionarClasse: (classe: ClasseCarteira | null) => void;
  posicoesPorClasse?: Record<ClasseCarteira, readonly PosicaoComCotacao[]>;
  editandoMetas?: boolean;
  onAbrirEditarMetas?: () => void;
  onFecharEditarMetas?: () => void;
  botaoEditarMetasRef?: RefObject<HTMLButtonElement | null>;
  capacidadeAporteCentavos?: number | null;
  onTentarDeNovo?: () => void;
  tentandoDeNovo?: boolean;
}

export const BarraAlocacao = memo(function BarraAlocacao({
  classes,
  carregandoAlocacao,
  erroAlocacao,
  classeSelecionada,
  onSelecionarClasse,
  posicoesPorClasse,
  editandoMetas = false,
  onAbrirEditarMetas,
  onFecharEditarMetas,
  botaoEditarMetasRef,
  capacidadeAporteCentavos = null,
  onTentarDeNovo,
  tentandoDeNovo = false,
}: BarraAlocacaoProps) {
  usePrivacidade();
  const salvarMetas = usePortfolioMetasSalvar();
  const desfazendoMetasRef = useRef(false);
  const botaoTodosRef = useRef<HTMLButtonElement>(null);
  const capacidadeAporteRef = useRef(capacidadeAporteCentavos);
  useEffect(() => {
    capacidadeAporteRef.current = capacidadeAporteCentavos;
  }, [capacidadeAporteCentavos]);
  const resetSalvarMetas = salvarMetas.reset;
  const editandoAnteriorRef = useRef(editandoMetas);

  useEffect(() => {
    if (editandoAnteriorRef.current !== editandoMetas) {
      editandoAnteriorRef.current = editandoMetas;
      resetSalvarMetas();
    }
  }, [editandoMetas, resetSalvarMetas]);

  const fecharMetas = useCallback(() => {
    if (!salvarMetas.isPending) resetSalvarMetas();
    onFecharEditarMetas?.();
  }, [onFecharEditarMetas, resetSalvarMetas, salvarMetas.isPending]);

  const limparErroSalvarMetas = useCallback(() => {
    if (!salvarMetas.isPending) resetSalvarMetas();
  }, [resetSalvarMetas, salvarMetas.isPending]);

  const erro = salvarMetas.isError
    ? String(salvarMetas.error)
    : salvarMetas.data && !salvarMetas.data.ok
      ? salvarMetas.data.erro
      : null;

  function salvar(metas: MetaAlocacao[]) {
    const metasAnteriores: MetaAlocacao[] = (classes ?? []).map((c) => ({
      classe: c.classe,
      alvoBp: c.alvoBp,
    }));
    salvarMetas.mutate(
      { metas, capacidadeAporteCentavos },
      {
        onSuccess: (resultado) => {
          if (resultado.ok) {
            fecharMetas();
            oferecerDesfazer("Metas salvas.", async () => {
              if (desfazendoMetasRef.current) return;
              desfazendoMetasRef.current = true;
              const avisoFalha = "Não foi possível desfazer. Edite as metas de novo.";
              try {
                const res = await salvarMetas.mutateAsync({
                  metas: metasAnteriores,
                  capacidadeAporteCentavos: capacidadeAporteRef.current,
                });
                if (!res.ok) {
                  avisarErro(avisoFalha);
                } else {
                  avisarGravado("Metas restauradas.");
                }
              } catch {
                avisarErro(avisoFalha);
              } finally {
                desfazendoMetasRef.current = false;
              }
            });
          }
        },
      },
    );
  }

  // Mapa rápido de classes para fácil lookup
  const mapaClasses = new Map<string, ClasseAlocacaoDetalhe>();
  if (classes) {
    for (const c of classes) {
      mapaClasses.set(c.classe, c);
    }
  }

  // Cripto só aparece se houver posição de cripto OU meta > 0
  const criptoDetalhe = mapaClasses.get("Cripto");
  const temPosicaoCripto = Boolean(posicoesPorClasse && posicoesPorClasse.Cripto && posicoesPorClasse.Cripto.length > 0);
  const temMetaCripto = Boolean(criptoDetalhe && (criptoDetalhe.alvoBp > 0 || criptoDetalhe.valorAtualCentavosBrl > 0));
  const exibirCripto = temPosicaoCripto || temMetaCripto;
  const exibirCriptoAntesRef = useRef(exibirCripto);
  useEffect(() => {
    if (
      exibirCriptoAntesRef.current &&
      !exibirCripto &&
      (!document.activeElement || document.activeElement === document.body)
    ) {
      botaoTodosRef.current?.focus();
    }
    exibirCriptoAntesRef.current = exibirCripto;
  }, [exibirCripto]);

  const classesExibidas = CLASSES_CARTEIRA.filter((classeNome) => {
    if (classeNome === "Cripto") return exibirCripto;
    return true;
  });

  const somaAtualBp = classesExibidas.reduce((soma, nome) => {
    const d = mapaClasses.get(nome);
    return soma + (d && d.atualBp > 0 ? d.atualBp : 0);
  }, 0);

  const barraVazia = !carregandoAlocacao && (somaAtualBp === 0 || erroAlocacao);

  const segmentosRotulo = !carregandoAlocacao
    ? classesExibidas
        .map((classeNome) => {
          const detalhe = mapaClasses.get(classeNome);
          const atualBp = detalhe?.atualBp ?? 0;
          if (atualBp <= 0) return null;
          return `${classeNome} ${Math.round(atualBp / 100)}%`;
        })
        .filter((item): item is string => item !== null)
    : [];

  const rotuloBarra =
    segmentosRotulo.length > 0
      ? `Proporção da carteira por classe: ${segmentosRotulo.join(", ")}`
      : "Proporção da carteira por classe";

  // Linha de estado da meta
  const todasMetasZero = Boolean(classes && classes.length > 0 && classes.every((c) => (c.alvoBp ?? 0) === 0));

  // Régua de marcas de meta
  // O left em porcentagem ignora o gap de 2 px entre segmentos: aproximação aceita, pois as marcas somam metas e a barra mostra o atual, então nunca coincidem exatamente com as divisões.
  let acumuladoBp = 0;
  const marcas: { classe: string; posicaoPct: number }[] = [];
  if (!carregandoAlocacao && !erroAlocacao && somaAtualBp > 0) {
    for (const classeNome of classesExibidas) {
      const detalhe = mapaClasses.get(classeNome);
      const alvoBp = detalhe?.alvoBp ?? 0;
      if (alvoBp > 0) {
        acumuladoBp += alvoBp;
        const posicaoPct = acumuladoBp / 100;
        if (posicaoPct < 100) {
          marcas.push({ classe: classeNome, posicaoPct });
        }
      }
    }
  }

  return (
    <section aria-label={ROTULO_ALOCACAO_CLASSES} className="my-3 flex flex-col gap-2">
      {erroAlocacao && (
        <div className="flex items-center gap-2 text-xs text-negative">
          <span>Não foi possível calcular a alocação. Atualize as cotações e tente de novo.</span>
          {onTentarDeNovo && (
            <Button
              variant="ghost"
              size="xs"
              aria-disabled={tentandoDeNovo || undefined}
              aria-busy={tentandoDeNovo ? "true" : undefined}
              onClick={() => {
                if (!tentandoDeNovo) onTentarDeNovo();
              }}
            >
              {tentandoDeNovo ? "Tentando…" : "Tentar de novo"}
            </Button>
          )}
        </div>
      )}

      {/* Linha de estado da meta */}
      <div className="flex items-center text-xs">
        {textoEstadoMeta(
          carregandoAlocacao,
          erroAlocacao,
          classes,
          somaAtualBp,
          todasMetasZero,
          onAbrirEditarMetas,
          editandoMetas,
          botaoEditarMetasRef,
        )}
      </div>

      {/* Barra contínua de alocação */}
      <div
        role="img"
        aria-label={rotuloBarra}
        aria-hidden={barraVazia ? "true" : undefined}
        className="flex h-3.5 w-full overflow-hidden rounded-full gap-0.5 bg-surface-hover select-none"
      >
        {carregandoAlocacao ? (
          <div className="h-full w-full bg-surface-hover motion-safe:animate-pulse" />
        ) : somaAtualBp === 0 ? null : (
          classesExibidas.map((classeNome) => {
            const detalhe = mapaClasses.get(classeNome);
            const atualBp = detalhe?.atualBp ?? 0;
            if (atualBp <= 0) return null;
            const selecionado = classeSelecionada === classeNome;
            const pct = Math.round(atualBp / 100);

            return (
              <div
                key={classeNome}
                data-c={classeNome}
                onClick={() => onSelecionarClasse(selecionado ? null : classeNome)}
                title={`${classeNome}: ${pct}%`}
                style={{ flex: atualBp }}
                className={cn(
                  "h-full cursor-pointer transition-opacity",
                  COR_BG_POR_CLASSE[classeNome],
                  classeSelecionada && !selecionado && "opacity-60 hover:opacity-80",
                )}
              />
            );
          })
        )}
      </div>

      {/* Régua de marcas de meta */}
      {marcas.length > 0 && (
        <div
          aria-hidden="true"
          className="relative h-2 w-full select-none"
        >
          {marcas.map((m) => (
            <span
              key={m.classe}
              data-marca-meta={m.classe}
              className="absolute top-0 h-full w-px bg-fg pointer-events-none"
              style={{ left: `${m.posicaoPct}%` }}
            />
          ))}
        </div>
      )}

      {/* Sem cotação não há proporção: a barra fica vazia e parada, e o texto diz por quê. */}
      {!carregandoAlocacao && !erroAlocacao && somaAtualBp === 0 && (
        <p className="text-xs text-fg-muted">Sem cotação para calcular a alocação.</p>
      )}
      {/* Legenda com bolinhas coloridas e percentuais */}
      <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 text-xs select-none">
        <button
          ref={botaoTodosRef}
          type="button"
          aria-pressed={classeSelecionada === null}
          onClick={() => onSelecionarClasse(null)}
          className="sr-only focus:not-sr-only focus-visible:ring-2 focus-visible:ring-cta/60"
        >
          Todos os ativos
        </button>
        {classesExibidas.map((classeNome) => {
          const detalhe = mapaClasses.get(classeNome);
          const atualBp = detalhe?.atualBp ?? 0;
          const pct = Math.round(atualBp / 100);
          const selecionado = classeSelecionada === classeNome;

          return (
            <button
              key={classeNome}
              type="button"
              aria-pressed={selecionado}
              onClick={() => onSelecionarClasse(selecionado ? null : classeNome)}
              className="flex items-center gap-1.5 cursor-pointer transition-opacity focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta/60 min-h-6 rounded px-1 -mx-1 py-0.5"
            >
              <span
                className={cn(
                  "size-2 shrink-0 rounded-full transition-opacity",
                  COR_BG_POR_CLASSE[classeNome],
                  classeSelecionada && !selecionado && "opacity-60",
                )}
                aria-hidden="true"
              />
              <span className="font-semibold text-fg">{classeNome}</span>
              <span className="font-mono text-fg-muted">{pct}%</span>
            </button>
          );
        })}

        {classeSelecionada && (
          <button
            type="button"
            onClick={() => {
              onSelecionarClasse(null);
              botaoTodosRef.current?.focus();
            }}
            className="ml-2 text-xs text-fg-muted hover:text-fg border border-border/80 rounded px-2 py-0.5 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta/60 min-h-6"
          >
            Ver todas
          </button>
        )}
      </div>

      {/* Formulário de edição de metas */}
      {editandoMetas && classes && (
        <div className="mt-3 rounded-[var(--radius-card)] border border-border p-3">
          <EditarMetasForm
            classes={classes}
            salvando={salvarMetas.isPending}
            erro={erro}
            onLimparErro={limparErroSalvarMetas}
            onSalvar={salvar}
            onCancelar={fecharMetas}
          />
        </div>
      )}
    </section>
  );
});
