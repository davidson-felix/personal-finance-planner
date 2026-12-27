import { useEffect } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { listen } from "@tauri-apps/api/event";
import { aplicarAlternancia, aplicarInatividade, aplicarPrivacidade } from "@/lib/protecao";
import { invokeProtecao } from "@/lib/tauri";
import type {
  AlternarCamadaRequisicao,
  ApagarCopiasClarasResultadoDto,
  AutenticacaoPinDto,
  BackupCifradoDto,
  CopiasClarasDto,
  InatividadeConfigDto,
  MigracaoBancoResultadoDto,
  PrivacidadeConfigDto,
  ProtecaoErro,
  ProtecaoStatusDto,
  ResumoIADto,
  ResumoIAResultadoDto,
} from "@/types/protecao";

export const QUERY_KEY_PROTECAO = ["protecao", "status"] as const;
const QUERY_KEY = QUERY_KEY_PROTECAO;
const QUERY_SEGURANCA = ["seguranca"] as const;
const QUERY_BACKUPS_CIFRADOS = ["protecao", "backups-cifrados"] as const;
const QUERY_COPIAS_CLARAS = ["protecao", "copias-claras"] as const;
const QUERY_RESUMO_IA = ["protecao", "resumo-ia-previa"] as const;
/** Emitido por `protecao::pastas` (Rust) ao fim da varredura de fundo. */
const EVENTO_PROTECAO_ATUALIZADA = "protecao:atualizada";

export function useProtecaoStatus() {
  return useQuery<ProtecaoStatusDto, ProtecaoErro>({
    queryKey: QUERY_KEY,
    queryFn: () => invokeProtecao<ProtecaoStatusDto>("protecao_status"),
    staleTime: Infinity,
  });
}

/**
 * Ligar responde na hora (troca otimista, desfeita se o IPC falhar). Desligar passa pelo PIN e o interruptor
 * só muda com a resposta: o comando devolve o DTO novo e ele vai direto ao cache, sem segunda ida ao Rust.
 */
export function useAlternarCamada() {
  const queryClient = useQueryClient();
  return useMutation<ProtecaoStatusDto, ProtecaoErro, AlternarCamadaRequisicao>({
    gcTime: 0,
    mutationFn: (requisicao) => invokeProtecao<ProtecaoStatusDto>("protecao_camada_alternar", { requisicao }),
    onMutate: async ({ camada, ativar }) => {
      await queryClient.cancelQueries({ queryKey: QUERY_KEY });
      const anterior = queryClient.getQueryData<ProtecaoStatusDto>(QUERY_KEY);
      if (!ativar) return;
      if (anterior) queryClient.setQueryData(QUERY_KEY, aplicarAlternancia(anterior, camada, true));
    },
    onSuccess: (status) => queryClient.setQueryData(QUERY_KEY, status),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: QUERY_KEY });
    },
  });
}

/** O tempo da trava mora na `seguranca`: a leitura dela é refeita junto. */
export function useDefinirInatividade() {
  const queryClient = useQueryClient();
  return useMutation<ProtecaoStatusDto, ProtecaoErro, InatividadeConfigDto>({
    mutationFn: (dados) => invokeProtecao<ProtecaoStatusDto>("protecao_inatividade_definir", { dados }),
    onMutate: async (dados) => {
      await queryClient.cancelQueries({ queryKey: QUERY_KEY });
      const anterior = queryClient.getQueryData<ProtecaoStatusDto>(QUERY_KEY);
      if (anterior) queryClient.setQueryData(QUERY_KEY, aplicarInatividade(anterior, dados));
    },
    onSuccess: (status) => {
      queryClient.setQueryData(QUERY_KEY, status);
      void queryClient.invalidateQueries({ queryKey: QUERY_SEGURANCA });
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: QUERY_KEY });
    },
  });
}

/** «Abrir sempre escondido» é preferência: troca na hora (otimista) e volta atrás se o Rust recusar. */
export function useDefinirPrivacidade() {
  const queryClient = useQueryClient();
  return useMutation<ProtecaoStatusDto, ProtecaoErro, PrivacidadeConfigDto>({
    mutationFn: (dados) => invokeProtecao<ProtecaoStatusDto>("protecao_privacidade_definir", { dados }),
    onMutate: async (dados) => {
      await queryClient.cancelQueries({ queryKey: QUERY_KEY });
      const anterior = queryClient.getQueryData<ProtecaoStatusDto>(QUERY_KEY);
      if (anterior) queryClient.setQueryData(QUERY_KEY, aplicarPrivacidade(anterior, dados.sempreAbrirOculto));
    },
    onSuccess: (status) => queryClient.setQueryData(QUERY_KEY, status),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: QUERY_KEY });
    },
  });
}

/** «Verificar agora»: a varredura é do Rust e devolve o status já com o resultado. */
export function useVerificarPastas() {
  const queryClient = useQueryClient();
  return useMutation<ProtecaoStatusDto, ProtecaoErro, void>({
    mutationFn: () => invokeProtecao<ProtecaoStatusDto>("protecao_pastas_verificar"),
    onSuccess: (status) => queryClient.setQueryData(QUERY_KEY, status),
  });
}

/** `.planbak` da pasta de backups cifrados, do mais novo ao mais velho. */
export function useBackupsCifrados(ativo: boolean) {
  return useQuery<BackupCifradoDto[], ProtecaoErro>({
    queryKey: QUERY_BACKUPS_CIFRADOS,
    queryFn: () => invokeProtecao<BackupCifradoDto[]>("protecao_backup_cifrado_listar"),
    enabled: ativo,
  });
}

/** Exporta o banco para `.planbak`: só a frase vai ao Rust, nunca um caminho (-R6). */
export interface ExportarBackupCifradoArgs {
  fraseSenha: string;
  pin?: string;
}

export function useExportarBackupCifrado() {
  const queryClient = useQueryClient();
  return useMutation<BackupCifradoDto, ProtecaoErro, ExportarBackupCifradoArgs>({
    gcTime: 0,
    mutationFn: (args) => {
      const dados =
        args.pin !== undefined
          ? { fraseSenha: args.fraseSenha, pin: args.pin }
          : { fraseSenha: args.fraseSenha };
      return invokeProtecao<BackupCifradoDto>("protecao_backup_cifrado_exportar", { dados });
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: QUERY_BACKUPS_CIFRADOS }),
  });
}

/** Testa a restauração pelo nome; o status volta com a data do teste e vai direto ao cache. */
export function useTestarBackupCifrado() {
  const queryClient = useQueryClient();
  return useMutation<ProtecaoStatusDto, ProtecaoErro, { nome: string; fraseSenha: string }>({
    gcTime: 0,
    mutationFn: (dados) => invokeProtecao<ProtecaoStatusDto>("protecao_backup_cifrado_testar", { dados }),
    onSuccess: (status) => queryClient.setQueryData(QUERY_KEY, status),
  });
}

/**
 * Cifrar e decifrar o banco: com sucesso o Rust reinicia o app (`app.restart()`), então a promessa pode nunca
 * resolver e a tela não depende dela. Resolvendo ou falhando, o status é relido.
 */
function useTrocarBanco(comando: "protecao_banco_cifrar" | "protecao_banco_decifrar") {
  const queryClient = useQueryClient();
  return useMutation<MigracaoBancoResultadoDto, ProtecaoErro, AutenticacaoPinDto>({
    gcTime: 0,
    mutationFn: (dados) => invokeProtecao<MigracaoBancoResultadoDto>(comando, { dados }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: QUERY_KEY }),
  });
}

export const useCifrarBanco = () => useTrocarBanco("protecao_banco_cifrar");
export const useDecifrarBanco = () => useTrocarBanco("protecao_banco_decifrar");

/** Contagem das cópias em claro: relida a cada abertura do diálogo, porque o backup diário cria cópias novas. */
export function useCopiasClaras(ativo: boolean) {
  return useQuery<CopiasClarasDto, ProtecaoErro>({
    queryKey: QUERY_COPIAS_CLARAS,
    queryFn: () => invokeProtecao<CopiasClarasDto>("protecao_copias_claras_listar"),
    enabled: ativo,
    staleTime: 0,
    gcTime: 0,
  });
}

/** Só o PIN vai ao Rust: ele recalcula a lista na hora de apagar. Apagando, a contagem e o status são relidos. */
export function useApagarCopiasClaras() {
  const queryClient = useQueryClient();
  return useMutation<ApagarCopiasClarasResultadoDto, ProtecaoErro, AutenticacaoPinDto>({
    gcTime: 0,
    mutationFn: (dados) => invokeProtecao<ApagarCopiasClarasResultadoDto>("protecao_copias_claras_apagar", { dados }),
    // Sem `await`: o resultado aparece na hora; as releituras (status e lista) seguem em segundo plano.
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: QUERY_KEY });
      void queryClient.invalidateQueries({ queryKey: QUERY_COPIAS_CLARAS });
    },
  });
}

/** Prévia do `resumo-ia.json`: sempre relida ao abrir o diálogo, porque a carteira muda. */
export function useResumoIAPrevia(ativo: boolean) {
  return useQuery<ResumoIADto, ProtecaoErro>({
    queryKey: QUERY_RESUMO_IA,
    queryFn: () => invokeProtecao<ResumoIADto>("protecao_resumo_ia_previa"),
    enabled: ativo,
    staleTime: 0,
    gcTime: 0,
  });
}

/** «Ligar e gravar»: o Rust liga a camada e grava o arquivo; o status é relido para mostrar o caminho. */
export function useGravarResumoIA() {
  const queryClient = useQueryClient();
  return useMutation<ResumoIAResultadoDto, ProtecaoErro, { pin?: string } | void>({
    gcTime: 0,
    mutationFn: (args) => invokeProtecao<ResumoIAResultadoDto>("protecao_resumo_ia_gravar", { pin: args?.pin }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: QUERY_KEY }),
  });
}

/** Guia do disco: o Rust abre a única URI da lista fechada; o renderer não manda nada. */
export function useAbrirConfigDisco() {
  return useMutation<void, ProtecaoErro, void>({
    mutationFn: () => invokeProtecao<void>("protecao_disco_abrir_config"),
  });
}

/** A varredura de fundo do Rust (`pastas::iniciar`) avisa quando termina; o status é relido. */
export function useProtecaoAtualizada() {
  const queryClient = useQueryClient();
  useEffect(() => {
    // Fora do Tauri (testes de tela) o `listen` rejeita; aí não há varredura de fundo para ouvir.
    const parar = listen(EVENTO_PROTECAO_ATUALIZADA, () => {
      void queryClient.invalidateQueries({ queryKey: QUERY_KEY });
    }).catch(() => null);
    return () => {
      void parar.then((desligar) => desligar?.());
    };
  }, [queryClient]);
}
