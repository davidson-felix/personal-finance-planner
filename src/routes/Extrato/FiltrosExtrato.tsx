import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Filter, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ORDEM_MESES } from "@/lib/format";
import { cn } from "@/lib/utils";
import {
  descreverFiltro,
  filtroAtivo,
  removerFiltro,
  FILTRO_VAZIO,
  ROTULO_ORDEM,
  ROTULO_SITUACAO,
  type FiltroExtrato,
  type OrdemExtrato,
  type SituacaoFiltro,
} from "./regrasFiltroExtrato";

const ORDENS = Object.keys(ROTULO_ORDEM) as OrdemExtrato[];
const SITUACOES: SituacaoFiltro[] = ["todas", "pagas", "pendentes", "vencidas"];

function formatarIso(data: Date): string {
  const y = data.getFullYear();
  const m = String(data.getMonth() + 1).padStart(2, "0");
  const d = String(data.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export interface FiltrosExtratoProps {
  filtro: FiltroExtrato;
  aoMudar: (novo: FiltroExtrato) => void;
  exibidas: number;
  total: number;
  categorias?: string[];
  hoje?: Date;
  anoAtual?: string;
  mesAtual?: string;
  aberto?: boolean;
  aoMudarAberto?: (aberto: boolean) => void;
  focoBuscaSeq?: number;
}

/**
 * Faixa de chips com os filtros ativos e contador "X de Y contas".
 * Alinhada à direita, sem truncate ou cortes.
 */
export function ChipsFiltrosExtrato({
  filtro,
  aoMudar,
  exibidas,
  total,
  className,
}: Pick<FiltrosExtratoProps, "filtro" | "aoMudar" | "exibidas" | "total"> & { className?: string }) {
  const ativo = filtroAtivo(filtro);
  const chips = descreverFiltro(filtro);
  const temFiltro = ativo && chips.length > 0;

  function focarAposRemover(chave: string) {
    const restantes = chips.filter((c) => c.chave !== chave);
    if (restantes.length === 0) {
      setTimeout(() => {
        const botao = document.querySelector<HTMLButtonElement>('button[aria-label="Filtrar contas"]');
        botao?.focus();
      }, 0);
    } else {
      const idx = chips.findIndex((c) => c.chave === chave);
      const proximo = restantes[Math.min(idx, restantes.length - 1)];
      setTimeout(() => {
        const rotuloEscapado = CSS.escape(`Remover filtro ${proximo.rotulo}`);
        const proximoBotao = document.querySelector<HTMLButtonElement>(`button[aria-label="${rotuloEscapado}"]`);
        proximoBotao?.focus();
      }, 0);
    }
  }

  return (
    <div
      role={temFiltro ? "region" : undefined}
      aria-label={temFiltro ? "Filtros ativos" : undefined}
      className={temFiltro ? cn("flex flex-wrap items-center justify-end gap-1.5 pb-2 text-xs", className) : undefined}
    >
      {temFiltro &&
        chips.map((item) => (
          <span
            key={item.chave}
            className="inline-flex items-center gap-1 rounded-full border border-border bg-surface px-2.5 py-0.5 text-fg-muted"
          >
            <span>{item.rotulo}</span>
            <button
              type="button"
              aria-label={`Remover filtro ${item.rotulo}`}
              className="inline-flex min-h-6 min-w-6 items-center justify-center rounded-full p-0.5 text-fg-subtle hover:bg-surface-hover hover:text-fg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-focus"
              onClick={() => {
                focarAposRemover(item.chave);
                aoMudar(removerFiltro(filtro, item.chave));
              }}
            >
              <X className="size-3" aria-hidden />
            </button>
          </span>
        ))}
      <span
        key="status-contador"
        role="status"
        aria-label="Contas filtradas"
        className={temFiltro ? "ml-1 text-xs text-fg-muted" : "sr-only"}
      >
        {temFiltro ? `${exibidas} de ${total}` : ""}
      </span>
      {temFiltro && (
        <Button
          type="button"
          variant="ghost"
          size="xs"
          className="h-6 text-xs text-fg-muted hover:text-fg"
          onClick={() => {
            aoMudar(FILTRO_VAZIO);
            setTimeout(() => {
              const botao = document.querySelector<HTMLButtonElement>('button[aria-label="Filtrar contas"]');
              botao?.focus();
            }, 0);
          }}
        >
          Limpar tudo
        </Button>
      )}
    </div>
  );
}

/**
 * Botão-ícone de funil com popover de filtros para a barra de títulos ou cabeçalho.
 */
export function BotaoFiltrosExtrato({
  filtro,
  aoMudar,
  exibidas,
  total,
  categorias = [],
  hoje,
  anoAtual,
  mesAtual,
  aberto: abertoProp,
  aoMudarAberto,
  focoBuscaSeq,
}: FiltrosExtratoProps) {
  const [abertoLocal, setAbertoLocal] = useState(false);
  const aberto = abertoProp ?? abertoLocal;
  const setAberto = useCallback(
    (novo: boolean) => {
      if (aoMudarAberto) aoMudarAberto(novo);
      else setAbertoLocal(novo);
    },
    [aoMudarAberto],
  );

  const [categoriaAberto, setCategoriaAberto] = useState(false);
  const [ordemAberto, setOrdemAberto] = useState(false);
  const selectsAbertosRef = useRef({ categoria: false, ordem: false });
  const escConsumidoPorSelectRef = useRef<Event | null>(null);

  const triggerRef = useRef<HTMLButtonElement>(null);
  const buscaRef = useRef<HTMLInputElement>(null);
  const ativo = filtroAtivo(filtro);
  const idBusca = useId();
  const idPainel = useId();

  useEffect(() => {
    if (aberto) {
      buscaRef.current?.focus();
    }
  }, [aberto, focoBuscaSeq]);

  const fecharEDevolverFoco = useCallback(() => {
    selectsAbertosRef.current = { categoria: false, ordem: false };
    escConsumidoPorSelectRef.current = null;
    setCategoriaAberto(false);
    setOrdemAberto(false);
    setAberto(false);
    triggerRef.current?.focus();
  }, [setAberto]);

  const aoMudarSelect = useCallback(
    (chave: "categoria" | "ordem", setAbertoSelect: (v: boolean) => void) =>
      (novo: boolean, detalhes?: { reason?: string; event?: Event }) => {
        selectsAbertosRef.current[chave] = novo;
        if (!novo && detalhes?.reason === "escape-key" && detalhes.event) {
          escConsumidoPorSelectRef.current = detalhes.event;
        }
        setAbertoSelect(novo);
      },
    [],
  );

  const aoMudarPopover = useCallback(
    (novo: boolean, detalhes?: { reason?: string; event?: Event; cancel?: () => void }) => {
      const algumSelectAberto = selectsAbertosRef.current.categoria || selectsAbertosRef.current.ordem;
      const mesmoEscDoSelect =
        detalhes?.reason === "escape-key" &&
        detalhes.event !== undefined &&
        escConsumidoPorSelectRef.current === detalhes.event;

      if (!novo && detalhes?.reason === "escape-key" && (algumSelectAberto || mesmoEscDoSelect)) {
        detalhes.cancel?.();
        return;
      }
      if (!novo && detalhes?.reason === "escape-key") {
        fecharEDevolverFoco();
        return;
      }
      if (!novo) {
        selectsAbertosRef.current = { categoria: false, ordem: false };
        escConsumidoPorSelectRef.current = null;
        setCategoriaAberto(false);
        setOrdemAberto(false);
      }
      setAberto(novo);
    },
    [fecharEDevolverFoco, setAberto],
  );

  const handleKeyDownContent = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === "Escape") {
        const algumSelectAberto = selectsAbertosRef.current.categoria || selectsAbertosRef.current.ordem;
        if (algumSelectAberto || escConsumidoPorSelectRef.current === e.nativeEvent) {
          return;
        }
        e.preventDefault();
        fecharEDevolverFoco();
      }
    },
    [fecharEDevolverFoco],
  );

  const atalhoUltimos7Dias = () => {
    const dHoje = hoje ?? new Date();
    const ate = new Date(dHoje);
    const de = new Date(dHoje);
    de.setDate(de.getDate() - 6);
    aoMudar({ ...filtro, pagoDe: formatarIso(de), pagoAte: formatarIso(ate) });
  };

  const atalhoEsteMes = () => {
    const dHoje = hoje ?? new Date();
    let primeiro: Date;
    let ultimo: Date;
    if (anoAtual && mesAtual) {
      const mesIdx = ORDEM_MESES.indexOf(mesAtual as (typeof ORDEM_MESES)[number]);
      if (mesIdx >= 0) {
        primeiro = new Date(Number(anoAtual), mesIdx, 1);
        ultimo = new Date(Number(anoAtual), mesIdx + 1, 0);
      } else {
        primeiro = new Date(dHoje.getFullYear(), dHoje.getMonth(), 1);
        ultimo = new Date(dHoje.getFullYear(), dHoje.getMonth() + 1, 0);
      }
    } else {
      primeiro = new Date(dHoje.getFullYear(), dHoje.getMonth(), 1);
      ultimo = new Date(dHoje.getFullYear(), dHoje.getMonth() + 1, 0);
    }
    aoMudar({ ...filtro, pagoDe: formatarIso(primeiro), pagoAte: formatarIso(ultimo) });
  };

  return (
    <Popover open={aberto} onOpenChange={aoMudarPopover}>
      <PopoverTrigger
        ref={triggerRef}
        type="button"
        aria-label="Filtrar contas"
        aria-expanded={aberto}
        aria-controls={aberto ? idPainel : undefined}
        className={cn(
          "relative inline-flex size-7 items-center justify-center rounded-[min(var(--radius-md),10px)] text-fg-muted transition-colors hover:bg-muted/50 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus",
          ativo && "text-cta",
        )}
      >
        <Filter className="size-3.5" />
        {ativo && <span className="absolute top-1 right-1 size-1.5 rounded-full bg-cta" aria-hidden />}
      </PopoverTrigger>

      <PopoverContent
        id={idPainel}
        align="end"
        side="bottom"
        sideOffset={6}
        className="w-80 max-w-[calc(100vw-2rem)] max-h-[85vh] overflow-y-auto overflow-x-clip p-4 text-xs flex flex-col gap-3.5 bg-popover text-popover-foreground shadow-lg border border-border"
        onKeyDown={handleKeyDownContent}
      >
        {/* 1. Buscar conta */}
        <label htmlFor={idBusca} className="flex flex-col gap-1">
          <span className="font-medium text-fg">Buscar conta</span>
          <Input
            id={idBusca}
            ref={buscaRef}
            autoFocus
            type="text"
            placeholder="Nome da conta ou entidade"
            aria-label="Buscar conta"
            className="h-8 text-xs"
            value={filtro.busca}
            onChange={(e) => aoMudar({ ...filtro, busca: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === "Enter") e.preventDefault();
            }}
          />
        </label>

        {/* 2. Pago em: de, até + atalhos */}
        <div className="flex flex-col gap-1.5">
          <span className="font-medium text-fg">Pago em</span>
          <div className="grid grid-cols-2 gap-2">
            <label className="flex flex-col gap-1 text-fg-muted">
              <span>De</span>
              <Input
                type="date"
                aria-label="Pago de"
                className="h-7 text-xs"
                value={filtro.pagoDe}
                max={filtro.pagoAte || undefined}
                onChange={(e) => aoMudar({ ...filtro, pagoDe: e.target.value })}
              />
            </label>
            <label className="flex flex-col gap-1 text-fg-muted">
              <span>Até</span>
              <Input
                type="date"
                aria-label="Pago até"
                className="h-7 text-xs"
                value={filtro.pagoAte}
                min={filtro.pagoDe || undefined}
                onChange={(e) => aoMudar({ ...filtro, pagoAte: e.target.value })}
              />
            </label>
          </div>
          <div className="flex gap-1.5 mt-0.5">
            <Button type="button" variant="outline" size="xs" onClick={atalhoUltimos7Dias}>
              Últimos 7 dias
            </Button>
            <Button type="button" variant="outline" size="xs" onClick={atalhoEsteMes}>
              Este mês
            </Button>
          </div>
        </div>

        {/* 3. Situação: Todas · Pagas · Pendentes · Vencidas */}
        <div className="flex flex-col gap-1">
          <span className="font-medium text-fg">Situação</span>
          <div role="radiogroup" aria-label="Filtrar por situação" className="grid grid-cols-4 gap-1">
            {SITUACOES.map((sit, indice) => {
              const marcado = filtro.situacao === sit;
              return (
                <Button
                  key={sit}
                  type="button"
                  variant={marcado ? "default" : "outline"}
                  size="xs"
                  role="radio"
                  aria-checked={marcado}
                  tabIndex={marcado ? 0 : -1}
                  className="px-1 text-center"
                  onClick={() => aoMudar({ ...filtro, situacao: sit })}
                  onKeyDown={(e) => {
                    let proximo: number | null = null;
                    if (e.key === "ArrowRight" || e.key === "ArrowDown") {
                      proximo = (indice + 1) % SITUACOES.length;
                    } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
                      proximo = (indice - 1 + SITUACOES.length) % SITUACOES.length;
                    } else if (e.key === "Home") {
                      proximo = 0;
                    } else if (e.key === "End") {
                      proximo = SITUACOES.length - 1;
                    }
                    if (proximo != null) {
                      e.preventDefault();
                      const nova = SITUACOES[proximo];
                      aoMudar({ ...filtro, situacao: nova });
                      const radios = e.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="radio"]');
                      radios?.[proximo]?.focus();
                    }
                  }}
                >
                  {ROTULO_SITUACAO[sit]}
                </Button>
              );
            })}
          </div>
        </div>

        {/* 4. Categoria */}
        <div className="flex flex-col gap-1">
          <span className="font-medium text-fg">Categoria</span>
          <Select
            open={categoriaAberto}
            onOpenChange={aoMudarSelect("categoria", setCategoriaAberto)}
            value={filtro.categoria || "__todas__"}
            onValueChange={(v) => v && aoMudar({ ...filtro, categoria: v === "__todas__" ? "" : v })}
          >
            <SelectTrigger aria-label="Filtrar por categoria" size="sm" className="w-full">
              {/* Sem filho, o Base UI mostra o valor cru («__todas__»). */}
              <SelectValue>{filtro.categoria || "Todas"}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__todas__">Todas</SelectItem>
              {categorias.map((cat) => (
                <SelectItem key={cat} value={cat}>
                  {cat}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        {/* 5. Ordenar */}
        <div className="flex flex-col gap-1">
          <span className="font-medium text-fg">Ordenar</span>
          <Select
            open={ordemAberto}
            onOpenChange={aoMudarSelect("ordem", setOrdemAberto)}
            value={filtro.ordem}
            onValueChange={(v) => v && aoMudar({ ...filtro, ordem: v as OrdemExtrato })}
          >
            <SelectTrigger aria-label="Ordenar contas" size="sm" className="w-full">
              <SelectValue>{ROTULO_ORDEM[filtro.ordem]}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              {ORDENS.map((o) => (
                <SelectItem key={o} value={o}>
                  {ROTULO_ORDEM[o]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        {/* 6. Rodapé: X de Y contas e Limpar tudo */}
        <div className="flex items-center justify-between border-t border-border pt-2.5 mt-1">
          <span className="text-xs text-fg-muted">
            {exibidas} de {total} contas
          </span>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            aria-disabled={!ativo}
            onClick={() => {
              if (!ativo) return;
              aoMudar(FILTRO_VAZIO);
            }}
          >
            Limpar tudo
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
