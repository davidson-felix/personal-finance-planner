import { type ReactNode, type Ref, useId, useState } from "react";
import { Check, ChevronRight, Info, TriangleAlert, X, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { mensagemDeErro } from "@/lib/erros";
import { cn } from "@/lib/utils";
import { focarPrimeiroCampo } from "./LayoutCalculadora";
import type { Selo, TomSelo } from "./selo";

const ESTILO_SELO: Record<TomSelo, { Icone: LucideIcon; classe: string }> = {
  bom: { Icone: Check, classe: "border-positive/30 bg-positive/10 text-positive" },
  atencao: { Icone: TriangleAlert, classe: "border-warning/30 bg-warning/10 text-warning" },
  ruim: { Icone: X, classe: "border-negative/30 bg-negative/10 text-negative" },
  neutro: { Icone: Info, classe: "border-border-hover/60 bg-surface text-fg-muted" },
};

/** Selo com ícone + palavra: a cor nunca fala sozinha. O mesmo na Mesa e dentro da calculadora. */
export function SeloResposta({ selo: s }: { selo: Selo }) {
  const { Icone, classe } = ESTILO_SELO[s.tom];
  return (
    <span className={cn("inline-flex w-fit items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium", classe)}>
      <Icone aria-hidden className="size-3.5 shrink-0" />
      {s.texto}
    </span>
  );
}

/**
 * Texto do selo para o leitor de tela, só quando o tom muda: «Faltam 3 anos»
 * virando «Faltam 3 anos e 1 mês» a cada tecla seria ruído. Vazio ao abrir.
 */
function useAnuncioDoTom(s: Selo | undefined): string {
  const [anuncio, setAnuncio] = useState({ tom: s?.tom, texto: "" });
  if (s && s.tom !== anuncio.tom) setAnuncio({ tom: s.tom, texto: s.texto });
  return anuncio.texto;
}

/**
 * O número que responde a pergunta da calculadora — um só por tela, grande,
 * com o selo em cima e uma frase dizendo o que ele significa (leitura direta:
 * a resposta primeiro, o detalhe depois).
 */
export function ResultadoPrincipal({
  ref,
  titulo,
  valor,
  selo: s,
  destaqueSecundario,
  children,
}: {
  /** Alvo de foco quando um aviso com botão some (ex.: "Tentar de novo" deu certo): o foco não cai no `body`. */
  ref?: Ref<HTMLElement>;
  titulo: string;
  valor: ReactNode;
  selo?: Selo;
  /** Métrica auxiliar alinhada à direita do número principal (ex.: "Em dinheiro de hoje"). */
  destaqueSecundario?: { rotulo: string; valor: ReactNode; tom?: "positivo" | "neutro" };
  children?: ReactNode;
}) {
  const anuncio = useAnuncioDoTom(s);
  const idTitulo = useId();
  return (
    <section
      aria-labelledby={idTitulo}
      ref={ref}
      tabIndex={ref ? -1 : undefined}
      className="flex flex-col gap-1.5 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-cta/60"
    >
      {s && <SeloResposta selo={s} />}
      <span aria-live="polite" className="sr-only">
        {anuncio}
      </span>
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
        <div aria-live="polite" aria-atomic="true">
          <p id={idTitulo} className="text-selo font-medium uppercase tracking-wider text-fg-muted">
            {titulo}
          </p>
          <p className="mt-0.5 font-mono text-4xl font-semibold tabular-nums tracking-tight text-fg">{valor}</p>
        </div>
        {destaqueSecundario && (
          <div className="flex flex-col sm:text-right">
            <span className="text-xs text-fg-subtle">{destaqueSecundario.rotulo}</span>
            <span
              className={cn(
                "font-mono text-lg font-semibold tabular-nums",
                destaqueSecundario.tom === "positivo" ? "text-positive" : "text-fg",
              )}
            >
              {destaqueSecundario.valor}
            </span>
          </div>
        )}
      </div>
      {children && <div className="text-sm text-fg-muted">{children}</div>}
    </section>
  );
}

/**
 * Um lado de uma comparação (SAC × Price, Amortizar × Investir). O lado
 * mais vantajoso "acende" com filete vertical e rótulo explícito — a vitória
 * nunca é dita só pela cor.
 */
export function LadoComparacao({
  titulo,
  valor,
  legenda,
  vencedor,
  children,
}: {
  titulo: string;
  valor: string;
  legenda: string;
  vencedor: boolean;
  children?: ReactNode;
}) {
  return (
    <section
      aria-label={vencedor ? `${titulo} — mais vantajoso` : titulo}
      className={cn(
        "rounded-lg border px-3.5 py-2",
        vencedor ? "border-positive/45 bg-surface" : "border-border-hover/60 bg-bg-elevated",
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs font-medium text-fg-muted">{titulo}</p>
        {vencedor && (
          <span className="rounded-full bg-positive/10 px-2 py-0.5 text-xs font-medium text-positive">
            Mais vantajoso
          </span>
        )}
      </div>
      <div className="mt-0.5 flex flex-wrap items-baseline gap-x-2">
        <p className="font-mono text-lg font-semibold tabular-nums text-fg">{valor}</p>
        <p className="text-xs text-fg-muted">{legenda}</p>
      </div>
      {children && <div className="mt-1.5 grid grid-cols-2 gap-x-4 gap-y-0.5 text-xs">{children}</div>}
    </section>
  );
}

/** Gaveta dobrável nativa para detalhes, notas e explicações secundárias. */
export function Gaveta({ titulo, children }: { titulo: string; children: ReactNode }) {
  return (
    <details className="group border-t border-border pt-3">
      <summary className="flex min-h-7 w-fit cursor-pointer list-none items-center gap-1.5 rounded text-sm text-fg-muted outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-cta/60 [&::-webkit-details-marker]:hidden">
        <ChevronRight aria-hidden="true" className="size-3 transition-transform duration-150 group-open:rotate-90 motion-reduce:transition-none" />
        {titulo}
      </summary>
      <div className="mt-2 flex flex-col gap-2 text-sm text-fg-muted">{children}</div>
    </details>
  );
}

/** Par rótulo/valor dentro de `LadoComparacao` ou de um cartão. */
export function Dado({ rotulo, valor }: { rotulo: string; valor: string }) {
  return (
    <div>
      <p className="text-fg-muted">{rotulo}</p>
      <p className="font-mono text-sm tabular-nums text-fg">{valor}</p>
    </div>
  );
}

/**
 * Casca do resultado: primeira conta → "Calculando…"; erro do Rust
 * (validação) → a mensagem dele; campo inválido → aviso, com o último
 * resultado ainda na tela, esmaecido, até a entrada voltar a ser válida.
 */
export function EstadoCalculo({
  temResultado,
  erro,
  entradaInvalida,
  atualizando,
  children,
}: {
  temResultado: boolean;
  erro: unknown;
  entradaInvalida: boolean;
  atualizando: boolean;
  children: ReactNode;
}) {
  const aviso = erro ? mensagemDeErro(erro) : entradaInvalida ? "Preencha os campos vazios ou marcados com alerta: só números, com vírgula nas casas (ex.: 1.500,25)." : null;
  return (
    <div aria-busy={atualizando} className="flex flex-col gap-4">
      {aviso && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <p role="alert" className="text-sm text-warning">
            {aviso}
          </p>
          <Button
            variant="outline"
            size="xs"
            className="min-h-7 focus-visible:ring-2 focus-visible:ring-cta/60"
            onClick={(e) => focarPrimeiroCampo(e.currentTarget, aviso)}
          >
            Ir ao campo
          </Button>
        </div>
      )}
      <p role="status" aria-live="polite" className={!temResultado && !aviso ? "text-sm text-fg-muted" : "sr-only"}>
        {!temResultado && !aviso ? "Calculando…" : ""}
      </p>
      {temResultado && (
        <div className={cn("flex flex-col gap-4 transition-opacity duration-150 motion-reduce:transition-none", aviso && "opacity-60")}>
          {children}
        </div>
      )}
    </div>
  );
}
