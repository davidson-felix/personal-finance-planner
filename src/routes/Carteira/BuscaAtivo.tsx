import { memo, useMemo, useState } from "react";
import { Command, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { TERMO_MINIMO_BUSCA, useBuscarAtivos } from "@/hooks/usePortfolio";
import type { MoedaAtivo, PosicaoComCotacao, TipoAtivo } from "@/types/domain";
import { TIPO_LABEL } from "./tiposAtivo";

/** O que a escolha preenche no formulário; `tipo`/`moeda` ausentes = digitado à mão. */
export interface EscolhaAtivo {
  ticker: string;
  tipo?: TipoAtivo;
  moeda?: MoedaAtivo;
  nome?: string;
}

/** Quantos ativos da própria carteira aparecem antes dos resultados da rede. */
const MAX_DA_CARTEIRA = 3;

function daCarteira(posicoes: readonly PosicaoComCotacao[], termo: string): PosicaoComCotacao[] {
  const procurado = termo.trim().toUpperCase();
  if (procurado === "") return [];
  const vistos = new Set<string>();
  const achados: PosicaoComCotacao[] = [];
  for (const p of posicoes) {
    if (p.tipo === "tesouro_direto" || vistos.has(p.ticker) || !p.ticker.includes(procurado)) continue;
    vistos.add(p.ticker);
    achados.push(p);
    if (achados.length === MAX_DA_CARTEIRA) break;
  }
  return achados;
}

/**
 * Campo de ativo com sugestões ao digitar: primeiro o que já está na
 * carteira (sem IPC), depois até 6 resultados do Yahoo, e por último
 * "usar como digitado" — sem rede ou sem resultado, nunca trava. O texto
 * digitado já vale como código; escolher uma sugestão também acerta tipo
 * e moeda.
 */
export const BuscaAtivo = memo(function BuscaAtivo({
  id = "busca-ativo-input",
  valor,
  onValorChange,
  onEscolher,
  posicoes,
  inputRef,
}: {
  id?: string;
  valor: string;
  onValorChange: (texto: string) => void;
  onEscolher: (escolha: EscolhaAtivo) => void;
  posicoes: readonly PosicaoComCotacao[];
  inputRef?: React.Ref<HTMLInputElement>;
}) {
  const [aberta, setAberta] = useState(false);
  const busca = useBuscarAtivos(aberta ? valor : "");
  const locais = useMemo(() => daCarteira(posicoes, valor), [posicoes, valor]);
  const digitado = valor.trim().toUpperCase();
  const resultados = (busca.data ?? []).filter((s) => !locais.some((p) => p.ticker === s.simbolo));

  function escolher(escolha: EscolhaAtivo) {
    onValorChange(escolha.ticker);
    onEscolher(escolha);
    setAberta(false);
  }

  const totalSugestoes = locais.length + resultados.length;
  let mensagemStatus = "";
  if (aberta && digitado !== "") {
    if (busca.isFetching) {
      mensagemStatus = "Buscando ativos…";
    } else if (digitado.length >= TERMO_MINIMO_BUSCA && busca.isError) {
      mensagemStatus = "Busca indisponível. Use o código digitado.";
    } else if (digitado.length >= TERMO_MINIMO_BUSCA && busca.data && resultados.length === 0 && locais.length === 0) {
      mensagemStatus = "Nenhum resultado encontrado. Use o código digitado.";
    } else if (totalSugestoes > 0) {
      mensagemStatus = `${totalSugestoes} ${totalSugestoes === 1 ? "sugestão disponível" : "sugestões disponíveis"}.`;
    }
  }

  return (
    <Command
      label="Buscar ativo"
      shouldFilter={false}
      onBlur={(e) => {
        if (!(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget)) {
          setAberta(false);
        }
      }}
      className="rounded-lg border border-field-border bg-transparent"
    >
      <CommandInput
        ref={inputRef}
        id={id}
        aria-label="Buscar ativo"
        placeholder="Código ou nome: PETR4, Apple, Bitcoin…"
        value={valor}
        onValueChange={(texto) => {
          onValorChange(texto);
          setAberta(texto.trim() !== "");
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
          // Esc fecha só a lista; o segundo Esc fecha o diálogo.
          if (e.key === "Escape" && aberta) {
            e.preventDefault();
            e.stopPropagation();
            setAberta(false);
          } else if ((e.key === "ArrowDown" || e.key === "ArrowUp") && !aberta && digitado !== "") {
            setAberta(true);
          }
        }}
      />
      <div role="status" aria-live="polite" className="sr-only">
        {mensagemStatus}
      </div>
      {aberta && digitado !== "" && (
        <CommandList
          aria-busy={busca.isFetching || undefined}
          onMouseDown={(e) => e.preventDefault()}
          className="max-h-64"
        >
          {locais.length > 0 && (
            <CommandGroup heading="Na carteira">
              {locais.map((p) => (
                <CommandItem
                  key={`local-${p.ticker}`}
                  value={`local-${p.ticker}`}
                  onSelect={() => escolher({ ticker: p.ticker, tipo: p.tipo, moeda: p.moeda })}
                >
                  <span className="font-mono tabular-nums">{p.ticker}</span>
                  <span className="ml-auto text-xs text-fg-muted">{TIPO_LABEL[p.tipo]}</span>
                </CommandItem>
              ))}
            </CommandGroup>
          )}
          {digitado.length >= TERMO_MINIMO_BUSCA && (
            <CommandGroup heading="Resultados">
              {busca.isFetching && resultados.length === 0 && (
                <p className="px-2 py-1.5 text-xs text-fg-muted">Buscando…</p>
              )}
              {busca.isError && (
                <p className="px-2 py-1.5 text-xs text-fg-muted">Busca indisponível agora. Use o código digitado.</p>
              )}
              {!busca.isFetching && !busca.isError && busca.data && resultados.length === 0 && (
                <p className="px-2 py-1.5 text-xs text-fg-muted">Nada encontrado. Use o código digitado.</p>
              )}
              {resultados.map((s) => (
                <CommandItem
                  key={s.simbolo}
                  value={s.simbolo}
                  onSelect={() => escolher({ ticker: s.simbolo, tipo: s.tipo, moeda: s.moeda, nome: s.nome })}
                >
                  <span className="font-mono tabular-nums">{s.simbolo}</span>
                  <span className="truncate text-fg-muted">{s.nome}</span>
                  <span className="ml-auto shrink-0 text-xs text-fg-muted">
                    {TIPO_LABEL[s.tipo]} · {s.bolsa}
                  </span>
                </CommandItem>
              ))}
            </CommandGroup>
          )}
          <CommandGroup>
            <CommandItem value={`digitado-${digitado}`} onSelect={() => escolher({ ticker: digitado })}>
              Usar “{digitado}” como digitado
            </CommandItem>
          </CommandGroup>
        </CommandList>
      )}
    </Command>
  );
});
