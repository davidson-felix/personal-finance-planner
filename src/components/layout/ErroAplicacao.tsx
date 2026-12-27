import { Component, type ErrorInfo, type ReactNode } from "react";
import { CircleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";

export interface ErroAplicacaoProps {
  recarregar?: () => void;
}

export function ErroAplicacao({
  recarregar = () => window.location.reload(),
}: ErroAplicacaoProps = {}) {
  return (
    <main className="flex min-h-screen flex-col items-center-safe justify-center overflow-x-clip bg-bg p-4 text-center text-fg">
      <div className="flex w-full max-w-sm flex-col items-center gap-3">
        <CircleAlert className="size-8 text-fg-muted" aria-hidden="true" />
        <div role="alert" className="flex flex-col items-center gap-2">
          <h1 className="text-base font-semibold">
            Ocorreu um erro ao exibir esta tela.
          </h1>
          <p className="text-xs text-fg-muted">
            Seus dados estão salvos. Recarregue o aplicativo para continuar.
          </p>
        </div>
        <Button type="button" autoFocus onClick={() => recarregar()}>
          Recarregar
        </Button>
      </div>
    </main>
  );
}

export interface ErrorBoundaryProps {
  children?: ReactNode;
  recarregar?: () => void;
}

interface ErrorBoundaryState {
  temErro: boolean;
}

/**
 * Captura erros síncronos de render fora do escopo do roteador,
 * evitando tela em branco sem opção de recuperação.
 */
export class ErrorBoundary extends Component<
  ErrorBoundaryProps,
  ErrorBoundaryState
> {
  state: ErrorBoundaryState = { temErro: false };

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { temErro: true };
  }

  componentDidCatch(erro: Error, info: ErrorInfo) {
    console.error(
      "[erro-aplicacao] falha inesperada ao renderizar",
      erro,
      info.componentStack,
    );
  }

  render() {
    if (this.state.temErro) {
      return <ErroAplicacao recarregar={this.props.recarregar} />;
    }
    return this.props.children;
  }
}
