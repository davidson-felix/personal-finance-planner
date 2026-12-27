import { useMutation, useQueryClient } from "@tanstack/react-query";
import { invokeCommand } from "@/lib/tauri";
import type { ImportarResultado } from "@/types/domain";

interface AcaoResultado {
  ok: boolean;
  erro: string | null;
}

export function useFileOpen() {
  return useMutation({
    mutationFn: (caminho: string) => invokeCommand<AcaoResultado>("file_open", { caminho }),
  });
}

export function usePastaAbrirMes() {
  return useMutation({
    mutationFn: ({ ano, mes }: { ano: string; mes: string }) =>
      invokeCommand<AcaoResultado & { nivel: string | null }>("pasta_abrir_mes", { ano, mes }),
  });
}

export function usePastaAbrirAno() {
  return useMutation({
    mutationFn: (ano: string) => invokeCommand<AcaoResultado & { nivel: string | null }>("pasta_abrir_ano", { ano }),
  });
}

interface FalhaRemocao {
  caminho: string;
  erro: string;
}

interface RemocaoResultado {
  ok: boolean;
  erro: string | null;
  removidos: string[];
  falhas: FalhaRemocao[];
}

export function useContaRemoverArquivos() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (caminhos: string[]) => invokeCommand<RemocaoResultado>("conta_remover_arquivos", { caminhos }),
    onSuccess: (resultado) => {
      if (resultado.removidos.length > 0) {
        queryClient.invalidateQueries({
          predicate: (q) =>
            q.queryKey[0] === "scan" && q.queryKey[1] !== "years" && q.queryKey[1] !== "months",
        });
      }
    },
  });
}

/**
 * Importa arquivos soltos via drag-and-drop (paths reais, vindos do evento
 * nativo do webview — não `File.path`, que o navegador não expõe) para
 * `<raiz>/<ano>/Contas/<MES>/`, roda a extração naquele mês e devolve as
 * contas tocadas prontas pro modal de confirmação.
 */
export function useDocsImportar() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ caminhos, ano, mes }: { caminhos: string[]; ano: string; mes: string }) =>
      invokeCommand<ImportarResultado>("docs_importar", { caminhos, ano, mes }),
    onSuccess: (resultado) => {
      if (resultado.ok) {
        queryClient.invalidateQueries({ queryKey: ["scan"] });
      }
    },
  });
}

interface EscolhaArquivos {
  cancelado: boolean;
  caminhos: string[];
}

/**
 * Seletor nativo de arquivos (alternativa de teclado ao arrastar). Não é
 * mutation: com o diálogo do Windows aberto a microbarra não deve acender.
 */
export function escolherArquivosParaImportar() {
  return invokeCommand<EscolhaArquivos>("docs_escolher_arquivos");
}
