import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { NavegacaoMes } from "@/hooks/useNavegacaoMes";
import { useScanListMonths } from "@/hooks/useScan";
import { usePeriodoVisaoGeral } from "@/lib/periodoVisaoGeral";
import { cn } from "@/lib/utils";
import {
  converterMesParaNumero,
  MESES_CHAVES,
  numeroParaSigla,
  obterGradeMeses,
  obterHojePeriodo,
  trocarAno,
  type ItemGradeMes,
} from "./gradeMeses";

function capitalizarSigla(sigla: string): string {
  return sigla ? sigla.charAt(0).toUpperCase() + sigla.slice(1) : sigla;
}

export interface SeletorMesCompactoProps {
  nav?: NavegacaoMes | null;
  className?: string;
}

/**
 * Seletor compacto M7 (`‹ Dez 2026 ›` + grade 4x3 + `Mês atual`) para a casca H1.
 * Lê o contexto `PeriodoVisaoGeralProvider` por padrão, ou aceita `nav` explícito em testes.
 */
export const SeletorMesCompacto = memo(function SeletorMesCompacto({
  nav: navProp,
  className,
}: SeletorMesCompactoProps = {}) {
  const navContext = usePeriodoVisaoGeral();
  const nav = navProp !== undefined ? navProp : navContext;

  const [aberto, setAberto] = useState(false);
  const anoAtualNum = nav?.ano ? parseInt(nav.ano, 10) || nav.hoje.getFullYear() : new Date().getFullYear();
  const [anoExibido, setAnoExibido] = useState(anoAtualNum);
  const rotuloTriggerRef = useRef<HTMLButtonElement | null>(null);
  const mesesRefs = useRef<(HTMLButtonElement | null)[]>([]);

  useEffect(() => {
    setAnoExibido(anoAtualNum);
  }, [anoAtualNum]);

  const precisaOutroAno = Boolean(aberto && nav?.ano && String(anoExibido) !== nav.ano);
  const mesesOutroAnoQuery = useScanListMonths(precisaOutroAno ? String(anoExibido) : undefined);

  const mesesDisponiveisExibidos = useMemo(() => {
    if (!nav) return [];
    const anoStr = String(anoExibido);
    if (nav.anos.length > 0 && !nav.anos.includes(anoStr)) return [];
    if (anoStr === nav.ano) return nav.meses;
    return mesesOutroAnoQuery.data ?? [];
  }, [nav, anoExibido, mesesOutroAnoQuery.data]);

  const mesAtualSigla = nav?.mes ? numeroParaSigla(converterMesParaNumero(nav.mes)) : "jan";
  const indiceMesAtual = converterMesParaNumero(mesAtualSigla) - 1;

  const grade = useMemo(() => {
    if (!nav) return [];
    return obterGradeMeses({
      ano: anoExibido,
      mesSelecionado: String(anoExibido) === nav.ano ? mesAtualSigla : undefined,
      mesesDisponiveis:
        precisaOutroAno && mesesOutroAnoQuery.isLoading ? undefined : mesesDisponiveisExibidos,
      hoje: nav.hoje,
    });
  }, [nav, anoExibido, mesAtualSigla, precisaOutroAno, mesesOutroAnoQuery.isLoading, mesesDisponiveisExibidos]);

  useEffect(() => {
    if (!aberto) return;
    const idxFoco = indiceMesAtual >= 0 && indiceMesAtual < 12 ? indiceMesAtual : 0;
    const raf = requestAnimationFrame(() => {
      mesesRefs.current[idxFoco]?.focus();
    });
    return () => cancelAnimationFrame(raf);
  }, [aberto, indiceMesAtual]);

  const fecharGrade = useCallback(() => {
    setAberto(false);
    rotuloTriggerRef.current?.focus();
  }, []);

  const escolherMes = useCallback(
    (item: ItemGradeMes) => {
      if (!nav || !item.disponivel) return;
      const original = mesesDisponiveisExibidos.find((m) => converterMesParaNumero(m) === item.numero);
      const mesDestino =
        original ??
        (nav.mes && nav.mes === nav.mes.toUpperCase() ? item.chave : item.sigla);
      nav.irPara({ ano: String(anoExibido), mes: mesDestino });
      fecharGrade();
    },
    [nav, mesesDisponiveisExibidos, anoExibido, fecharGrade],
  );

  const irParaMesAtual = useCallback(() => {
    if (!nav) return;
    const hojePeriodo = obterHojePeriodo(nav.hoje);
    const anoAlvo = nav.anos.includes(hojePeriodo.ano)
      ? hojePeriodo.ano
      : (nav.anos[nav.anos.length - 1] ?? hojePeriodo.ano);
    const mesesAlvo = anoAlvo === nav.ano ? nav.meses : [];
    const mesMatch = mesesAlvo.find((m) => converterMesParaNumero(m) === hojePeriodo.mesNumero);
    const mesDestino =
      mesMatch ??
      (nav.mes && nav.mes === nav.mes.toUpperCase()
        ? MESES_CHAVES[hojePeriodo.mesNumero - 1]
        : hojePeriodo.mes);
    nav.irPara({ ano: anoAlvo, mes: mesDestino });
    fecharGrade();
  }, [nav, fecharGrade]);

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

  if (!nav || !nav.ano || !nav.mes) return null;

  const podeVoltar = Boolean(nav.vizinhoAnterior);
  const podeAvancar = Boolean(nav.vizinhoSeguinte);
  const rotuloMes = `${capitalizarSigla(mesAtualSigla)} ${nav.ano}`;

  return (
    <div className={cn("relative ml-2 inline-flex items-center gap-0.5", className)}>
      <button
        type="button"
        aria-label="Mês anterior"
        title="Mês anterior"
        aria-disabled={!podeVoltar || undefined}
        onClick={() => podeVoltar && nav.irPara(nav.vizinhoAnterior)}
        className={cn(
          "inline-flex size-6 items-center justify-center rounded text-fg-muted transition-colors focus-visible:outline-2 focus-visible:outline-focus",
          podeVoltar ? "hover:bg-surface-hover hover:text-fg" : "cursor-default opacity-40",
        )}
      >
        <ChevronLeft className="size-3.5" aria-hidden="true" />
      </button>

      <Popover open={aberto} onOpenChange={setAberto}>
        <PopoverTrigger
          render={
            <button
              ref={rotuloTriggerRef}
              type="button"
              aria-haspopup="dialog"
              aria-expanded={aberto}
              aria-label={`Escolher mês — atual ${rotuloMes}`}
              title="Escolher mês"
              className="inline-flex h-7 items-center rounded px-2 text-rotulo font-semibold whitespace-nowrap text-fg tabular-nums transition-colors hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-focus"
            >
              {rotuloMes}
            </button>
          }
        />
        <PopoverContent
          side="bottom"
          align="start"
          className="w-64 rounded-lg border border-hairline-strong bg-bg-elev p-3 shadow-xl"
          role="dialog"
          aria-label={`Escolher mês de ${anoExibido}`}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="inline-flex items-center gap-1">
              <button
                type="button"
                aria-label="Ano anterior"
                onClick={() => setAnoExibido((a) => trocarAno(a, -1))}
                className="inline-flex size-6 items-center justify-center rounded text-fg-muted hover:bg-surface-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-focus"
              >
                <ChevronLeft className="size-3.5" aria-hidden="true" />
              </button>
              <strong className="text-rotulo font-semibold text-fg tabular-nums">{anoExibido}</strong>
              <button
                type="button"
                aria-label="Próximo ano"
                onClick={() => setAnoExibido((a) => trocarAno(a, 1))}
                className="inline-flex size-6 items-center justify-center rounded text-fg-muted hover:bg-surface-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-focus"
              >
                <ChevronRight className="size-3.5" aria-hidden="true" />
              </button>
            </div>
            <button
              type="button"
              onClick={irParaMesAtual}
              className="text-rotulo text-fg-muted underline decoration-hairline-strong underline-offset-4 transition-colors hover:text-fg focus-visible:outline-2 focus-visible:outline-focus"
            >
              Mês atual
            </button>
          </div>

          <div
            className="mt-2 grid grid-cols-4 gap-1"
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
                aria-label={item.nome}
                aria-pressed={item.selecionado}
                aria-disabled={!item.disponivel || undefined}
                onClick={() => escolherMes(item)}
                onKeyDown={(e) => handleKeyDownGrade(e, idx)}
                className={cn(
                  "relative flex h-8 items-center justify-center rounded text-rotulo transition-colors focus-visible:outline-2 focus-visible:outline-focus",
                  item.selecionado && "bg-esmeralda-bg font-semibold text-esmeralda-fg",
                  !item.selecionado && item.disponivel && "text-fg-muted hover:bg-surface-hover hover:text-fg",
                  !item.disponivel && "cursor-default text-fg-muted opacity-40",
                )}
              >
                <span>{capitalizarSigla(item.sigla)}</span>
                {item.ehHoje && (
                  <span
                    aria-hidden="true"
                    className="absolute bottom-1 size-1 rounded-full bg-positive"
                  />
                )}
              </button>
            ))}
          </div>
        </PopoverContent>
      </Popover>

      <button
        type="button"
        aria-label="Próximo mês"
        title="Próximo mês"
        aria-disabled={!podeAvancar || undefined}
        onClick={() => podeAvancar && nav.irPara(nav.vizinhoSeguinte)}
        className={cn(
          "inline-flex size-6 items-center justify-center rounded text-fg-muted transition-colors focus-visible:outline-2 focus-visible:outline-focus",
          podeAvancar ? "hover:bg-surface-hover hover:text-fg" : "cursor-default opacity-40",
        )}
      >
        <ChevronRight className="size-3.5" aria-hidden="true" />
      </button>
    </div>
  );
});
