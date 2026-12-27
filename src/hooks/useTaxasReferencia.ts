import { useQuery } from "@tanstack/react-query";
import { invokeCommand } from "@/lib/tauri";
import type { TaxasReferencia } from "@/types/calculadoras";

/** Mesma validade do cache em disco (`taxas_referencia::VALIDADE_CACHE_HORAS`). */
export const VALIDADE_TAXAS_MS = 6 * 60 * 60 * 1000;

/**
 * CDI e poupança oficiais (SGS do Banco Central) para a comparação de Juros
 * Compostos. `ativa`: a sub-aba está aberta — ao reabri-la com os dados
 * vencidos (mais de 6 h), o TanStack pede de novo e o Rust só vai à rede se
 * o cache em disco também venceu. Sem rede nem cache o comando não falha:
 * volta `cdi`/`poupanca` nulos e a tela mostra "sem taxa hoje".
 * O cache vive o mesmo tempo que vale (sair da tela e voltar dentro de 6 h não refaz o pedido).
 */
export function useTaxasReferencia(ativa: boolean) {
  return useQuery({
    queryKey: ["taxas_referencia"],
    queryFn: () => invokeCommand<TaxasReferencia>("taxas_referencia"),
    enabled: ativa,
    staleTime: VALIDADE_TAXAS_MS,
    gcTime: VALIDADE_TAXAS_MS,
    refetchOnWindowFocus: false,
    retry: false,
  });
}
