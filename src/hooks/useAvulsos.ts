import { useMutation, useQueryClient } from "@tanstack/react-query";
import { invokeCommand } from "@/lib/tauri";

interface AvulsoCriarResultado {
  ok: boolean;
  erro: string | null;
  id: string | null;
}

export interface AvulsoRemoverResultado {
  ok: boolean;
  erro: string | null;
}

export interface NovoAvulso {
  valorCentavos: number;
  categoria?: string;
  ano: string;
  mes: string;
  descricao?: string;
}

export function useAvulsoCriar() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (novo: NovoAvulso) => invokeCommand<AvulsoCriarResultado>("avulso_criar", { ...novo }),
    onSuccess: (resultado) => {
      if (resultado.ok) {
        queryClient.invalidateQueries({ queryKey: ["scan"] });
      }
    },
  });
}

export function useAvulsoRemover() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => invokeCommand<AvulsoRemoverResultado>("avulso_remover", { id }),
    onSuccess: (resultado) => {
      if (resultado.ok) {
        queryClient.invalidateQueries({ queryKey: ["scan"] });
      }
    },
  });
}
