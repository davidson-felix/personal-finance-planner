import { useEffect } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { invokeCommand } from "@/lib/tauri";
import type { AutostartResultado, PreferenciaInterface, PreferenciasInterface } from "@/types/configuracoes";

const QUERY_KEY_INTERFACE = ["sistema", "interface"] as const;
const QUERY_KEY_AUTOSTART = ["sistema", "autostart"] as const;

export function useInterfacePreferencias() {
  return useQuery({
    queryKey: QUERY_KEY_INTERFACE,
    queryFn: () => invokeCommand<PreferenciasInterface>("interface_preferencias_ler"),
  });
}

/** Uma linha só re-renderiza quando a SUA preferência muda (`select` devolve primitivo). */
export function useInterfacePreferencia(preferencia: PreferenciaInterface) {
  return useQuery({
    queryKey: QUERY_KEY_INTERFACE,
    queryFn: () => invokeCommand<PreferenciasInterface>("interface_preferencias_ler"),
    select: (dados) => dados[preferencia],
  });
}

export function useInterfacePreferenciaDefinir() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ preferencia, ligado }: { preferencia: PreferenciaInterface; ligado: boolean }) =>
      invokeCommand<void>("interface_preferencia_definir", { preferencia, ligado }),
    onMutate: async ({ preferencia, ligado }) => {
      await queryClient.cancelQueries({ queryKey: QUERY_KEY_INTERFACE });
      const anterior = queryClient.getQueryData<PreferenciasInterface>(QUERY_KEY_INTERFACE);
      queryClient.setQueryData<PreferenciasInterface>(QUERY_KEY_INTERFACE, (atual) =>
        atual ? { ...atual, [preferencia]: ligado } : atual,
      );
      return { anterior };
    },
    onError: (_err, _vars, context) => {
      setTimeout(() => {
        if (context?.anterior) {
          queryClient.setQueryData(QUERY_KEY_INTERFACE, context.anterior);
        }
      }, 10);
    },
    onSuccess: (_, { preferencia, ligado }) => {
      queryClient.setQueryData<PreferenciasInterface>(QUERY_KEY_INTERFACE, (atual) =>
        atual ? { ...atual, [preferencia]: ligado } : atual,
      );
    },
  });
}

/** Espelha as preferências no `<html>`, onde o CSS de `theme.css` as lê. Montado uma vez, no AppShell. */
export function useAplicarPreferenciasInterface() {
  const { data } = useInterfacePreferencias();
  useEffect(() => {
    const raiz = document.documentElement;
    raiz.dataset.densidade = data?.compacto ? "compacta" : "normal";
    raiz.dataset.essencial = data?.essencial ? "on" : "off";
  }, [data?.compacto, data?.essencial]);
}

export function useAutostart() {
  return useQuery({ queryKey: QUERY_KEY_AUTOSTART, queryFn: () => invokeCommand<boolean>("autostart_ler") });
}

export function useAutostartDefinir() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (ativo: boolean) => invokeCommand<AutostartResultado>("autostart_definir", { ativo }),
    onSuccess: (resultado) => queryClient.setQueryData<boolean>(QUERY_KEY_AUTOSTART, resultado.ativo),
  });
}
