import { QueryClient } from "@tanstack/react-query";

const MIN = 60 * 1000;
const HORA = 60 * MIN;

/**
 * Cliente do app: defaults + política de ciclo de vida por grupo
 * ão Geral.md, seção 6). Fica aqui, e não em
 * `main.tsx`, para os testes usarem exatamente o que o app usa.
 *
 * `setQueryDefaults` MESCLA todos os prefixos que casam, na ordem de registro
 * (o último vence): por isso `["portfolio","evolucao"]` vem DEPOIS de `["portfolio"]`.
 */
export function criarQueryClient(): QueryClient {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        // App desktop: a janela perde e ganha foco o tempo todo (alt-tab pra ver
        // um PDF, voltar). Revalidar nessas horas refazia a varredura inteira do
        // disco. O frescor vem do watcher `vigia_documentos`, que invalida o
        // cache quando um arquivo REALMENTE muda — não de um timer cego.
        refetchOnWindowFocus: false,
        staleTime: 5 * MIN,
        gcTime: 30 * MIN,
        retry: 1,
      },
      // O "servidor" é o IPC do Tauri, não a rede: com `navigator.onLine` falso a gravação
      // ficaria pausada para sempre (botão "Salvando…" sem fim) em vez de gravar no disco.
      mutations: { networkMode: "always" },
    },
  });

  // Retenção de 4 h: voltar da aba Configurações depois de 30 min não mostra esqueleto.
  queryClient.setQueryDefaults(["scan"], { staleTime: 5 * MIN, gcTime: 4 * HORA });
  queryClient.setQueryDefaults(["orcamento"], { staleTime: 5 * MIN, gcTime: 4 * HORA });
  queryClient.setQueryDefaults(["portfolio"], { staleTime: 5 * MIN, gcTime: 4 * HORA });
  // Derivado das posições; a invalidação já é explícita (`gravarPosicoes`, exact).
  queryClient.setQueryDefaults(["portfolio", "evolucao"], { staleTime: 30 * MIN, gcTime: 4 * HORA });
  // Snapshot: os dois únicos escritores (`materializar` e `historico:concluido`) invalidam.
  queryClient.setQueryDefaults(["historico", "gastos-mensais"], { staleTime: Infinity, gcTime: 4 * HORA });
  // Anotações: evento `anotacoes:atualizadas` e mutações escrevem no cache, seção 6).
  queryClient.setQueryDefaults(["anotacoes"], { staleTime: 5 * MIN, gcTime: 4 * HORA });

  // Configurações: o app é o único escritor e toda mutação grava ou invalida o cache
  // ções.md, seção 5). Nunca vencem nem saem da memória:
  // trocar de aba não faz IPC nem mostra "Carregando…".
  const CONFIG_SO_DO_APP = [
    ["backup"],
    ["seguranca"],
    ["senhas-pdf"],
    ["notificacoes"],
    ["ticker", "preferencia"],
    ["frase"],
    ["sistema", "interface"],
    ["icon-theme"],
    ["extracao", "status"],
    ["area-transferencia"],
  ] as const;
  for (const chave of CONFIG_SO_DO_APP) {
    queryClient.setQueryDefaults(chave, { staleTime: Infinity, gcTime: Infinity });
  }
  // Mudam fora do app (pasta some do disco; autostart no registro do Windows): revalidam, mas nunca somem.
  queryClient.setQueryDefaults(["app-root"], { staleTime: 5 * MIN, gcTime: Infinity });
  queryClient.setQueryDefaults(["sistema", "autostart"], { staleTime: 5 * MIN, gcTime: Infinity });

  return queryClient;
}
