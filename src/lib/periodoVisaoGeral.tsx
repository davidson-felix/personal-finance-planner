import { createContext, useContext, useMemo, type ReactNode } from "react";
import { useNavegacaoMes, type NavegacaoMes } from "@/hooks/useNavegacaoMes";

const PeriodoVisaoGeralContext = createContext<NavegacaoMes | null>(null);

/**
 * Compartilha a navegação de mês da casca (`Titlebar` H1 + M7) com a `VisaoGeral`.
 * Quando um componente/teste monta fora do `AppShell`, `usePeriodoVisaoGeral()`
 * devolve `null` para que `useVisaoGeral` caia no fallback isolado.
 */
export function PeriodoVisaoGeralProvider({ children }: { children: ReactNode }) {
  const nav = useNavegacaoMes();
  const valor = useMemo<NavegacaoMes>(
    () => ({
      ano: nav.ano,
      mes: nav.mes,
      anos: nav.anos,
      meses: nav.meses,
      hoje: nav.hoje,
      carregando: nav.carregando,
      erro: nav.erro,
      tentarDeNovo: nav.tentarDeNovo,
      vizinhoAnterior: nav.vizinhoAnterior,
      vizinhoSeguinte: nav.vizinhoSeguinte,
      irPara: nav.irPara,
      selecionarAno: nav.selecionarAno,
    }),
    [
      nav.ano,
      nav.mes,
      nav.anos,
      nav.meses,
      nav.hoje,
      nav.carregando,
      nav.erro,
      nav.tentarDeNovo,
      nav.vizinhoAnterior,
      nav.vizinhoSeguinte,
      nav.irPara,
      nav.selecionarAno,
    ],
  );

  return (
    <PeriodoVisaoGeralContext.Provider value={valor}>
      {children}
    </PeriodoVisaoGeralContext.Provider>
  );
}

/** Retorna o período compartilhado pela casca ou `null` se montado fora do provider. */
export function usePeriodoVisaoGeral(): NavegacaoMes | null {
  return useContext(PeriodoVisaoGeralContext);
}
