import { useMutation } from "@tanstack/react-query";
import { invokeCommand } from "@/lib/tauri";
import type { ExportarResultado } from "@/types/domain";

export function useRelatorioExportarMes() {
  return useMutation({
    gcTime: 0,
    mutationFn: ({ ano, mes, formato, pin }: { ano: string; mes: string; formato: "txt" | "csv"; pin?: string }) =>
      invokeCommand<ExportarResultado>("relatorio_exportar_mes", { ano, mes, formato, pin }),
  });
}
