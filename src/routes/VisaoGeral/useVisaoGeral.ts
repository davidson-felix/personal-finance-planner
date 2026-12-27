import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useScanPeriodoAtualEm, useVisaoGeralScan } from "@/hooks/useScan";
import { useOrcamentoRead } from "@/hooks/useOrcamento";
import { useReceitaDoMes } from "@/hooks/useRenda";
import { useHoje } from "@/hooks/useHoje";
import { calcularCapacidadeAporte, somarRealizado } from "@/lib/orcamento";
import { ehAnulada, estaPaga, ordenarContasDoMes } from "@/lib/contas";
import { filaAgora } from "@/lib/filaAgora";
import { mediaGastoMensal } from "@/lib/kpis";
import { mensagemDeErro } from "@/lib/erros";
import { MESES_LABEL } from "@/lib/format";
import { usePeriodoVisaoGeral } from "@/lib/periodoVisaoGeral";
import type { ContaSaida } from "@/types/domain";

// Referências estáveis para `?? []` — evita criar array novo a cada render,
// o que sujaria as deps de useMemo/React.memo dos consumidores.
const SEM_CONTAS: ContaSaida[] = [];
const SEM_METAS: Record<string, number> = {};
const SEM_PULADOS: ReadonlySet<string> = new Set();

/** Todas as consultas e derivações da Visão Geral — a rota só compõe a tela. */
export function useVisaoGeral() {
  const periodoContexto = usePeriodoVisaoGeral();
  const hojeLocal = useHoje();
  const hoje = periodoContexto?.hoje ?? hojeLocal;
  const periodoFallback = useScanPeriodoAtualEm(hoje);
  const ano = periodoContexto ? periodoContexto.ano : periodoFallback.ano;
  const mes = periodoContexto ? periodoContexto.mes : periodoFallback.mes;
  const anos = periodoContexto ? periodoContexto.anos : periodoFallback.anos;
  const scanQuery = useVisaoGeralScan(ano, mes);
  const orcamentoQuery = useOrcamentoRead();
  const queryClient = useQueryClient();

  // O Rust totaliza o ano com o "hoje" da varredura; na virada do dia a varredura
  // é refeita para totais e gráfico acompanharem o que a tela já recalcula.
  const dia = hoje.toDateString();
  const diaVisto = useRef(dia);
  useEffect(() => {
    if (diaVisto.current === dia) return;
    diaVisto.current = dia;
    // Invalida toda a família `scan` (years, months e visao-geral) para refletir viradas de mês/ano.
    void queryClient.invalidateQueries({ queryKey: ["scan"] });
    // `renda_do_ano` também usa a data do Rust para decidir se a receita prevista ainda vale.
    void queryClient.invalidateQueries({ queryKey: ["renda", "ano"] });
  }, [dia, queryClient]);

  const contas = scanQuery.data?.contasDoMes ?? SEM_CONTAS;
  const totaisAno = scanQuery.data?.totais;
  const { receitaComRendaExtraCentavos: receita, carregando: carregandoRenda } = useReceitaDoMes(
    ano,
    mes,
    orcamentoQuery.data?.receitaMensalPrevista ?? null,
  );

  const totalRealizado = useMemo(() => somarRealizado(contas, hoje), [contas, hoje]);
  const periodoChave = `${ano ?? ""}-${mes ?? ""}`;
  // «Pular por agora» e «priorizar» valem só nesta visita ao período atual.
  const [puladosEstado, setPuladosEstado] = useState<{ periodo: string; ids: ReadonlySet<string> }>({
    periodo: "",
    ids: SEM_PULADOS,
  });
  const [priorizadaEstado, setPriorizadaEstado] = useState<{ periodo: string; id: string } | null>(null);
  const pulados = puladosEstado.periodo === periodoChave ? puladosEstado.ids : SEM_PULADOS;
  const priorizadaId = priorizadaEstado?.periodo === periodoChave ? priorizadaEstado.id : null;

  const contasRef = useRef(contas);
  useEffect(() => {
    contasRef.current = contas;
  }, [contas]);

  const fila = useMemo(() => {
    const base = filaAgora(contas, hoje, pulados);
    if (!priorizadaId) return base;
    const alvo = contas.find((c) => c.id === priorizadaId && !ehAnulada(c) && !estaPaga(c));
    if (!alvo || base.foco?.id === alvo.id) return base;
    const restantes = ordenarContasDoMes(
      contas.filter((c) => !ehAnulada(c) && !estaPaga(c) && c.id !== alvo.id),
      hoje,
    );
    const seguintes = [
      ...restantes.filter((c) => !pulados.has(c.id)),
      ...restantes.filter((c) => pulados.has(c.id)),
    ];
    return {
      ...base,
      foco: alvo,
      depois: seguintes.slice(0, 3),
    };
  }, [contas, hoje, pulados, priorizadaId]);

  const pular = useCallback(
    (id: string) => {
      setPriorizadaEstado(null);
      setPuladosEstado((atual) => {
        const idsAtuais = atual.periodo === periodoChave ? atual.ids : SEM_PULADOS;
        const pendentes = contasRef.current.filter((c) => !ehAnulada(c) && !estaPaga(c));
        const todosJaPulados = pendentes.length > 0 && pendentes.every((c) => idsAtuais.has(c.id));
        if (idsAtuais.has(id) || todosJaPulados) {
          return { periodo: periodoChave, ids: new Set([id]) };
        }
        return { periodo: periodoChave, ids: new Set(idsAtuais).add(id) };
      });
    },
    [periodoChave],
  );

  const priorizar = useCallback(
    (id: string) => {
      setPriorizadaEstado({ periodo: periodoChave, id });
      setPuladosEstado((atual) => {
        if (atual.periodo !== periodoChave || !atual.ids.has(id)) return atual;
        const proximo = new Set(atual.ids);
        proximo.delete(id);
        return { periodo: periodoChave, ids: proximo };
      });
    },
    [periodoChave],
  );

  const mediaGasto = useMemo(
    () => (mes != null && totaisAno ? mediaGastoMensal(totaisAno, mes) : null),
    [totaisAno, mes],
  );

  // Falha de leitura não é "mês vazio": sem este estado a tela convidaria a lançar
  // de novo contas que existem, só não puderam ser lidas.
  const erroPeriodo = periodoContexto ? periodoContexto.erro : periodoFallback.erro;
  const erroBruto = erroPeriodo ?? scanQuery.error;
  const [erroRetido, setErroRetido] = useState<unknown>(null);
  const [refazendoManual, setRefazendoManual] = useState(false);
  const refazendoRef = useRef(false);
  const erroLeitura = erroBruto ?? erroRetido;
  const tentarDeNovo = useCallback(() => {
    if (refazendoRef.current) return;
    refazendoRef.current = true;
    setErroRetido(erroBruto);
    setRefazendoManual(true);
    const promessa = erroPeriodo
      ? periodoContexto
        ? Promise.resolve(periodoContexto.tentarDeNovo())
        : periodoFallback.refazer()
      : scanQuery.refetch();
    void promessa.finally(() => {
      refazendoRef.current = false;
      setRefazendoManual(false);
      setErroRetido(null);
    });
  }, [erroBruto, erroPeriodo, periodoContexto, periodoFallback, scanQuery]);
  const refazendo = refazendoManual || (erroLeitura != null && scanQuery.isFetching);

  const carregandoPeriodo = periodoContexto ? periodoContexto.carregando : periodoFallback.isLoading;
  const carregandoContas = carregandoPeriodo || scanQuery.isLoading;
  const carregando =
    carregandoPeriodo || scanQuery.isLoading || orcamentoQuery.isLoading || carregandoRenda;
  const semDados = !carregandoPeriodo && (anos.length === 0 || mes === undefined);
  const nomeMes = mes ? (MESES_LABEL[mes.toUpperCase()] ?? mes) : "";

  return {
    tituloPeriodo: nomeMes && ano ? `${nomeMes} de ${ano}` : (ano ?? "Visão Geral"),
    ano,
    mes,
    nomeMes,
    hoje,
    carregando,
    carregandoContas,
    erroLeitura: erroLeitura == null ? null : mensagemDeErro(erroLeitura),
    refazendo,
    tentarDeNovo,
    semDados,
    contas,
    fila,
    pular,
    priorizar,
    // O mês fechado (pago + pendente) contra a receita. `null` enquanto qualquer consulta
    // carrega: valores parciais mostrariam a receita cheia antes de abater as contas.
    // Sem receita configurada também `null` — nunca 0 fabricado.
    sobraCentavos: carregando ? null : calcularCapacidadeAporte(receita, totalRealizado),
    analises: {
      contas,
      metas: orcamentoQuery.data?.metas ?? SEM_METAS,
      totaisAno,
      ano,
      mes,
      mediaGasto,
      hoje,
    },
  };
}
