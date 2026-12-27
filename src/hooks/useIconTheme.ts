import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { invokeCommand } from "@/lib/tauri";
import type { IconTheme } from "@/types/configuracoes";

export function useIconThemeRead() {
  return useQuery({
    queryKey: ["icon-theme"],
    queryFn: () => invokeCommand<IconTheme>("icon_theme_read"),
  });
}

export function useIconThemeSet() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (theme: IconTheme) => invokeCommand<void>("set_app_icon_theme", { theme }),
    onMutate: async (theme) => {
      await queryClient.cancelQueries({ queryKey: ["icon-theme"] });
      const anterior = queryClient.getQueryData<IconTheme>(["icon-theme"]);
      queryClient.setQueryData(["icon-theme"], theme);
      return { anterior };
    },
    onError: (_err, _vars, context) => {
      setTimeout(() => {
        if (context?.anterior) {
          queryClient.setQueryData(["icon-theme"], context.anterior);
        }
      }, 10);
    },
    onSuccess: (_data, theme) => {
      queryClient.setQueryData(["icon-theme"], theme);
    },
  });
}
