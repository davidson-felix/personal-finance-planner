import { cn } from "cn";

interface SwitchProps {
  checked: boolean;
  onCheckedChange: (proximo: boolean) => void;
  id?: string;
  disabled?: boolean;
  /** Valor ainda vindo do backend: desabilita e pulsa em vez de exibir um estado que pode estar errado. */
  carregando?: boolean;
  /**
   * Gravação em andamento: ignora o clique sem `disabled`. Desabilitar o
   * interruptor focado jogaria o foco do teclado no `body` a cada troca.
   */
  pendente?: boolean;
  "aria-label"?: string;
  className?: string;
}

/**
 * Interruptor liga/desliga. Geometria fechada (não mexer sem refazer a conta):
 * trilho 36×20 (w-9 h-5) com borda de 1px e padding de 2px → área útil 30×14;
 * polegar 14×14 (size-3.5) → curso de 30 − 14 = 16px = translate-x-4.
 * O polegar é item de flex, não `absolute`: o bug antigo era um `absolute` sem
 * `left`, que herdava o `text-align: center` do <button> e vazava pela direita.
 */
export function Switch({
  checked,
  onCheckedChange,
  id,
  disabled = false,
  carregando = false,
  pendente = false,
  "aria-label": ariaLabel,
  className,
}: SwitchProps) {
  return (
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-busy={carregando || pendente || undefined}
      aria-disabled={pendente || undefined}
      aria-label={ariaLabel}
      disabled={disabled || carregando}
      onClick={() => {
        if (!pendente) onCheckedChange(!checked);
      }}
      className={cn(
        "inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border p-0.5 transition-colors duration-150",
        "outline-none focus-visible:ring-2 focus-visible:ring-focus/60 focus-visible:ring-offset-2 focus-visible:ring-offset-bg",
        "disabled:cursor-not-allowed disabled:opacity-50 aria-disabled:cursor-progress",
        checked ? "border-cta bg-cta" : "border-field-border bg-surface-hover",
        carregando && "animate-pulse",
        className,
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          "block size-3.5 rounded-full shadow-sm transition-transform duration-150",
          checked ? "translate-x-4 bg-cta-foreground" : "translate-x-0 bg-fg-muted",
        )}
      />
    </button>
  );
}
