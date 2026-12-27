import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { invokeCommand } from "@/lib/tauri";
import type { EmissorSenhaPdf, SalvarSenhaPdfResultado } from "@/types/configuracoes";

const QUERY_KEY = ["senhas-pdf"] as const;

/** Só rótulo e padrão — a senha fica no cofre do Windows e nunca volta ao renderer. */
export function useSenhasPdfListar() {
  return useQuery({
    queryKey: QUERY_KEY,
    queryFn: () => invokeCommand<EmissorSenhaPdf[]>("senhas_pdf_listar"),
  });
}

export interface SalvarSenhaPdfInput {
  /** Presente = substituir a senha de um emissor já salvo. */
  id?: string;
  rotulo: string;
  padrao: string;
  senha: string;
}

/** Grava no cofre e reprocessa só os PDFs daquele padrão (ver `extracao/senhas.rs`). */
export function useSenhasPdfSalvar() {
  const queryClient = useQueryClient();
  return useMutation({
    gcTime: 0,
    mutationFn: (dados: SalvarSenhaPdfInput) =>
      invokeCommand<SalvarSenhaPdfResultado>("senhas_pdf_salvar", { ...dados }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: QUERY_KEY });
      queryClient.invalidateQueries({ queryKey: ["scan"] });
      queryClient.invalidateQueries({ queryKey: ["extracao", "status"] });
    },
  });
}

export function useSenhasPdfRemover() {
  const queryClient = useQueryClient();
  return useMutation({
    gcTime: 0,
    mutationFn: (id: string) => invokeCommand<void>("senhas_pdf_remover", { id }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: QUERY_KEY });
      queryClient.invalidateQueries({ queryKey: ["extracao", "status"] });
    },
  });
}
