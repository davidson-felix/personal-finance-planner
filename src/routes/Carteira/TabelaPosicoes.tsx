import { memo, useCallback, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { cn } from "cn";
import { AuditoriaFonte } from "@/components/AuditoriaFonte";
import { CurrencyCell } from "@/components/currency-cell/CurrencyCell";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import {
  CLASSE_POR_TIPO,
  type ColunaOrdenacaoCarteira,
  type OpcoesOrdenacaoCarteira,
  ordenarPosicoes,
  resumoPatrimonioAlocado,
  retornoPosicaoBp,
  valorPosicaoCentavos,
} from "@/lib/alocacao";
import { COR_BG_POR_CLASSE } from "./BarraAlocacao";
import {
  calcularRetornoBp,
  formatCentavos,
  formatCentavosComSinal,
  formatMoedaCentavos,
  formatPercentualBp,
  formatQuantidadeMicros,
} from "@/lib/format";
import { formatarTempoCotacoes } from "@/lib/cotacoes";
import type { PosicaoComCotacao } from "@/types/domain";
import { usePrivacidade } from "@/hooks/usePrivacidade";

export type AcaoPosicao = (posicao: PosicaoComCotacao) => void;

/** Ativo em dólar com cotação, mas sem PTAX registrada ainda. */
function aguardandoCambio(posicao: PosicaoComCotacao): boolean {
  return posicao.valorAtualCentavos !== null && posicao.valorAtualCentavosBrl === null;
}

/**
 * Memoizada: com `onEditar`/`onVender`/`onAlternar` estáveis e `posicao` preservada
 * por referência pelo structural sharing, abrir uma linha só re-renderiza as duas que mudaram.
 */
function Retorno({
  lucroCentavosBrl,
  custoCentavosBrl,
}: {
  lucroCentavosBrl: number;
  custoCentavosBrl: number | null;
}) {
  const retornoBp = custoCentavosBrl !== null ? calcularRetornoBp(lucroCentavosBrl, custoCentavosBrl) : null;
  const classe =
    retornoBp === null || lucroCentavosBrl === 0
      ? "text-fg-muted"
      : lucroCentavosBrl > 0
        ? "text-positive"
        : "text-negative";

  return (
    <span className={cn("font-mono tabular-nums whitespace-nowrap", classe)}>
      {formatCentavosComSinal(lucroCentavosBrl)}
    </span>
  );
}

const LinhaAtivo = memo(function LinhaAtivo({
  posicao,
  aberto,
  privado: _privado,
  onAlternar,
  onEditar,
  onVender,
  onRemover,
}: {
  posicao: PosicaoComCotacao;
  aberto: boolean;
  privado: boolean;
  onAlternar: (id: string) => void;
  onEditar: AcaoPosicao;
  onVender: AcaoPosicao;
  onRemover?: AcaoPosicao;
}) {
  const valorCentavos = valorPosicaoCentavos(posicao);
  const custoCentavosBrl =
    posicao.valorAtualCentavosBrl !== null && posicao.lucroPrejuizoCentavosBrl !== null
      ? posicao.valorAtualCentavosBrl - posicao.lucroPrejuizoCentavosBrl
      : null;
  const retornoBp = retornoPosicaoBp(posicao);

  const classeAtivo = CLASSE_POR_TIPO[posicao.tipo];
  const corClasse = COR_BG_POR_CLASSE[classeAtivo];

  const tempoCotacao =
    aberto && posicao.cotacaoObtidaEm
      ? formatarTempoCotacoes(posicao.cotacaoObtidaEm).texto.replace("cotações", "cotação")
      : posicao.precoAtualCentavos === null
        ? "sem cotação"
        : "sem data da cotação";

  const botaoTickerRef = useRef<HTMLButtonElement | null>(null);

  const tratarKeyDown = useCallback(
    (e: ReactKeyboardEvent<HTMLTableRowElement>) => {
      if (!aberto) return;
      if (e.nativeEvent.isComposing || e.keyCode === 229 || e.repeat) return;
      if (e.key !== "Escape") return;
      if (e.defaultPrevented) return;
      if (!e.currentTarget.contains(e.target as Node)) return;
      e.preventDefault();
      e.stopPropagation();
      onAlternar(posicao.id);
      botaoTickerRef.current?.focus();
    },
    [aberto, onAlternar, posicao.id]
  );

  return (
    <>
      <TableRow
        className={cn(
          "group border-border cursor-pointer hover:bg-surface-hover/60 select-none",
          aberto && "bg-surface-hover/40"
        )}
        onClick={() => onAlternar(posicao.id)}
        onKeyDown={aberto ? tratarKeyDown : undefined}
      >
        <TableCell>
          <div className="flex items-center gap-2">
            <span className={cn("size-2 shrink-0 rounded-full", corClasse)} aria-hidden="true" />
            <button
              ref={botaoTickerRef}
              type="button"
              aria-expanded={aberto}
              aria-controls={`detalhe-${posicao.id}`}
              aria-label={posicao.ticker + (posicao.controladoB3 ? ", B3" : "")}
              onClick={(e) => {
                e.stopPropagation();
                onAlternar(posicao.id);
              }}
              className="font-mono text-fg font-medium text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-cta/60 min-h-6 rounded py-0.5 px-1 -mx-1"
            >
              {posicao.ticker}
            </button>
            {posicao.controladoB3 && (
              <span className="text-xs text-fg-muted">(B3)</span>
            )}
            {posicao.tickerGlobal && (
              <span className="text-xs text-fg-muted">{posicao.tickerGlobal}</span>
            )}
          </div>
        </TableCell>

        <TableCell className="text-right font-mono tabular-nums text-fg">
          {aguardandoCambio(posicao) ? (
            <span className="text-xs text-warning" title="Atualize as cotações para trazer o dólar do dia">
              sem câmbio
            </span>
          ) : valorCentavos === null ? (
            <>
              <span className="text-fg-muted" aria-hidden="true">—</span>
              <span className="sr-only">sem cotação</span>
            </>
          ) : (
            <CurrencyCell centavos={valorCentavos} />
          )}
        </TableCell>

        <TableCell className="text-right font-mono tabular-nums">
          {retornoBp === null ? (
            <>
              <span className="text-fg-muted font-mono" aria-hidden="true">—</span>
              <span className="sr-only">sem retorno</span>
            </>
          ) : (
            <span
              className={cn(
                "tabular-nums whitespace-nowrap",
                retornoBp > 0 ? "text-positive" : retornoBp < 0 ? "text-negative" : "text-fg-muted"
              )}
            >
              {formatPercentualBp(retornoBp, 1, { comSinal: true })}
            </span>
          )}
        </TableCell>
      </TableRow>

      {aberto && (
        <TableRow
          id={`detalhe-${posicao.id}`}
          className="border-border bg-transparent hover:bg-transparent"
          onKeyDown={tratarKeyDown}
        >
          <TableCell colSpan={3} className="py-1 px-2">
            <div className="rounded-[var(--radius-card)] border border-border/80 bg-surface/50 p-3 text-sm font-mono text-fg-muted">
              <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
                <span>Qtd {formatQuantidadeMicros(posicao.quantidadeMicros)}</span>
                <span aria-hidden="true">·</span>
                <span>Preço médio</span>
                <span>{formatMoedaCentavos(posicao.precoMedioCentavos, posicao.moeda)}</span>
                <span aria-hidden="true">·</span>
                <span>Atual</span> {posicao.precoAtualCentavos !== null ? (
                  <span>{formatMoedaCentavos(posicao.precoAtualCentavos, posicao.moeda)}</span>
                ) : (
                  <>
                    <span className="text-fg-muted font-mono" aria-hidden="true">—</span>
                    <span className="sr-only">sem cotação</span>
                  </>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 mt-1">
                <span>Líquido</span>
                {valorCentavos === null ? (
                  <span>
                    <span aria-hidden="true">—</span>
                    <span className="sr-only">sem valor</span>
                  </span>
                ) : (
                  <span>{formatCentavos(valorCentavos)}</span>
                )}
                {posicao.lucroPrejuizoCentavosBrl !== null && custoCentavosBrl !== null && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>Lucro</span>
                    <Retorno
                      lucroCentavosBrl={posicao.lucroPrejuizoCentavosBrl}
                      custoCentavosBrl={custoCentavosBrl}
                    />
                  </>
                )}
                <span aria-hidden="true">·</span>
                {/* Sem preço, o traço de «Atual» já anuncia «sem cotação» ao leitor de tela. */}
                <span aria-hidden={posicao.precoAtualCentavos === null && !posicao.cotacaoObtidaEm ? true : undefined}>
                  {tempoCotacao}
                </span>
                {posicao.cotacaoFonteNome && (
                  <AuditoriaFonte
                    fonteNome={posicao.cotacaoFonteNome}
                    fonteUrl={posicao.cotacaoFonteUrl}
                    obtidoEm={posicao.cotacaoObtidaEm}
                    label={`cotação de ${posicao.ticker}`}
                  />
                )}
              </div>
              <div className="flex items-center gap-2 mt-2.5">
                <Button
                  variant="outline"
                  size="xs"
                  className={cn("h-8 px-3 text-xs border-border/80", posicao.controladoB3 && "cursor-not-allowed opacity-50")}
                  onClick={() => !posicao.controladoB3 && onEditar(posicao)}
                  aria-disabled={posicao.controladoB3 || undefined}
                  aria-label={`Editar ${posicao.ticker}`}
                  aria-describedby={posicao.controladoB3 ? `b3-aviso-${posicao.id}` : undefined}
                >
                  Editar
                </Button>
                <Button
                  variant="outline"
                  size="xs"
                  className={cn("h-8 px-3 text-xs border-border/80", posicao.controladoB3 && "cursor-not-allowed opacity-50")}
                  onClick={() => !posicao.controladoB3 && onVender(posicao)}
                  aria-disabled={posicao.controladoB3 || undefined}
                  aria-label={`Vender ${posicao.ticker}`}
                  aria-describedby={posicao.controladoB3 ? `b3-aviso-${posicao.id}` : undefined}
                >
                  Vender
                </Button>
                {!posicao.controladoB3 && onRemover && (
                  <Button
                    variant="outline"
                    size="xs"
                    className="h-8 px-3 text-xs border-border/80 text-negative hover:text-negative"
                    onClick={() => onRemover(posicao)}
                    aria-label={`Remover ${posicao.ticker}`}
                  >
                    Remover
                  </Button>
                )}
                {posicao.controladoB3 && (
                  <span id={`b3-aviso-${posicao.id}`} className="text-xs text-fg-muted ml-2">
                    Controlado pela B3: ajuste pela importação
                  </span>
                )}
              </div>
            </div>
          </TableCell>
        </TableRow>
      )}
    </>
  );
});

export interface TabelaPosicoesProps {
  posicoes: PosicaoComCotacao[];
  /** Rodapé com o total e o retorno da classe filtrada. */
  mostrarTotal: boolean;
  nomeAba?: string;
  busca?: string;
  onLimparBusca?: () => void;
  onAdicionar?: () => void;
  onEditar: AcaoPosicao;
  onVender: AcaoPosicao;
  onRemover?: AcaoPosicao;
}

// Tabela responsiva com token @max-tabela:
export const TabelaPosicoes = memo(function TabelaPosicoes({
  posicoes,
  mostrarTotal,
  nomeAba,
  busca,
  onLimparBusca,
  onAdicionar,
  onEditar,
  onVender,
  onRemover,
}: TabelaPosicoesProps) {
  const privado = usePrivacidade();
  const [abertoId, setAbertoId] = useState<string | null>(null);
  const [ordenacao, setOrdenacao] = useState<OpcoesOrdenacaoCarteira>({
    coluna: "valor",
    direcao: "desc",
  });

  const handleAlternar = useCallback((id: string) => {
    setAbertoId((atual) => (atual === id ? null : id));
  }, []);

  const handleOrdenar = useCallback((coluna: ColunaOrdenacaoCarteira) => {
    setOrdenacao((atual) => {
      if (atual.coluna === coluna) {
        return {
          coluna,
          direcao: atual.direcao === "asc" ? "desc" : "asc",
        };
      }
      return {
        coluna,
        direcao: coluna === "ativo" ? "asc" : "desc",
      };
    });
  }, []);

  const posicoesOrdenadas = useMemo(
    () => (posicoes.length <= 1 ? posicoes : ordenarPosicoes(posicoes, ordenacao)),
    [posicoes, ordenacao],
  );
  const resumo = useMemo(
    () => (mostrarTotal ? resumoPatrimonioAlocado(posicoes) : null),
    [mostrarTotal, posicoes],
  );

  if (posicoes.length === 0) {
    if (busca && busca.trim() !== "") {
      return (
        <div className="flex items-center gap-2 py-6 text-sm text-fg-muted">
          <span>{`Nenhum ativo com «${busca}» em ${nomeAba ?? "esta categoria"}.`}</span>
          {onLimparBusca && (
            <Button variant="ghost" size="sm" onClick={onLimparBusca}>
              Limpar busca
            </Button>
          )}
        </div>
      );
    }
    return (
      <div className="flex items-center gap-2 py-6 text-sm text-fg-muted">
        <span>Sem ativos em {nomeAba ?? "esta categoria"}.</span>
        {onAdicionar && (
          <Button variant="ghost" size="sm" onClick={onAdicionar}>
            Adicionar ativo
          </Button>
        )}
      </div>
    );
  }

  const retornoTotalBp =
    resumo && (resumo.totalCentavos > 0 || resumo.custoTotalCentavos > 0)
      ? calcularRetornoBp(resumo.lucroCentavosBrl, resumo.custoTotalCentavos)
      : null;

  return (
    <Table>
      <TableHeader>
        <TableRow className="border-border">
          <TableHead
            scope="col"
            className="text-fg-muted"
            aria-sort={ordenacao.coluna === "ativo" ? (ordenacao.direcao === "asc" ? "ascending" : "descending") : undefined}
          >
            <button
              type="button"
              onClick={() => handleOrdenar("ativo")}
              className={cn(
                "group/col inline-flex items-center gap-1 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded py-0.5 px-1 -mx-1 text-fg-muted hover:text-fg",
                ordenacao.coluna === "ativo" && "text-fg font-medium"
              )}
            >
              <span>Ativo</span>
              <span
                aria-hidden="true"
                className={cn(
                  "text-xs transition-opacity",
                  ordenacao.coluna === "ativo"
                    ? "opacity-100"
                    : "opacity-0 group-hover/col:opacity-100 group-focus-visible/col:opacity-100"
                )}
              >
                {ordenacao.coluna === "ativo" ? (ordenacao.direcao === "asc" ? "▲" : "▼") : "▲"}
              </span>
            </button>
          </TableHead>
          <TableHead
            scope="col"
            className="text-right text-fg-muted"
            aria-sort={ordenacao.coluna === "valor" ? (ordenacao.direcao === "asc" ? "ascending" : "descending") : undefined}
          >
            <button
              type="button"
              onClick={() => handleOrdenar("valor")}
              className={cn(
                "group/col inline-flex items-center justify-end gap-1 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded py-0.5 px-1 -mx-1 text-fg-muted hover:text-fg ml-auto",
                ordenacao.coluna === "valor" && "text-fg font-medium"
              )}
            >
              <span>Valor</span>
              <span
                aria-hidden="true"
                className={cn(
                  "text-xs transition-opacity",
                  ordenacao.coluna === "valor"
                    ? "opacity-100"
                    : "opacity-0 group-hover/col:opacity-100 group-focus-visible/col:opacity-100"
                )}
              >
                {ordenacao.coluna === "valor" ? (ordenacao.direcao === "asc" ? "▲" : "▼") : "▼"}
              </span>
            </button>
          </TableHead>
          <TableHead
            scope="col"
            className="text-right text-fg-muted"
            aria-sort={ordenacao.coluna === "retorno" ? (ordenacao.direcao === "asc" ? "ascending" : "descending") : undefined}
          >
            <button
              type="button"
              onClick={() => handleOrdenar("retorno")}
              className={cn(
                "group/col inline-flex items-center justify-end gap-1 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded py-0.5 px-1 -mx-1 text-fg-muted hover:text-fg ml-auto",
                ordenacao.coluna === "retorno" && "text-fg font-medium"
              )}
            >
              <span>Retorno</span>
              <span
                aria-hidden="true"
                className={cn(
                  "text-xs transition-opacity",
                  ordenacao.coluna === "retorno"
                    ? "opacity-100"
                    : "opacity-0 group-hover/col:opacity-100 group-focus-visible/col:opacity-100"
                )}
              >
                {ordenacao.coluna === "retorno" ? (ordenacao.direcao === "asc" ? "▲" : "▼") : "▼"}
              </span>
            </button>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {posicoesOrdenadas.map((p) => (
          <LinhaAtivo
            key={p.id}
            posicao={p}
            aberto={abertoId === p.id}
            privado={privado}
            onAlternar={handleAlternar}
            onEditar={onEditar}
            onVender={onVender}
            onRemover={onRemover}
          />
        ))}
      </TableBody>
      {mostrarTotal && resumo && (
        <tfoot className="border-t border-border font-medium">
          <tr>
            <th scope="row" className="p-2 text-left align-middle font-medium text-fg">
              Total
            </th>
            <TableCell className="text-right">
              <div className="flex flex-col items-end">
                <CurrencyCell centavos={resumo.liquidoCentavos} />
                {resumo.semValor > 0 && (
                  <span className="font-mono text-xs tabular-nums text-warning">
                    ({[
                      resumo.semCotacao > 0 && `${resumo.semCotacao} sem cotação`,
                      resumo.semCambio > 0 && `${resumo.semCambio} sem câmbio`,
                    ]
                      .filter(Boolean)
                      .join(" · ")})
                  </span>
                )}
              </div>
            </TableCell>
            <TableCell className="text-right">
              {retornoTotalBp !== null ? (
                <span
                  className={cn(
                    "font-mono tabular-nums whitespace-nowrap",
                    retornoTotalBp > 0
                      ? "text-positive"
                      : retornoTotalBp < 0
                        ? "text-negative"
                        : "text-fg-muted"
                  )}
                >
                  {formatPercentualBp(retornoTotalBp, 1, { comSinal: true })}
                </span>
              ) : (
                <>
                  <span className="text-fg-muted font-mono" aria-hidden="true">—</span>
                  <span className="sr-only">sem retorno</span>
                </>
              )}
            </TableCell>
          </tr>
        </tfoot>
      )}
    </Table>
  );
});
