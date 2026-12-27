import { memo, type CSSProperties } from "react";
import { CircleAlert } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { usePrivacidade } from "@/hooks/usePrivacidade";
import { formatCentavos, formatDuracao, plural } from "@/lib/format";
import { cn } from "@/lib/utils";
import { confirmarTexto, descricaoCampo, type UnidadeCampo } from "./campoTexto";
import { textoDoCampo, type TipoCampo } from "./useCampo";

function valorLegivel(tipo: TipoCampo, valor: number | null, porAno: boolean): string | undefined {
  if (valor === null) return undefined;
  switch (tipo) {
    case "reais":
      return formatCentavos(valor);
    case "percentual":
      return `${textoDoCampo("percentual", valor)}%${porAno ? " ao ano" : ""}`;
    case "anos":
      return formatDuracao(valor);
    default:
      return plural(valor, "ano", "anos");
  }
}

/**
 * Linha de parâmetro da Opção 3: rótulo + campo editável compacto no topo e
 * slider nativo OLED logo abaixo. Sem coluna «ajuda»; arrastar atualiza em
 * tempo real e clicar no número permite digitar qualquer valor exato.
 */
export const CampoComAlavanca = memo(function CampoComAlavanca({
  id,
  rotulo,
  texto,
  invalido,
  definir,
  normalizar,
  unidade,
  mensagemInvalido,
  dica,
  porAno = false,
  tipo,
  valor,
  passo,
  minimo = 0,
  maximo,
  pisoSlider,
  tetoSlider,
}: {
  id: string;
  rotulo: string;
  texto: string;
  invalido: boolean;
  definir: (texto: string) => void;
  normalizar?: (texto: string) => string;
  unidade?: UnidadeCampo;
  mensagemInvalido?: string;
  dica?: string;
  porAno?: boolean;
  tipo: TipoCampo;
  /** Inteiro do contrato lido do campo; `null` = vazio ou inválido. */
  valor: number | null;
  /** Passo do slider nas unidades do contrato (centavos, pontos-base, meses, anos). */
  passo: number;
  /** Piso do contrato (1 para campos positivos; 0 quando aceita zero). */
  minimo?: number;
  /** Teto do contrato (ou teto dinâmico, ex.: saldo devedor em Amortizar). */
  maximo?: number;
  /** Piso ergonômico da trilha do slider. */
  pisoSlider?: number;
  /** Teto ergonômico da trilha do slider. */
  tetoSlider: number;
}) {
  usePrivacidade();
  const idAjuda = `${id}-ajuda`;
  const confirmar = () => confirmarTexto(texto, definir, normalizar);
  const descricao = descricaoCampo(invalido, mensagemInvalido, unidade, dica);

  const stepBase = passo > 0 ? passo : 1;
  const pisoBase = Math.max(minimo, pisoSlider ?? minimo);
  const tetoBase = maximo !== undefined ? Math.min(tetoSlider, maximo) : tetoSlider;
  // Quando o valor digitado cai abaixo do piso ergonômico (ex.: 0,5 ano < 1 ano),
  // ancora o mínimo em múltiplo de `stepBase` para preservar passos inteiros na trilha.
  const minBruto =
    valor !== null && valor < pisoBase
      ? minimo < stepBase
        ? 0
        : Math.max(minimo, Math.floor(valor / stepBase) * stepBase)
      : Math.min(pisoBase, tetoBase);
  const minEfetivo = Math.min(minBruto, tetoBase);
  const maxEfetivo =
    valor !== null && valor > tetoBase
      ? maximo !== undefined
        ? Math.min(maximo, valor + stepBase)
        : valor + stepBase
      : tetoBase;
  const alcance = maxEfetivo - minEfetivo;
  const stepEfetivo =
    alcance > 0 && alcance < stepBase ? Math.max(1, Math.floor(alcance / 10) || 1) : stepBase;
  const desabilitado = alcance <= 0;
  const valorSlider = valor === null ? minEfetivo : Math.min(maxEfetivo, Math.max(minEfetivo, valor));
  const progresso = alcance > 0 ? ((valorSlider - minEfetivo) / alcance) * 100 : 0;

  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center justify-between gap-2">
        <Label htmlFor={id} className="min-w-0 text-sm text-fg-muted">
          <span className="truncate">{rotulo}</span>
          {unidade && <span className="text-xs text-fg-subtle">({porAno ? `${unidade} a.a.` : unidade})</span>}
        </Label>
        <div className="relative w-28 shrink-0">
          <Input
            id={id}
            type="text"
            inputMode="decimal"
            autoComplete="off"
            value={texto}
            onChange={(e) => definir(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.defaultPrevented && !e.repeat && !e.nativeEvent.isComposing && e.keyCode !== 229) confirmar();
            }}
            onBlur={confirmar}
            aria-invalid={invalido}
            aria-describedby={descricao ? idAjuda : undefined}
            className={cn(
              "h-7 border-field-border bg-bg/60 px-2 text-right font-mono text-sm font-semibold tabular-nums hover:border-cta/60 focus-visible:border-cta focus-visible:ring-2 focus-visible:ring-cta/60",
              invalido && "border-negative pr-7 focus-visible:border-negative focus-visible:ring-negative/50",
            )}
          />
          {invalido && (
            <CircleAlert
              aria-hidden="true"
              className="pointer-events-none absolute top-1/2 right-2 size-3.5 -translate-y-1/2 text-negative"
            />
          )}
        </div>
      </div>
      <input
        type="range"
        aria-label={`Ajustar ${rotulo}`}
        aria-valuetext={valorLegivel(tipo, valor, porAno) ?? (invalido ? "Valor inválido" : "Não preenchido")}
        min={minEfetivo}
        max={maxEfetivo}
        step={stepEfetivo}
        value={valorSlider}
        disabled={desabilitado}
        style={{ "--slider-progress": `${progresso.toFixed(2)}%` } as CSSProperties}
        onChange={(e) => {
          const bruto = Number(e.target.value);
          if (!Number.isFinite(bruto)) return;
          const limitado = Math.min(maximo ?? bruto, Math.max(minimo, bruto));
          definir(textoDoCampo(tipo, limitado));
        }}
        className="slider-oled w-full"
      />
      {descricao && (
        <p id={idAjuda} className="sr-only">
          {descricao}
        </p>
      )}
    </div>
  );
});
