import { useIsMutating, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useHoje } from "@/hooks/useHoje";
import { backupDesatualizado } from "@/lib/backup";
import { invokeCommand } from "@/lib/tauri";
import type { BackupItem, BackupStatus } from "@/types/configuracoes";

export const QUERY_KEY_BACKUP_STATUS = ["backup", "status"] as const;
export const QUERY_KEY_BACKUPS = ["backup", "lista"] as const;
const QUERY_KEY = QUERY_KEY_BACKUP_STATUS;
const MUTATION_KEY_EXECUTAR = ["backup", "executar"] as const;
const MUTATION_KEY_RESTAURAR = ["backup", "restaurar"] as const;

export function useBackupStatus() {
  return useQuery({
    queryKey: QUERY_KEY,
    queryFn: () => invokeCommand<BackupStatus>("backup_status"),
  });
}

export function useBackups(ativo = true) {
  return useQuery({
    queryKey: QUERY_KEY_BACKUPS,
    queryFn: () => invokeCommand<BackupItem[]>("backup_listar"),
    enabled: ativo,
  });
}

/** true quando nunca houve backup ou o último passou do prazo (`backupDesatualizado`).
 * Lido pela seção de Backup (aviso) e pelo cabeçalho de Configurações. */
export function useBackupDesatualizado(): boolean {
  const { data: status } = useBackupStatus();
  const hoje = useHoje();
  return status != null && backupDesatualizado(status, hoje);
}

export function useBackupEscolherDestino() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => invokeCommand<BackupStatus>("backup_escolher_destino"),
    onSuccess: (status) => queryClient.setQueryData(QUERY_KEY, status),
  });
}

export function useBackupExecutar() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: MUTATION_KEY_EXECUTAR,
    /** O Rust devolve o status já com a data nova: grava direto no cache, sem refetch. */
    mutationFn: () => invokeCommand<BackupStatus>("backup_executar"),
    onSuccess: (status) => {
      queryClient.setQueryData(QUERY_KEY, status);
      queryClient.invalidateQueries({ queryKey: QUERY_KEY_BACKUPS });
    },
  });
}

export interface ParametrosRestaurarBackup {
  nome: string;
  pin?: string;
}

export function useRestaurarBackup() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: MUTATION_KEY_RESTAURAR,
    gcTime: 0,
    mutationFn: (parametros: ParametrosRestaurarBackup | string) => {
      const { nome, pin } = typeof parametros === "string" ? { nome: parametros, pin: undefined } : parametros;
      return invokeCommand<void>("backup_restaurar", pin !== undefined ? { nome, pin } : { nome });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: QUERY_KEY_BACKUPS });
      queryClient.invalidateQueries({ queryKey: QUERY_KEY_BACKUP_STATUS });
    },
  });
}

/** Backup em andamento em QUALQUER botão (faixa ou seção): os dois leem daqui e travam juntos. */
export function useBackupEmAndamento(): boolean {
  return useIsMutating({ mutationKey: MUTATION_KEY_EXECUTAR }) > 0;
}

export function useRestaurarEmAndamento(): boolean {
  return useIsMutating({ mutationKey: MUTATION_KEY_RESTAURAR }) > 0;
}
