import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render } from "@testing-library/react";
import { SecaoProtecao } from "@/routes/Configuracoes/SecaoProtecao";

/** Deixa o React Query e as promessas do Rust falso assentarem. */
export const assentar = () => act(() => new Promise<void>((resolver) => setTimeout(resolver, 20)));

export function montarSecaoProtecao(
  parte: "basico" | "avancado",
  opcoes?: { aoIrParaBackup?: () => void },
) {
  const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={cliente}>
      <h2 id="bloqueio-titulo" tabIndex={-1}>
        Bloqueio
      </h2>
      <SecaoProtecao parte={parte} aoIrParaBackup={opcoes?.aoIrParaBackup} />
    </QueryClientProvider>,
  );
}

/**
 * Space ou Enter num botão: o navegador dispara o clique sozinho; o jsdom não. Se o teclado não foi
 * barrado (`preventDefault`), o teste faz o mesmo que o navegador faria.
 */
export function ativarComTeclado(elemento: HTMLElement, tecla: " " | "Enter" = " ") {
  const livre = fireEvent.keyDown(elemento, { key: tecla });
  if (livre) fireEvent.click(elemento);
  fireEvent.keyUp(elemento, { key: tecla });
}

export function digitarPin(campo: HTMLElement, valor: string) {
  fireEvent.change(campo, { target: { value: valor } });
}
