import { type ReactNode, createContext, useContext, useState } from "react";

/**
 * Texto digitado em cada campo das calculadoras, por `calculadora` + `chave`.
 * Fica acima das abas para a Mesa ler os valores de uma calculadora nunca
 * aberta e para o valor sobreviver à calculadora desmontar. É uma loja com
 * assinatura por chave (lida via `useSyncExternalStore` em `useCampo`), não
 * estado de Context: digitar num campo re-renderiza só quem lê essa chave,
 * não as outras abas.
 */
interface LojaSimulacoes {
  /** `null` = nunca digitado: vale o padrão do campo. */
  ler(calculadora: string, chave: string): string | null;
  escrever(calculadora: string, chave: string, texto: string): void;
  assinar(calculadora: string, chave: string, aoMudar: () => void): () => void;
}

function nome(calculadora: string, chave: string): string {
  return `${calculadora}\u0000${chave}`;
}

function criarLojaSimulacoes(): LojaSimulacoes {
  const textos = new Map<string, string>();
  const ouvintes = new Map<string, Set<() => void>>();
  return {
    ler: (calculadora, chave) => textos.get(nome(calculadora, chave)) ?? null,
    escrever(calculadora, chave, texto) {
      const n = nome(calculadora, chave);
      if (textos.get(n) === texto) return;
      textos.set(n, texto);
      ouvintes.get(n)?.forEach((f) => f());
    },
    assinar(calculadora, chave, aoMudar) {
      const n = nome(calculadora, chave);
      const lista = ouvintes.get(n) ?? new Set();
      ouvintes.set(n, lista.add(aoMudar));
      return () => {
        lista.delete(aoMudar);
      };
    },
  };
}

const ContextoSimulacoes = createContext<LojaSimulacoes | null>(null);

export function SimulacoesProvider({ children }: { children: ReactNode }) {
  const [loja] = useState(criarLojaSimulacoes);
  return <ContextoSimulacoes.Provider value={loja}>{children}</ContextoSimulacoes.Provider>;
}

/** `null` fora do provedor (testes antigos que montam uma calculadora sozinha). */
export function useLojaSimulacoes(): LojaSimulacoes | null {
  return useContext(ContextoSimulacoes);
}
