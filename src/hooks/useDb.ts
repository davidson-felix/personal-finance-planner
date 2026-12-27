import { useMutation } from "@tanstack/react-query";
import { invokeCommand } from "@/lib/tauri";
import type { ExportarDadosResultado } from "@/types/domain";

/** Abre no Explorador a pasta onde `planejador.db` vive; falha volta como erro da mutation. */
export function useDbAbrirPasta() {
  return useMutation({
    mutationFn: () => invokeCommand<void>("db_abrir_pasta"),
  });
}

/**
 * Pede uma pasta e grava nela um CSV por view analítica e por log
 * append-only (`exportacao::dados_exportar_csv`). Cancelar volta `cancelado: true`.
 */
export function useDadosExportarCsv() {
  return useMutation({
    gcTime: 0,
    mutationFn: (pin?: string) => invokeCommand<ExportarDadosResultado>("dados_exportar_csv", { pin }),
  });
}
