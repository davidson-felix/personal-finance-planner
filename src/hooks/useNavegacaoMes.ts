import { useCallback, useState } from "react";
import { useHoje } from "./useHoje";
import { useScanListMonths, useScanListYears, useScanPeriodoAtualEm } from "./useScan";
import { escolherAnoInicial, escolherMesInicial } from "@/lib/periodoAtual";

export interface NavegacaoMes {
  ano: string | undefined;
  mes: string | undefined;
  anos: string[];
  meses: string[];
  hoje: Date;
  /** Ainda descobrindo o período: sem isso a tela pinta o mês "vazio" antes do dado chegar. */
  carregando: boolean;
  erro: unknown | null;
  tentarDeNovo: () => void;
  vizinhoAnterior: { ano: string | undefined; mes: string } | undefined;
  vizinhoSeguinte: { ano: string | undefined; mes: string } | undefined;
  irPara: (destino: { ano: string | undefined; mes: string } | undefined) => void;
  selecionarAno: (novoAno: string | null) => void;
}

/**
 * Navegação ‹ › de mês compartilhada entre Extrato e Orçamentos. Abre no
 * período atual (mês corrente se houver contas, senão o mais recente que
 * não seja futuro; senão o mais recente da lista).
 * Atravessa o ano: na ponta da lista o vizinho é o último/primeiro mês do
 * ano adjacente. Extraída de Extrato.tsx:66-94 sem mudança de comportamento.
 */
export function useNavegacaoMes(): NavegacaoMes {
  const hoje = useHoje();
  const periodoAtual = useScanPeriodoAtualEm(hoje);

  const [anoManual, setAnoManual] = useState<string | undefined>(undefined);
  const [mesManual, setMesManual] = useState<string | undefined>(undefined);

  const anosQuery = useScanListYears();
  const anos = anosQuery.data ?? [];

  const anoHoje = String(hoje.getFullYear());
  const anoInicial = escolherAnoInicial(anos, anoHoje, periodoAtual.ano);
  const ano = anoManual ?? anoInicial;

  const mesesQuery = useScanListMonths(ano);
  const meses = mesesQuery.data ?? [];

  const mesInicial = escolherMesInicial(meses, ano, hoje);
  const mes = mesManual ?? mesInicial;

  // ‹ › atravessam o ano: na ponta da lista, o vizinho é o último (ou o
  // primeiro) mês do ano com contas mais próximo. Os meses desse ano só são
  // consultados quando o mês atual está na ponta.
  const indiceMes = meses.indexOf(mes ?? "");
  const naPrimeira = indiceMes === 0;
  const naUltima = indiceMes >= 0 && indiceMes === meses.length - 1;
  const anoAnterior = ano ? anos.filter((a) => a < ano).sort().reverse()[0] : undefined;
  const anoSeguinte = ano ? anos.filter((a) => a > ano).sort()[0] : undefined;
  const mesesAnoAnterior = useScanListMonths(naPrimeira ? anoAnterior : undefined).data ?? [];
  const mesesAnoSeguinte = useScanListMonths(naUltima ? anoSeguinte : undefined).data ?? [];

  const vizinhoAnterior =
    indiceMes > 0
      ? { ano, mes: meses[indiceMes - 1] }
      : naPrimeira && anoAnterior && mesesAnoAnterior.length > 0
        ? { ano: anoAnterior, mes: mesesAnoAnterior[mesesAnoAnterior.length - 1] }
        : undefined;

  const vizinhoSeguinte =
    indiceMes >= 0 && indiceMes < meses.length - 1
      ? { ano, mes: meses[indiceMes + 1] }
      : naUltima && anoSeguinte && mesesAnoSeguinte.length > 0
        ? { ano: anoSeguinte, mes: mesesAnoSeguinte[0] }
        : undefined;

  const irPara = useCallback((destino: { ano: string | undefined; mes: string } | undefined) => {
    if (!destino) return;
    setAnoManual(destino.ano);
    setMesManual(destino.mes);
  }, []);

  const selecionarAno = useCallback((novoAno: string | null) => {
    setAnoManual(novoAno ?? undefined);
    setMesManual(undefined);
  }, []);

  const carregando = periodoAtual.isLoading || anosQuery.isLoading || mesesQuery.isLoading;
  const erro = anosQuery.error ?? mesesQuery.error ?? null;
  const tentarDeNovo = useCallback(() => {
    void anosQuery.refetch();
    void mesesQuery.refetch();
  }, [anosQuery, mesesQuery]);

  return {
    ano,
    mes,
    anos,
    meses,
    hoje,
    carregando,
    erro,
    tentarDeNovo,
    vizinhoAnterior,
    vizinhoSeguinte,
    irPara,
    selecionarAno,
  };
}
