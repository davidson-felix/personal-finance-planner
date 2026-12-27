import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { Calendar, ChevronLeft, ChevronRight } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import {
  converterMesParaNumero,
  numeroParaSigla,
  obterGradeMeses,
  obterHojePeriodo,
  trocarAno,
  type ItemGradeMes,
} from "./gradeMeses";

export interface PeriodoValor {
  ano: string;
  mes?: string;
}

export interface SeletorPeriodoCapsulaProps {
  modo?: "mes" | "ano";
  valor: PeriodoValor | string;
  mesesDisponiveis?: string[] | ((ano: number, mes: number | string) => boolean);
  mesDisponivel?: (ano: number, mes: number | string) => boolean;
  anosDisponiveis?: string[];
  vizinhoAnterior?: { ano: string | undefined; mes: string } | undefined;
  vizinhoSeguinte?: { ano: string | undefined; mes: string } | undefined;
  onEscolher: (alvo: PeriodoValor) => void;
  onPrefetch?: (alvo: { ano: string | undefined; mes: string } | undefined) => void;
  hoje?: Date;
  className?: string;
}

function normalizarValor(v: PeriodoValor | string): PeriodoValor {
  if (typeof v === "string") {
    if (v.includes("-")) {
      const [ano, mes] = v.split("-");
      return { ano, mes };
    }
    return { ano: v };
  }
  return v;
}

export const SeletorPeriodoCapsula = memo(function SeletorPeriodoCapsula({
  modo = "mes",
  valor,
  mesesDisponiveis,
  mesDisponivel,
  anosDisponiveis,
  vizinhoAnterior,
  vizinhoSeguinte,
  onEscolher,
  onPrefetch,
  hoje = new Date(),
  className,
}: SeletorPeriodoCapsulaProps) {
  const [aberto, setAberto] = useState(false);
  const parsedValor = useMemo(() => normalizarValor(valor), [valor]);
  const anoAtual = useMemo(() => parseInt(parsedValor.ano, 10) || hoje.getFullYear(), [parsedValor.ano, hoje]);
  const [anoExibido, setAnoExibido] = useState(anoAtual);

  const rotuloTriggerRef = useRef<HTMLButtonElement | null>(null);
  const mesesRefs = useRef<(HTMLButtonElement | null)[]>([]);

  useEffect(() => {
    setAnoExibido(anoAtual);
  }, [anoAtual]);

  const mesAtualSigla = parsedValor.mes ? numeroParaSigla(converterMesParaNumero(parsedValor.mes)) : "jan";
  const indiceMesAtual = converterMesParaNumero(mesAtualSigla) - 1;

  const grade = useMemo(
    () =>
      obterGradeMeses({
        ano: anoExibido,
        mesSelecionado: anoExibido === anoAtual ? mesAtualSigla : undefined,
        mesesDisponiveis:
          Array.isArray(mesesDisponiveis) &&
          !mesesDisponiveis.some((m) => m.includes("-") || m.includes("/"))
            ? anoExibido === anoAtual
              ? mesesDisponiveis
              : anosDisponiveis && !anosDisponiveis.includes(String(anoExibido))
                ? []
                : undefined
            : mesesDisponiveis,
        mesDisponivel,
        hoje,
      }),
    [anoExibido, anoAtual, mesAtualSigla, mesesDisponiveis, mesDisponivel, anosDisponiveis, hoje],
  );

  // Foco inicial na grade ao abrir
  useEffect(() => {
    if (aberto && modo === "mes") {
      const idxFoco = indiceMesAtual >= 0 && indiceMesAtual < 12 ? indiceMesAtual : 0;
      requestAnimationFrame(() => {
        mesesRefs.current[idxFoco]?.focus();
      });
    }
  }, [aberto, modo, indiceMesAtual]);

  const fecharGrade = useCallback(() => {
    setAberto(false);
    rotuloTriggerRef.current?.focus();
  }, []);

  const escolherMes = useCallback(
    (item: ItemGradeMes) => {
      if (!item.disponivel) return;
      let mesFinal: string = item.sigla;
      if (Array.isArray(mesesDisponiveis)) {
        const mesOriginal = mesesDisponiveis.find((m) => {
          if (m.includes("-") || m.includes("/")) {
            const [a, mesStr] = m.split(/[-/]/);
            return parseInt(a, 10) === anoExibido && converterMesParaNumero(mesStr) === item.numero;
          }
          return converterMesParaNumero(m) === item.numero;
        });
        if (mesOriginal) {
          if (mesOriginal.includes("-") || mesOriginal.includes("/")) {
            mesFinal = mesOriginal.split(/[-/]/)[1];
          } else {
            mesFinal = mesOriginal;
          }
        } else if (parsedValor.mes && parsedValor.mes === parsedValor.mes.toUpperCase()) {
          mesFinal = item.chave;
        }
      } else if (parsedValor.mes && parsedValor.mes === parsedValor.mes.toUpperCase()) {
        mesFinal = item.chave;
      }
      onEscolher({ ano: String(anoExibido), mes: mesFinal });
      fecharGrade();
    },
    [anoExibido, mesesDisponiveis, parsedValor.mes, onEscolher, fecharGrade],
  );

  const irParaHojeHandler = useCallback(() => {
    const periodoHoje = obterHojePeriodo(hoje);
    let mesFinal: string = periodoHoje.mes;
    if (Array.isArray(mesesDisponiveis)) {
      const mesOriginal = mesesDisponiveis.find((m) => {
        if (m.includes("-") || m.includes("/")) {
          const [a, mesStr] = m.split(/[-/]/);
          return parseInt(a, 10) === parseInt(periodoHoje.ano, 10) && converterMesParaNumero(mesStr) === periodoHoje.mesNumero;
        }
        return converterMesParaNumero(m) === periodoHoje.mesNumero;
      });
      if (mesOriginal) {
        if (mesOriginal.includes("-") || mesOriginal.includes("/")) {
          mesFinal = mesOriginal.split(/[-/]/)[1];
        } else {
          mesFinal = mesOriginal;
        }
      } else if (parsedValor.mes && parsedValor.mes === parsedValor.mes.toUpperCase()) {
        mesFinal = periodoHoje.mes.toUpperCase();
      }
    } else if (parsedValor.mes && parsedValor.mes === parsedValor.mes.toUpperCase()) {
      mesFinal = periodoHoje.mes.toUpperCase();
    }
    onEscolher({ ano: periodoHoje.ano, mes: mesFinal });
    fecharGrade();
  }, [hoje, mesesDisponiveis, parsedValor.mes, onEscolher, fecharGrade]);

  const handleKeyDownGrade = useCallback(
    (evento: KeyboardEvent<HTMLButtonElement>, indice: number) => {
      if (evento.key === "Escape") {
        evento.preventDefault();
        evento.stopPropagation();
        fecharGrade();
        return;
      }

      if (evento.key === "PageUp") {
        evento.preventDefault();
        setAnoExibido((prev) => trocarAno(prev, -1));
        return;
      }

      if (evento.key === "PageDown") {
        evento.preventDefault();
        setAnoExibido((prev) => trocarAno(prev, 1));
        return;
      }

      let proximoIndice: number | null = null;
      if (evento.key === "ArrowLeft") proximoIndice = (indice + 11) % 12;
      else if (evento.key === "ArrowRight") proximoIndice = (indice + 1) % 12;
      else if (evento.key === "ArrowUp") proximoIndice = (indice + 8) % 12;
      else if (evento.key === "ArrowDown") proximoIndice = (indice + 4) % 12;

      if (proximoIndice !== null) {
        evento.preventDefault();
        mesesRefs.current[proximoIndice]?.focus();
      }
    },
    [fecharGrade],
  );

  // Navegação rápida da cápsula
  const anosOrdenados = useMemo(
    () => (anosDisponiveis && anosDisponiveis.length > 0 ? [...anosDisponiveis].sort() : null),
    [anosDisponiveis],
  );
  const idxAno = anosOrdenados ? anosOrdenados.indexOf(parsedValor.ano) : -1;
  const temAnoAnterior = anosOrdenados !== null && idxAno > 0;
  const temAnoSeguinte = anosOrdenados !== null && idxAno >= 0 && idxAno < anosOrdenados.length - 1;

  const temAnterior = Boolean(vizinhoAnterior);
  const temSeguinte = Boolean(vizinhoSeguinte);

  const podeVoltar = modo === "mes" ? temAnterior : (anosOrdenados ? temAnoAnterior : true);
  const podeAvancar = modo === "mes" ? temSeguinte : (anosOrdenados ? temAnoSeguinte : true);

  const acaoAnterior = () => {
    if (!podeVoltar) return;
    if (modo === "mes") {
      if (vizinhoAnterior) onEscolher({ ano: vizinhoAnterior.ano ?? String(anoAtual), mes: vizinhoAnterior.mes });
    } else {
      const proximoAno =
        anosOrdenados && idxAno > 0
          ? anosOrdenados[idxAno - 1]
          : String(parseInt(parsedValor.ano, 10) - 1);
      onEscolher({ ano: proximoAno });
    }
  };

  const acaoSeguinte = () => {
    if (!podeAvancar) return;
    if (modo === "mes") {
      if (vizinhoSeguinte) onEscolher({ ano: vizinhoSeguinte.ano ?? String(anoAtual), mes: vizinhoSeguinte.mes });
    } else {
      const proximoAno =
        anosOrdenados && idxAno >= 0 && idxAno < anosOrdenados.length - 1
          ? anosOrdenados[idxAno + 1]
          : String(parseInt(parsedValor.ano, 10) + 1);
      onEscolher({ ano: proximoAno });
    }
  };

  const textoRotulo =
    modo === "mes" ? `${mesAtualSigla} ${parsedValor.ano}` : parsedValor.ano;

  return (
    <div
      className={cn(
        "inline-flex items-center gap-2 rounded-full border border-border bg-bg-elevated px-2 py-0.5 text-sm font-medium text-fg shadow-xs",
        className,
      )}
    >
      <button
        type="button"
        aria-label={modo === "mes" ? "Mês anterior" : "Ano anterior"}
        title={modo === "mes" ? "Mês anterior" : "Ano anterior"}
        aria-disabled={!podeVoltar}
        onClick={acaoAnterior}
        onPointerEnter={() => modo === "mes" && onPrefetch?.(vizinhoAnterior)}
        onFocus={() => modo === "mes" && onPrefetch?.(vizinhoAnterior)}
        className={cn(
          "flex size-6 cursor-pointer items-center justify-center rounded-full text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg",
          !podeVoltar && "opacity-40 cursor-default",
        )}
      >
        <ChevronLeft className="size-3.5" />
      </button>

      <Popover open={aberto} onOpenChange={setAberto}>
        <PopoverTrigger
          render={
            <button
              ref={rotuloTriggerRef}
              type="button"
              id="seletor-periodo-capsula-rotulo"
              aria-haspopup="dialog"
              aria-expanded={aberto}
              title="Escolher período"
              className="flex cursor-pointer items-center gap-1.5 px-1 py-0.5 text-sm font-medium transition-colors hover:text-cta"
            >
              {modo === "mes" && <Calendar className="size-3.5 text-fg-muted" aria-hidden="true" />}
              <span>{textoRotulo}</span>
            </button>
          }
        />
        <PopoverContent
          className="w-64 rounded-xl border border-border bg-bg-elevated p-3 shadow-xl"
          role="dialog"
          aria-label="Escolher período"
        >
          {modo === "mes" ? (
            <div className="flex flex-col gap-3">
              {/* Topo: troca de ano */}
              <div className="flex items-center justify-between px-1">
                <button
                  type="button"
                  aria-label="Ano anterior"
                  onClick={() => setAnoExibido((a) => trocarAno(a, -1))}
                  className="flex size-6 cursor-pointer items-center justify-center rounded-md text-fg-muted hover:bg-surface-hover hover:text-fg"
                >
                  <ChevronLeft className="size-3.5" />
                </button>
                <span className="text-sm font-semibold text-fg">{anoExibido}</span>
                <button
                  type="button"
                  aria-label="Próximo ano"
                  onClick={() => setAnoExibido((a) => trocarAno(a, 1))}
                  className="flex size-6 cursor-pointer items-center justify-center rounded-md text-fg-muted hover:bg-surface-hover hover:text-fg"
                >
                  <ChevronRight className="size-3.5" />
                </button>
              </div>

              {/* Grade de 12 meses */}
              <div
                className="grid grid-cols-4 gap-1.5"
                role="grid"
                aria-label={`Meses de ${anoExibido}`}
              >
                {grade.map((item, idx) => (
                  <button
                    key={item.sigla}
                    ref={(el) => {
                      mesesRefs.current[idx] = el;
                    }}
                    type="button"
                    aria-label={item.sigla}
                    aria-disabled={!item.disponivel}
                    onClick={() => escolherMes(item)}
                    onKeyDown={(e) => handleKeyDownGrade(e, idx)}
                    className={cn(
                      "relative flex h-8 cursor-pointer items-center justify-center rounded-md text-xs font-medium transition-colors",
                      item.selecionado && "bg-surface-hover font-semibold text-fg border border-border",
                      !item.selecionado && item.disponivel && "text-fg-muted hover:bg-surface-hover hover:text-fg",
                      !item.disponivel && "cursor-default text-fg-subtle/30 opacity-40",
                    )}
                  >
                    <span>{item.sigla}</span>
                    {item.ehHoje && (
                      <span
                        className="absolute bottom-1 size-1 rounded-full bg-cta"
                        aria-label="Mês atual"
                      />
                    )}
                  </button>
                ))}
              </div>

              {/* Rodapé: Ir para hoje */}
              <div className="border-t border-border pt-2 text-center">
                <button
                  type="button"
                  onClick={irParaHojeHandler}
                  className="w-full cursor-pointer rounded-md py-1 text-xs font-medium text-cta hover:bg-surface-hover"
                >
                  Ir para hoje
                </button>
              </div>
            </div>
          ) : (
            /* Modo ano */
            <div className="flex flex-col gap-2">
              <div className="text-xs font-semibold uppercase tracking-wider text-fg-muted">Escolha o ano</div>
              <div className="grid grid-cols-3 gap-1.5">
                {(anosDisponiveis ?? [
                  String(anoExibido - 2),
                  String(anoExibido - 1),
                  String(anoExibido),
                  String(anoExibido + 1),
                  String(anoExibido + 2),
                ]).map((a) => (
                  <button
                    key={a}
                    type="button"
                    onClick={() => {
                      onEscolher({ ano: a });
                      fecharGrade();
                    }}
                    className={cn(
                      "flex h-8 cursor-pointer items-center justify-center rounded-md text-xs font-medium transition-colors",
                      a === parsedValor.ano
                        ? "bg-surface-hover font-semibold text-fg border border-border"
                        : "text-fg-muted hover:bg-surface-hover hover:text-fg",
                    )}
                  >
                    {a}
                  </button>
                ))}
              </div>
            </div>
          )}
        </PopoverContent>
      </Popover>

      <button
        type="button"
        aria-label={modo === "mes" ? "Próximo mês" : "Próximo ano"}
        title={modo === "mes" ? "Próximo mês" : "Próximo ano"}
        aria-disabled={!podeAvancar}
        onClick={acaoSeguinte}
        onPointerEnter={() => modo === "mes" && onPrefetch?.(vizinhoSeguinte)}
        onFocus={() => modo === "mes" && onPrefetch?.(vizinhoSeguinte)}
        className={cn(
          "flex size-6 cursor-pointer items-center justify-center rounded-full text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg",
          !podeAvancar && "opacity-40 cursor-default",
        )}
      >
        <ChevronRight className="size-3.5" />
      </button>
    </div>
  );
});
