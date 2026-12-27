import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useSyncExternalStore } from "react";
import { listen } from "@tauri-apps/api/event";
import { toast } from "sonner";
import { invokeCommand } from "@/lib/tauri";
import type {
  HistoricoConcluidoPayload,
  HistoricoProgressoPayload,
  MaterializacaoResultado,
  MigracaoJsonResultado,
} from "@/types/configuracoes";
import type { GastoMensal } from "@/types/domain";

export const QUERY_KEY_GASTOS = ["historico", "gastos-mensais"] as const;

/**
 * Sempre habilitada (não `enabled: false`) — `[]` cobre tanto "nunca
 * importou" quanto "importou e não achou nada"; o componente do gráfico usa
 * o mesmo empty-state pros dois casos.
 */
export function useHistoricoGastosMensais(habilitado = true) {
  return useQuery({
    queryKey: QUERY_KEY_GASTOS,
    queryFn: () => invokeCommand<GastoMensal[]>("migracao_historico_gastos_mensais"),
    enabled: habilitado,
  });
}

export function useMigracaoImportarJsonLegado() {
  const queryClient = useQueryClient();
  return useMutation({
    /** `null` = diálogo cancelado: nada foi gravado, nada a invalidar. */
    mutationFn: () => invokeCommand<MigracaoJsonResultado | null>("migracao_importar_json_legado"),
    onSuccess: (resultado) => {
      if (resultado == null) return;
      // overrides/avulsos/metas migrados afetam o que Extrato/Orçamentos
      // mostram pro mês corrente também (mesma tabela) — mesmas query keys
      // que useDataSave/useAvulsoCriar invalidam (useOrcamentoSave grava direto no cache).
      queryClient.invalidateQueries({ queryKey: ["scan"] });
      queryClient.invalidateQueries({ queryKey: ["orcamento"] });
    },
  });
}

export function useMigracaoMaterializarHistorico() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => invokeCommand<MaterializacaoResultado>("migracao_materializar_historico"),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: QUERY_KEY_GASTOS }),
  });
}

// ---------------------------------------------------------------------------
// Varredura histórica em segundo plano: estado GLOBAL (fora do React)
// ---------------------------------------------------------------------------

/**
 * Por que fora do React: a varredura roda no backend por minutos e o usuário
 * pode sair de Configurações no meio dela. Com `useState` dentro do hook, sair
 * da aba zerava `rodando` (botão reabilitado → segunda varredura em paralelo)
 * e o toast de conclusão se perdia. Aqui o estado vive no módulo, os eventos
 * são assinados UMA vez pelo AppShell (`useEscutaExtracaoHistorica`) e
 * qualquer tela lê via `useSyncExternalStore`.
 */
interface EstadoVarredura {
  rodando: boolean;
  progresso: HistoricoProgressoPayload | null;
  ultimoResultado: HistoricoConcluidoPayload | null;
}

const ESTADO_VARREDURA_INICIAL: EstadoVarredura = { rodando: false, progresso: null, ultimoResultado: null };
let estadoVarredura: EstadoVarredura = ESTADO_VARREDURA_INICIAL;
const ouvintesVarredura = new Set<() => void>();

/** Sobe a cada evento/clique: uma leitura de status que volta depois disso está velha e é descartada. */
let versaoVarredura = 0;

function atualizarVarredura(parcial: Partial<EstadoVarredura>) {
  versaoVarredura += 1;
  estadoVarredura = { ...estadoVarredura, ...parcial };
  ouvintesVarredura.forEach((ouvinte) => ouvinte());
}

function assinarVarredura(ouvinte: () => void) {
  ouvintesVarredura.add(ouvinte);
  return () => {
    ouvintesVarredura.delete(ouvinte);
  };
}

/** Só para testes: devolve o estado global ao inicial entre um caso e outro. */
export function redefinirVarreduraParaTestes() {
  estadoVarredura = ESTADO_VARREDURA_INICIAL;
  versaoVarredura = 0;
}

/** Relê no backend se há varredura rodando — ao montar o app e depois de um erro ao iniciar. */
function sincronizarStatusVarredura() {
  const versaoNoPedido = versaoVarredura;
  const aplicarSeAtual = (rodando: boolean) => {
    if (versaoVarredura === versaoNoPedido) atualizarVarredura({ rodando });
  };
  invokeCommand<boolean>("extracao_historica_status")
    .then(aplicarSeAtual)
    .catch((erro: unknown) => {
      console.error("[varredura] não foi possível ler o status no backend", erro);
      aplicarSeAtual(false);
    });
}

/**
 * Montado UMA vez no AppShell. Assina `historico:progresso` e
 * `historico:concluido`, hidrata `rodando` a partir do backend e mostra o toast
 * de conclusão em qualquer tela (o app continua usável durante a varredura).
 */
export function useEscutaExtracaoHistorica() {
  const queryClient = useQueryClient();

  useEffect(() => {
    sincronizarStatusVarredura();

    const pararProgresso = listen<HistoricoProgressoPayload>("historico:progresso", (evento) => {
      atualizarVarredura({ rodando: true, progresso: evento.payload });
    }).catch(() => null);
    const pararConcluido = listen<HistoricoConcluidoPayload>("historico:concluido", (evento) => {
      const resultado = evento.payload;
      atualizarVarredura({ rodando: false, progresso: null, ultimoResultado: resultado });
      queryClient.invalidateQueries({ queryKey: QUERY_KEY_GASTOS });
      // a extração grava valores e a decomposição do contracheque: Contas, Contracheque e a receita do mês recarregam
      queryClient.invalidateQueries({ queryKey: ["scan"] });
      queryClient.invalidateQueries({ queryKey: ["renda"] });
      if (resultado.ok) {
        toast.success(`Histórico atualizado: ${resultado.arquivosProcessados} arquivo(s) processado(s).`);
      } else {
        toast.error(resultado.erro ?? "Não foi possível processar o histórico.");
      }
    }).catch(() => null);

    return () => {
      void pararProgresso.then((parar) => parar?.()).catch(() => {});
      void pararConcluido.then((parar) => parar?.()).catch(() => {});
    };
  }, [queryClient]);
}

/** Progresso da fatura corrente. Só o componente da barra deve usar (é o que muda a cada fatura). */
export function useProgressoVarreduraHistorica() {
  return useSyncExternalStore(assinarVarredura, () => estadoVarredura.progresso);
}

/**
 * Dispara o backfill histórico (`iniciar_extracao_historica_background`, que
 * retorna na hora). `rodando` liga já no clique (`onMutate`) para impedir clique
 * duplo. Em erro (inclusive "já existe uma varredura em andamento"), relê o
 * status real no backend em vez de supor.
 */
export function useMigracaoExtracaoHistoricaBackground() {
  const rodando = useSyncExternalStore(assinarVarredura, () => estadoVarredura.rodando);
  const ultimoResultado = useSyncExternalStore(assinarVarredura, () => estadoVarredura.ultimoResultado);

  const iniciar = useMutation({
    mutationFn: () => invokeCommand<void>("iniciar_extracao_historica_background"),
    onMutate: () => atualizarVarredura({ rodando: true, progresso: null }),
    onError: () => sincronizarStatusVarredura(),
  });

  return { iniciar, rodando, ultimoResultado };
}
