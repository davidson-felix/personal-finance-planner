import React, { memo } from "react";
import { Check, TriangleAlert } from "lucide-react";
import { ehAnulada, estaPaga, resumirMes } from "@/lib/contas";
import { formatCentavos } from "@/lib/format";
import type { ContaSaida } from "@/types/domain";
import { usePrivacidade } from "@/hooks/usePrivacidade";

interface ResumoMesProps {
  contas: ContaSaida[];
  hoje: Date;
  /** Nome do mês da tela, em minúsculas («outubro»). */
  mesRotulo: string;
}

export const ResumoMes = memo(function ResumoMes({ contas, hoje, mesRotulo }: ResumoMesProps) {
  usePrivacidade();
  const resumo = resumirMes(contas, hoje);
  const ativas = contas.filter((c) => !ehAnulada(c));
  const anuladas = contas.length - ativas.length;
  const pagas = ativas.filter(estaPaga).length;
  const tudoPago =
    ativas.length > 0 &&
    pagas === ativas.length &&
    resumo.aPagar === 0 &&
    resumo.semValor === 0;

  // Mês quitado: a pergunta deixa de ser "quanto falta?" e vira "quanto foi?".
  // O número continua sendo o herói; o verde fica só no ✓ do rótulo.
  const partesSecundarias: React.ReactNode[] = [];
  if (tudoPago) {
    const n = ativas.length;
    partesSecundarias.push(
      <span key="quitadas">
        {n} {n === 1 ? "conta quitada" : "contas quitadas"}
      </span>,
    );
  } else {
    partesSecundarias.push(
      <span key="pagas">
        {pagas} de {ativas.length} {ativas.length === 1 ? "paga" : "pagas"}
      </span>,
    );
  }
  if (anuladas > 0) {
    partesSecundarias.push(
      <span key="anuladas">
        {anuladas} {anuladas === 1 ? "cancelada" : "canceladas"}
      </span>,
    );
  }
  if (resumo.vencidas > 0) {
    partesSecundarias.push(
      <span key="vencidas" className="text-negative">
        {resumo.vencidas} {resumo.vencidas === 1 ? "vencida" : "vencidas"}
      </span>,
    );
  }
  if (resumo.emBreve > 0) {
    partesSecundarias.push(
      <span key="em-breve">
        {resumo.emBreve} em breve
      </span>,
    );
  }
  if (resumo.semValor > 0) {
    partesSecundarias.push(
      <span key="sem-valor" className="inline-flex items-center gap-1 text-warning">
        <TriangleAlert className="size-3.5" aria-hidden />
        {resumo.semValor} sem valor
      </span>,
    );
  }
  if (!tudoPago && resumo.total > 0) {
    partesSecundarias.push(
      <span key="pago">
        pago {formatCentavos(resumo.pago)} de {formatCentavos(resumo.total)}
      </span>,
    );
  }

  return (
    <div>
      <div className="flex items-center gap-1.5 text-xs font-medium uppercase tracking-wider text-fg-muted">
        {tudoPago ? `Pago em ${mesRotulo}` : `Falta pagar em ${mesRotulo}`}
        {tudoPago && <Check className="size-3.5 text-positive" role="img" aria-label="mês quitado" />}
      </div>
      <div className="mt-1 flex flex-wrap items-baseline gap-x-4 gap-y-1">
        <div className="font-mono text-4xl font-semibold tabular-nums tracking-tight text-fg">
          {formatCentavos(tudoPago ? resumo.pago : resumo.aPagar)}
        </div>
        {partesSecundarias.length > 0 && (
          <div className="flex flex-wrap items-center text-sm text-fg-muted">
            {partesSecundarias.map((parte, i) => (
              <span key={i} className="inline-flex items-center">
                {i > 0 && (
                  <span className="mx-1.5 text-fg-muted" aria-hidden="true">
                    ·
                  </span>
                )}
                {parte}
              </span>
            ))}
          </div>
        )}
      </div>
    </div>
  );
});
