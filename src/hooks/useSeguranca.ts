import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { invokeCommand } from "@/lib/tauri";
import { QUERY_KEY_PROTECAO } from "@/hooks/useProtecao";
import type { SegurancaLeitura } from "@/types/configuracoes";

const QUERY_KEY = ["seguranca"] as const;

/** Só `ativo` e o tempo de auto-trava — salt e hash nunca saem do backend. */
export function useSegurancaRead() {
  return useQuery({
    queryKey: QUERY_KEY,
    queryFn: () => invokeCommand<SegurancaLeitura>("seguranca_read"),
  });
}

/** PBKDF2 e comparação em tempo constante acontecem no Rust (`seguranca/cofre.rs`). */
export function useSegurancaVerificar() {
  return useMutation({
    gcTime: 0,
    mutationFn: (senha: string) => invokeCommand<boolean>("seguranca_verificar", { senha }),
  });
}

export interface SegurancaDefinirInput {
  senhaNova: string;
  /** Obrigatória quando o bloqueio já está ativo (trocar a senha). */
  senhaAtual?: string;
}

export function useSegurancaDefinir() {
  const queryClient = useQueryClient();
  return useMutation({
    gcTime: 0,
    mutationFn: (dados: SegurancaDefinirInput) => invokeCommand<void>("seguranca_definir", { dados }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: QUERY_KEY });
      queryClient.invalidateQueries({ queryKey: QUERY_KEY_PROTECAO });
    },
  });
}

export function useSegurancaDesativar() {
  const queryClient = useQueryClient();
  return useMutation({
    gcTime: 0,
    mutationFn: (senhaAtual: string) => invokeCommand<void>("seguranca_desativar", { senhaAtual }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: QUERY_KEY });
      queryClient.invalidateQueries({ queryKey: QUERY_KEY_PROTECAO });
    },
  });
}

export function useRecuperacaoGerar() {
  const queryClient = useQueryClient();
  return useMutation({
    gcTime: 0,
    mutationFn: (senhaAtual: string) =>
      invokeCommand<string>("seguranca_recuperacao_gerar", { senhaAtual }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: QUERY_KEY }),
  });
}

export interface SegurancaRecuperarInput {
  codigo: string;
  senhaNova: string;
}

export function useRecuperarPin() {
  const queryClient = useQueryClient();
  return useMutation({
    gcTime: 0,
    mutationFn: (dados: SegurancaRecuperarInput) =>
      invokeCommand<string>("seguranca_recuperar", { dados }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: QUERY_KEY });
      queryClient.invalidateQueries({ queryKey: QUERY_KEY_PROTECAO });
    },
  });
}

export function useRecuperacaoDesativar() {
  const queryClient = useQueryClient();
  return useMutation({
    gcTime: 0,
    mutationFn: (senhaAtual: string) =>
      invokeCommand<void>("seguranca_recuperacao_desativar", { senhaAtual }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: QUERY_KEY }),
  });
}

export interface SegurancaOpcoesInput {
  limiteAtivo?: boolean;
  exportarPedePin?: boolean;
  senhaAtual?: string;
}

export function useOpcoesSeguranca() {
  const queryClient = useQueryClient();
  return useMutation({
    gcTime: 0,
    mutationFn: (dados: SegurancaOpcoesInput) =>
      invokeCommand<void>("seguranca_opcoes_definir", { dados }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: QUERY_KEY }),
  });
}
