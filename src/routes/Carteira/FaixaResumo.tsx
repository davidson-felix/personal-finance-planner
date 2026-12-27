import { memo } from "react";
import { useNavigate } from "react-router-dom";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { formatCentavos, formatPercentualBp, MESES_LABEL } from "@/lib/format";
import { usePrivacidade } from "@/hooks/usePrivacidade";
import type { SugestaoAporteResultado, TipoAtivo } from "@/types/domain";
import { tipoPadraoDaClasse } from "@/lib/alocacao";
/** As parcelas que formaram a sobra do mês: sobra = receita − contas − já aportado. */
export interface ContaDaSobra {
  /** Sigla do mês («NOV»), o mesmo da Visão Geral. */
  mes: string | undefined;
  receitaCentavos: number | null;
  contasCentavos: number;
  saldoNaContaCentavos?: number | null;
  rotuloBaseReceita?: string | null;
  aportadoCentavos: number | null;
  erroAportado: boolean;
  /** Ativos em dólar com aporte no mês que ficaram fora do «já aportado» por falta de câmbio. */
  aportesSemCambio?: number;
}

interface BlocoErroSobraProps {
  mensagem: string;
  onTentarDeNovo?: () => void;
  tentandoDeNovo?: boolean;
}

function BlocoErroSobra({ mensagem, onTentarDeNovo, tentandoDeNovo = false }: BlocoErroSobraProps) {
  return (
    <div className="flex flex-col gap-2">
      <p className="text-sm text-negative" role="alert">
        {mensagem}
      </p>
      {onTentarDeNovo && (
        <Button
          variant="ghost"
          size="sm"
          className="w-fit"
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
  );
}

export interface FaixaResumoProps {
  totalCentavos: number;
  liquidoCentavos: number | null;
  lucroCentavosBrl: number;
  retornoBp: number | null;
  carregandoPatrimonio: boolean;
  semCotacao?: number;

  capacidadeAporteCentavos: number | null;
  sugestao: SugestaoAporteResultado | undefined;
  carregandoAporte: boolean;
  erroAporte?: boolean;
  onRegistrarAporte: (tipoSugerido: TipoAtivo) => void;
  onTentarDeNovoAporte?: () => void;
  tentandoDeNovoAporte?: boolean;
  contaDaSobra?: ContaDaSobra;
}

export const FaixaResumo = memo(function FaixaResumo({
  totalCentavos,
  liquidoCentavos,
  lucroCentavosBrl,
  retornoBp,
  carregandoPatrimonio,
  semCotacao,

  capacidadeAporteCentavos,
  sugestao,
  carregandoAporte,
  erroAporte = false,
  onRegistrarAporte,
  onTentarDeNovoAporte,
  tentandoDeNovoAporte = false,
  contaDaSobra,
}: FaixaResumoProps) {
  usePrivacidade();
  const navigate = useNavigate();

  const valorLiquido = liquidoCentavos ?? totalCentavos;
  const temDiferenca =
    liquidoCentavos !== null &&
    liquidoCentavos !== totalCentavos;
  const detalheSr = temDiferenca
    ? `bruto ${formatCentavos(totalCentavos)}, IR e custódia ${formatCentavos(totalCentavos - liquidoCentavos)}`
    : undefined;

  const classePrioritaria = sugestao?.classePrioritaria ?? null;
  const valorSugerido = sugestao?.valorSugeridoCentavos ?? null;
  const temSugestao =
    classePrioritaria !== null && valorSugerido !== null && valorSugerido > 0;
  const classeSugerida = temSugestao ? classePrioritaria : null;

  const nomeMes = contaDaSobra?.mes
    ? (MESES_LABEL[contaDaSobra.mes.toUpperCase()] ?? contaDaSobra.mes)
    : null;
  const semCambio = contaDaSobra?.aportesSemCambio ?? 0;
  const saldoFinal = contaDaSobra?.saldoNaContaCentavos ?? null;
  const rotuloBaseReceita = contaDaSobra?.rotuloBaseReceita;

  return (
    <div className="@container">
      <div className="rounded-[var(--radius-card)] border border-border p-3 flex flex-col @2xl:flex-row gap-4 @2xl:gap-0">
        {/* Metade esquerda: Quanto tenho */}
        <div
          className="flex-1 flex flex-col gap-2"
          aria-busy={carregandoPatrimonio ? "true" : undefined}
        >
          <span className="text-xs uppercase tracking-wider text-fg-muted">
            Quanto tenho
          </span>
          {carregandoPatrimonio ? (
            <div className="flex flex-col gap-1">
              <span className="sr-only">Carregando…</span>
              <span className="font-mono text-3xl font-semibold tabular-nums text-fg-subtle">—</span>
              <span className="font-mono text-sm tabular-nums text-fg-subtle">—</span>
            </div>
          ) : (
            <div className="flex flex-col gap-1">
              <div>
                <span
                  className={cn(
                    "font-mono text-3xl font-semibold tabular-nums",
                    saldoFinal === null
                      ? "text-fg-subtle"
                      : saldoFinal < 0
                        ? "text-negative"
                        : "text-fg",
                  )}
                >
                  {saldoFinal === null ? "—" : formatCentavos(saldoFinal)}
                </span>
              </div>
              {saldoFinal !== null ? (
                <span className="font-mono text-xs text-fg-muted">
                  na conta agora{rotuloBaseReceita ? ` · receita ${rotuloBaseReceita}` : ""}
                </span>
              ) : !carregandoAporte && !contaDaSobra?.erroAportado ? (
                <p className="text-xs text-fg-muted">
                  Configure a receita em{" "}
                  <button
                    type="button"
                    onClick={() => navigate("/orcamentos")}
                    className="cursor-pointer text-cta underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta/60 rounded-xs"
                  >
                    Orçamentos
                  </button>{" "}
                  para ver o saldo.
                </p>
              ) : null}
              <div className="flex flex-wrap items-baseline gap-1.5 pt-1 text-xs text-fg-muted">
                <span>Investido:</span>
                <span className="font-mono font-medium tabular-nums text-fg" title={detalheSr}>
                  {formatCentavos(valorLiquido)}
                </span>
                {detalheSr && <span className="sr-only">{detalheSr}</span>}
                {retornoBp === null ? (
                  semCotacao === undefined || semCotacao > 0 ? (
                    <span className="font-mono tabular-nums text-fg-muted">Sem cotação</span>
                  ) : (
                    <span className="font-mono tabular-nums text-fg-muted" aria-hidden="true">
                      —
                    </span>
                  )
                ) : (
                  <span
                    className={cn(
                      "font-mono tabular-nums",
                      lucroCentavosBrl > 0
                        ? "text-positive"
                        : lucroCentavosBrl < 0
                          ? "text-negative"
                          : "text-fg-muted",
                    )}
                  >
                    {formatPercentualBp(retornoBp, 1, { comSinal: true })} no total
                  </span>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Metade direita: Sobra do mês */}
        <div
          className="flex-1 flex flex-col gap-2 border-t border-border pt-3 @2xl:border-t-0 @2xl:border-l @2xl:border-border @2xl:pl-5 @2xl:pt-0"
          aria-busy={carregandoAporte ? "true" : undefined}
        >
          <span className="text-xs uppercase tracking-wider text-fg-muted">
            Sobra do mês
          </span>
          {carregandoAporte ? (
            <div className="flex flex-col gap-1">
              <span className="sr-only">Carregando…</span>
              <span className="font-mono text-2xl font-semibold tabular-nums text-fg-subtle">—</span>
            </div>
          ) : contaDaSobra?.erroAportado ? (
            <BlocoErroSobra
              mensagem="Não foi possível ler o que já foi aportado neste mês."
              onTentarDeNovo={onTentarDeNovoAporte}
              tentandoDeNovo={tentandoDeNovoAporte}
            />
          ) : erroAporte ? (
            <BlocoErroSobra
              mensagem="Não foi possível calcular o aporte."
              onTentarDeNovo={onTentarDeNovoAporte}
              tentandoDeNovo={tentandoDeNovoAporte}
            />
          ) : capacidadeAporteCentavos === null ? (
            <p className="text-sm text-fg-muted">
              Defina a receita em{" "}
              <button
                type="button"
                onClick={() => navigate("/orcamentos")}
                className="cursor-pointer text-cta underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta/60 rounded-xs"
              >
                Orçamentos
              </button>{" "}
              para ver a sobra.
            </p>
          ) : (
            <div className="flex flex-col gap-2">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <span
                  className={cn(
                    "font-mono text-2xl font-semibold tabular-nums",
                    capacidadeAporteCentavos < 0 ? "text-negative" : "text-fg",
                  )}
                >
                  {formatCentavos(capacidadeAporteCentavos)}
                </span>
                {capacidadeAporteCentavos > 0 && (
                  <Button
                    variant="cta"
                    size="sm"
                    className="cursor-pointer focus-visible:ring-2 focus-visible:ring-cta/60"
                    onClick={() =>
                      onRegistrarAporte(
                        classeSugerida !== null
                          ? tipoPadraoDaClasse(classeSugerida)
                          : "acao",
                      )
                    }
                  >
                    {classeSugerida !== null
                      ? `Registrar aporte em ${classeSugerida}`
                      : "Registrar aporte"}
                  </Button>
                )}
              </div>
              {contaDaSobra && (
                <div className="flex flex-col gap-0.5 font-mono text-xs text-fg-muted">
                  <p>
                    {nomeMes ? `${nomeMes} · ` : ""}receita {formatCentavos(contaDaSobra.receitaCentavos ?? 0)}
                  </p>
                  <p>− contas {formatCentavos(contaDaSobra.contasCentavos)}</p>
                  <p>− já aportado {formatCentavos(contaDaSobra.aportadoCentavos ?? 0)}</p>
                  {semCambio > 0 && (
                    <p className="text-xs text-warning font-sans" role="status">
                      {semCambio === 1
                        ? "1 ativo em dólar com aporte no mês ficou fora da conta: falta o câmbio. Atualize as cotações."
                        : `${semCambio} ativos em dólar com aporte no mês ficaram fora da conta: falta o câmbio. Atualize as cotações.`}
                    </p>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
});
