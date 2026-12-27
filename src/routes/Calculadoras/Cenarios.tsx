import { Check, Info, Minus, SlidersHorizontal, X, type LucideIcon } from "lucide-react";
import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverDescription, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import { usePrivacidade } from "@/hooks/usePrivacidade";
import { cn } from "@/lib/utils";
import { ALAVANCAS, type CalculadoraComAlavanca, type EntradasComAlavanca, type SentidoAlavanca } from "./alavancas";
import { CENARIOS, type ColunaCenario, lerCenarios, loteCenarios, perguntaCenario } from "./tabelaCenarios";
import { type EstadoCampo, textoDoCampo } from "./useCampo";
import { useRespostasCenarios } from "./useAlavancas";

const ESTILO_SENTIDO: Record<SentidoAlavanca, { Icone: LucideIcon; palavra: string; classe: string }> = {
  ajuda: { Icone: Check, palavra: "ajuda", classe: "text-positive" },
  atrapalha: { Icone: X, palavra: "atrapalha", classe: "text-negative" },
  nao_muda: { Icone: Minus, palavra: "não muda", classe: "text-fg-muted" },
  muda: { Icone: Info, palavra: "muda", classe: "text-fg-muted" },
};

function Coluna({ coluna, nomeCampo, aoUsar }: { coluna: ColunaCenario; nomeCampo: string; aoUsar: () => void }) {
  const idTitulo = useId();
  const estilo = coluna.comparacao ? ESTILO_SENTIDO[coluna.comparacao.sentido] : null;
  const atual = coluna.nome === "atual";
  return (
    <section
      aria-labelledby={idTitulo}
      className={cn(
        "flex min-w-0 flex-col gap-1.5 rounded-card border p-3.5",
        atual ? "border-border-hover bg-surface-hover" : "border-border bg-bg-elevated",
      )}
    >
      <h3 id={idTitulo} className="text-selo font-semibold uppercase tracking-wider text-fg-muted">
        {coluna.titulo}
      </h3>
      <p className="text-xs text-fg-muted">
        {nomeCampo.charAt(0).toUpperCase() + nomeCampo.slice(1)}:{" "}
        <span className="font-mono tabular-nums text-fg">{coluna.campo}</span>
      </p>
      <p className="font-mono text-base font-semibold tabular-nums text-fg">{coluna.resposta}</p>
      {coluna.comparacao && estilo && (
        <p className="text-xs text-fg">
          <span className={cn("mr-1 inline-flex items-center gap-1 font-medium", estilo.classe)}>
            <estilo.Icone aria-hidden className="size-3 shrink-0" />
            {estilo.palavra}
          </span>
          {coluna.comparacao.texto}
        </p>
      )}
      {atual ? (
        <p className="mt-auto pt-1 text-xs text-fg-muted">O que está nos campos</p>
      ) : (
        !coluna.invalida && (
          <Button
            type="button"
            variant="outline"
            size="xs"
            aria-label={`Usar este: ${nomeCampo} de ${coluna.campo}`}
            onClick={aoUsar}
            className="mt-auto min-h-7 self-start border-field-border focus-visible:ring-2 focus-visible:ring-cta/60"
          >
            Usar este
          </Button>
        )
      )}
    </section>
  );
}

/**
 * Cenários (Opção 3): botão discreto no topo direito ao lado de Recentes;
 * abre um popover largo com 3 colunas (Menos | Seu número | Mais) sem empurrar
 * o gráfico. Só consulta o Rust quando aberto.
 */
export function Cenarios<C extends CalculadoraComAlavanca>({
  calculadora,
  entrada,
  campo,
}: {
  calculadora: C;
  entrada: EntradasComAlavanca[C] | null;
  /** O campo da tela que o Cenário varia: «Usar este» escreve nele. */
  campo: EstadoCampo;
}) {
  usePrivacidade();
  const [aberta, setAberta] = useState(false);
  const definicao = CENARIOS[calculadora];
  const { lote, isError, emDia } = useRespostasCenarios(
    ALAVANCAS[calculadora].comando,
    entrada,
    (e) => loteCenarios(calculadora, e),
    aberta,
  );
  const colunas = lote && emDia ? lerCenarios(calculadora, lote.entrada, lote.respostas) : [];

  function usar(coluna: ColunaCenario) {
    campo.definir(textoDoCampo(definicao.tipo, coluna.valor));
    setAberta(false);
  }

  const carregando = entrada !== null && !emDia && !isError;
  const falhou = isError || (entrada !== null && emDia && colunas.length === 0);

  let corpo;
  if (entrada === null) corpo = <p className="text-sm text-fg-muted">Preencha seus números para comparar.</p>;
  else if (colunas.length > 0) {
    corpo = (
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        {colunas.map((c) => (
          <Coluna key={c.nome} coluna={c} nomeCampo={definicao.nome} aoUsar={() => usar(c)} />
        ))}
      </div>
    );
  } else if (falhou) corpo = <p role="alert" className="text-sm text-warning">Não deu para calcular os cenários. Mude um número para tentar de novo.</p>;
  else corpo = null;

  return (
    <Popover open={aberta} onOpenChange={setAberta} modal="trap-focus">
      <PopoverTrigger
        render={
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-8 gap-1.5 border-field-border bg-bg-elevated text-xs text-fg-muted hover:text-fg focus-visible:ring-2 focus-visible:ring-cta/60"
          >
            <SlidersHorizontal aria-hidden="true" className="size-3.5" />
            Cenários
          </Button>
        }
      />
      <PopoverContent align="end" aria-busy={carregando || undefined} className="w-[38rem] max-w-[calc(100vw-2rem)] gap-3 p-4">
        <div className="flex items-start justify-between gap-2">
          <div>
            <PopoverTitle className="text-sm text-fg">{perguntaCenario(calculadora)}</PopoverTitle>
            <PopoverDescription className="text-xs text-fg-muted">
              Compare menos, seu valor atual e mais — clique em «Usar este» para aplicar.
            </PopoverDescription>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="Fechar cenários"
            onClick={() => setAberta(false)}
            className="shrink-0 text-fg-muted hover:text-fg focus-visible:ring-2 focus-visible:ring-cta/60"
          >
            <X aria-hidden="true" className="size-3.5" />
          </Button>
        </div>
        <p role="status" aria-live="polite" className={carregando ? "text-sm text-fg-muted" : "sr-only"}>
          {carregando ? "Calculando…" : ""}
        </p>
        {corpo}
      </PopoverContent>
    </Popover>
  );
}
