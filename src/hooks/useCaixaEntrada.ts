import { useEffect } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { listen } from "@tauri-apps/api/event";
import { invokeCommand } from "@/lib/tauri";
import type { TipoPendente } from "@/types/proventos";
import type { MotivoCandidato } from "@/types/rendaExtra";
import type { LinhaReceitaExtraDto, TipoReceitaExtra } from "@/types/renda";

export interface RubricaDesconto {
  nome: string;
  categoria: string;
  valorCentavos: number;
}

/** Bruto, descontos e rubricas lidos do contracheque de pagamento (extrator schema 15+). */
export interface DecomposicaoContracheque {
  brutoCentavos: number | null;
  descontosCentavos: number | null;
  saudeCentavos: number;
  emprestimoCentavos: number;
  previdenciaCentavos: number;
  impostoCentavos: number;
  rubricas: RubricaDesconto[];
}

export interface Pendente {
  caminho: string;
  arquivo: string;
  motivo: string;
  /** Cópia de outro comprovante (duplicado, possível duplicado, conflito do Syncthing): pode ir para a Lixeira. */
  duplicado: boolean;
  nomeSugerido: string;
  valorCentavos: number | null;
  dataPagamento: string | null;
  destinatario: string | null;
  categoriaSugerida: string | null;
  naoGastoSugerido: boolean;
  tipo: TipoPendente;
  liquidoCentavos: number | null;
  mesReferencia: string | null;
  anoReferencia: string | null;
  /** Só o contracheque lido no schema 15+ traz; ausente ou null: o cartão mostra só o líquido. */
  decomposicao?: DecomposicaoContracheque | null;
  candidatoId?: number | null;
  motivoCandidato?: MotivoCandidato | null;
}

export interface Confirmacao {
  caminho: string;
  nome: string;
  valorCentavos: number;
  dataPagamento: string;
  naoGasto: boolean;
  categoria: string | null;
  lembrar: boolean;
  destinatario: string | null;
}

export interface Movido {
  id: number;
  destinoRelativo: string;
}

export interface Organizado {
  id: number;
  registradoEm: string;
  destino: string;
  tipo: "gasto" | "nao_gasto" | null;
  categoria: string | null;
  automatico: boolean;
  desfeito: boolean;
}

export interface ResumoTriagem {
  movidos: number;
  pendentes: number;
  aRetomar: number;
}

export type EstadoSincronia = "rodando" | "parado" | "semSyncthing";

const CHAVE = ["caixa"] as const;

/** Assina `caixa:atualizada` (triagem/confirmação no Rust) e recarrega a caixa. Montado uma vez, no AppShell. */
export function useCaixaEvento() {
  const queryClient = useQueryClient();
  useEffect(() => {
    const parar = listen("caixa:atualizada", () => {
      queryClient.invalidateQueries({ queryKey: CHAVE });
    }).catch(() => null);
    return () => {
      void parar.then((p) => p?.()).catch(() => {});
    };
  }, [queryClient]);
}

export function useCaixaPendentes() {
  return useQuery({
    queryKey: [...CHAVE, "pendentes"],
    queryFn: () => invokeCommand<Pendente[]>("caixa_pendentes"),
  });
}

export function useCaixaOrganizados(habilitado: boolean) {
  return useQuery({
    queryKey: [...CHAVE, "organizados"],
    queryFn: () => invokeCommand<Organizado[]>("caixa_organizados"),
    enabled: habilitado,
  });
}

export function useCaixaCategorias(habilitado: boolean) {
  return useQuery({
    queryKey: [...CHAVE, "categorias"],
    queryFn: () => invokeCommand<string[]>("caixa_categorias"),
    enabled: habilitado,
  });
}

function useMutacaoCaixa<A, R>(
  fn: (a: A) => Promise<R>,
  opcoes?: { mutationKey?: readonly unknown[]; invalidarScan?: boolean | ((resultado: R | undefined) => boolean) },
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: opcoes?.mutationKey,
    mutationFn: fn,
    onSettled: (resultado) => {
      queryClient.invalidateQueries({ queryKey: CHAVE });
      const deveInvalidarScan =
        typeof opcoes?.invalidarScan === "function" ? opcoes.invalidarScan(resultado) : (opcoes?.invalidarScan ?? false);
      if (deveInvalidarScan) {
        queryClient.invalidateQueries({ queryKey: ["scan"] });
      }
    },
  });
}

export function useCaixaConfirmar() {
  return useMutacaoCaixa(
    (confirmacao: Confirmacao) => invokeCommand<Movido>("caixa_confirmar", { confirmacao }),
    { invalidarScan: true },
  );
}

export function useCaixaLixeira() {
  return useMutacaoCaixa((caminho: string) => invokeCommand<null>("caixa_lixeira", { caminho }));
}

export function useCaixaTirarContracheque() {
  return useMutacaoCaixa((caminho: string) => invokeCommand<null>("caixa_tirar_contracheque", { caminho }));
}

export function useCaixaVoltarContracheque() {
  return useMutacaoCaixa((caminho: string) => invokeCommand<null>("caixa_voltar_contracheque", { caminho }));
}

export function useCaixaDesfazer() {
  return useMutacaoCaixa((id: number) => invokeCommand<string>("caixa_desfazer", { id }), { invalidarScan: true });
}

export interface RegistrarReceitaArgs {
  caminho: string;
  dataRecebimento: string;
  valorCentavos: number;
  descricao: string;
  tipo: TipoReceitaExtra;
}

export function useCaixaRegistrarReceita() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (args: RegistrarReceitaArgs) =>
      invokeCommand<LinhaReceitaExtraDto>("caixa_registrar_receita", { ...args }),
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ["caixa"] });
      queryClient.invalidateQueries({ queryKey: ["renda"] });
    },
  });
}

export const CHAVE_CAIXA_ORGANIZAR = ["caixa", "organizar"] as const;

/** Botão «Organizar comprovantes»: triagem na hora, relendo também o que a leitura não resolveu. */
export function useCaixaOrganizar() {
  return useMutacaoCaixa(() => invokeCommand<ResumoTriagem>("caixa_puxar_agora"), {
    mutationKey: CHAVE_CAIXA_ORGANIZAR,
    invalidarScan: (resumo) => (resumo?.movidos ?? 0) > 0,
  });
}

/** Segundos desde 1970 da última triagem da Caixa; 0 se ainda não houve nesta abertura. */
export function useCaixaUltimaTriagem() {
  return useQuery({
    queryKey: [...CHAVE, "ultima-triagem"],
    queryFn: () => invokeCommand<number>("caixa_ultima_triagem"),
    refetchInterval: 60_000,
  });
}

/** Estado do processo Syncthing no sistema (sem rede, sem abrir processos). */
export function useCaixaSincronia() {
  return useQuery({
    queryKey: [...CHAVE, "sincronia"],
    queryFn: () => invokeCommand<EstadoSincronia>("caixa_estado_sincronia"),
    refetchInterval: 60_000,
  });
}
