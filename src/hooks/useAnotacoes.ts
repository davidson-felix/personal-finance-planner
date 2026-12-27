import { useEffect, useRef } from "react";
import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { listen } from "@tauri-apps/api/event";
import { invokeCommand } from "@/lib/tauri";
import type { AnotacoesLeitura, AnotacoesMeses, AnotacoesOperacao, AnotacoesVersoes, StatusAnotacao } from "@/types/domain";

const QUERY_KEY = ["anotacoes"] as const;

/**
 * Lê (ou descobre) o arquivo vivo. Assina o evento `anotacoes:atualizadas`
 * emitido pelo vigia (Rust) quando o arquivo muda por fora — Bloco de
 * Notas, sincronização de nuvem — e invalida a query pra tela recarregar
 * sozinha, mesmo comportamento do `aoMudarAnotacoes` do app original.
 */
export function useAnotacoesLer(mes?: string | null) {
  const queryClient = useQueryClient();
  const competenciaAnteriorRef = useRef<string | null>(null);

  useEffect(() => {
    const unlisten = listen("anotacoes:atualizadas", () => {
      void queryClient.invalidateQueries({ queryKey: QUERY_KEY, exact: true });
      if (mes) void queryClient.invalidateQueries({ queryKey: ["anotacoes", mes], exact: true });
    }).catch(() => null);
    return () => {
      void unlisten.then((parar) => parar?.()).catch(() => {});
    };
  }, [queryClient, mes]);

  const query = useQuery({
    queryKey: mes ? ["anotacoes", mes] : QUERY_KEY,
    queryFn: () => invokeCommand<AnotacoesLeitura>("anotacoes_ler", mes ? { mes } : {}),
  });

  const competencia = !mes ? query.data?.doc?.competencia ?? null : null;
  const competenciaChave = competencia ? `${competencia.ano}-${competencia.mes}` : null;

  useEffect(() => {
    if (!competenciaChave) return;
    const anterior = competenciaAnteriorRef.current;
    competenciaAnteriorRef.current = competenciaChave;
    if (anterior !== null && anterior !== competenciaChave) {
      void queryClient.invalidateQueries({ queryKey: ["anotacoes", "meses"], exact: true });
    }
  }, [competenciaChave, queryClient]);

  return query;
}

/** Toda edição volta com o documento já atualizado — aplica direto no
 * cache em vez de refazer a leitura inteira. */
function aplicarDoc(queryClient: QueryClient, resultado: AnotacoesOperacao, mes?: string | null) {
  if (!resultado.doc) return;
  const key = mes ? ["anotacoes", mes] : QUERY_KEY;
  queryClient.setQueryData<AnotacoesLeitura | undefined>(key, (atual) => (atual ? { ...atual, doc: resultado.doc } : atual));
}

function resolverMes(mesOperacao: string | null | undefined, mesAtual?: string | null): string | null | undefined {
  return mesOperacao !== undefined ? mesOperacao : mesAtual;
}

export function useAnotacoesDefinirStatus(mes?: string | null) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (args: { linha: number; status: StatusAnotacao | null; mes?: string | null }) => {
      const payload: { linha: number; status: StatusAnotacao | null; mes?: string } = {
        linha: args.linha,
        status: args.status,
      };
      const m = resolverMes(args.mes, mes);
      if (m) payload.mes = m;
      return invokeCommand<AnotacoesOperacao>("anotacoes_definir_status", payload);
    },
    onSuccess: (r, vars) => aplicarDoc(queryClient, r, resolverMes(vars.mes, mes)),
  });
}

export function useAnotacoesDefinirParcela(mes?: string | null) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (args: { linha: number; atual: number | null; total: number | null; mes?: string | null }) => {
      const payload: { linha: number; atual: number | null; total: number | null; mes?: string } = {
        linha: args.linha,
        atual: args.atual,
        total: args.total,
      };
      const m = resolverMes(args.mes, mes);
      if (m) payload.mes = m;
      return invokeCommand<AnotacoesOperacao>("anotacoes_definir_parcela", payload);
    },
    onSuccess: (r, vars) => aplicarDoc(queryClient, r, resolverMes(vars.mes, mes)),
  });
}

export function useAnotacoesEditarItem(mes?: string | null) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (args: { linha: number; texto: string; mes?: string | null }) => {
      const payload: { linha: number; texto: string; mes?: string } = {
        linha: args.linha,
        texto: args.texto,
      };
      const m = resolverMes(args.mes, mes);
      if (m) payload.mes = m;
      return invokeCommand<AnotacoesOperacao>("anotacoes_editar_item", payload);
    },
    onSuccess: (r, vars) => aplicarDoc(queryClient, r, resolverMes(vars.mes, mes)),
  });
}

export function useAnotacoesDefinirLivre(mes?: string | null) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (args: string | { texto: string; mes?: string | null }) => {
      const texto = typeof args === "string" ? args : args.texto;
      const m = typeof args === "string" ? mes : resolverMes(args.mes, mes);
      const payload: { texto: string; mes?: string } = { texto };
      if (m) payload.mes = m;
      return invokeCommand<AnotacoesOperacao>("anotacoes_definir_livre", payload);
    },
    onSuccess: (r, vars) => {
      const m = typeof vars === "string" ? mes : resolverMes(vars.mes, mes);
      aplicarDoc(queryClient, r, m);
    },
  });
}

export function useAnotacoesAdicionarItem(mes?: string | null) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (args: { nome: string; dia: number | null; valorCentavos: number | null; mes?: string | null }) => {
      const payload: { nome: string; dia: number | null; valorCentavos: number | null; mes?: string } = {
        nome: args.nome,
        dia: args.dia,
        valorCentavos: args.valorCentavos,
      };
      const m = resolverMes(args.mes, mes);
      if (m) payload.mes = m;
      return invokeCommand<AnotacoesOperacao>("anotacoes_adicionar_item", payload);
    },
    onSuccess: (r, vars) => aplicarDoc(queryClient, r, resolverMes(vars.mes, mes)),
  });
}

export function useAnotacoesRemoverItem(mes?: string | null) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (args: number | { linha: number; mes?: string | null }) => {
      const linha = typeof args === "number" ? args : args.linha;
      const m = typeof args === "number" ? mes : resolverMes(args.mes, mes);
      const payload: { linha: number; mes?: string } = { linha };
      if (m) payload.mes = m;
      return invokeCommand<AnotacoesOperacao>("anotacoes_remover_item", payload);
    },
    onSuccess: (r, vars) => {
      const m = typeof vars === "number" ? mes : resolverMes(vars.mes, mes);
      aplicarDoc(queryClient, r, m);
    },
  });
}

/** Desfaz a última remoção — restaura o texto de antes por inteiro (não
 * reinsere só o item), mesma lógica do "desfazer" original. */
export function useAnotacoesRestaurarTexto(mes?: string | null) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ texto, esperado, mes: m }: { texto: string; esperado: string; mes?: string | null }) => {
      const payload: { texto: string; esperado: string; mes?: string } = { texto, esperado };
      const mesAlvo = resolverMes(m, mes);
      if (mesAlvo) payload.mes = mesAlvo;
      return invokeCommand<AnotacoesOperacao>("anotacoes_restaurar_texto", payload);
    },
    onSuccess: (r, vars) => aplicarDoc(queryClient, r, resolverMes(vars.mes, mes)),
  });
}


/** Meses que o seletor mostra: o do arquivo vivo e os já guardados. */
export function useAnotacoesMeses() {
  return useQuery({
    queryKey: ["anotacoes", "meses"],
    queryFn: async () => {
      const res = await invokeCommand<AnotacoesMeses>("anotacoes_meses");
      if (!res || typeof res !== "object") {
        return { vivo: null, fechados: [] };
      }
      return res;
    },
  });
}


export function useAnotacoesVersoes(habilitado: boolean) {
  return useQuery({
    queryKey: ["anotacoes", "versoes"],
    queryFn: async () => {
      const res = await invokeCommand<AnotacoesVersoes>("anotacoes_versoes");
      if (!res || typeof res !== "object") {
        return { versoes: [] };
      }
      return res;
    },
    enabled: habilitado,
  });
}

interface AcaoResultado {
  ok: boolean;
  erro: string | null;
}

export function useAnotacoesAbrir() {
  return useMutation({
    mutationFn: (caminho?: string) => invokeCommand<AcaoResultado>("anotacoes_abrir", { caminho }),
  });
}

interface EscolherResultado {
  ok: boolean;
  cancelado: boolean;
  erro: string | null;
  caminho: string | null;
}

export function useAnotacoesEscolher() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => invokeCommand<EscolherResultado>("anotacoes_escolher"),
    onSuccess: (r) => {
      if (r.ok) queryClient.invalidateQueries({ queryKey: QUERY_KEY });
    },
  });
}

interface ExportarResultado {
  ok: boolean;
  cancelado: boolean;
  erro: string | null;
}

export function useAnotacoesExportarMarkdown() {
  return useMutation({
    gcTime: 0,
    mutationFn: (pin?: string) => invokeCommand<ExportarResultado>("anotacoes_exportar_markdown", { pin }),
  });
}
