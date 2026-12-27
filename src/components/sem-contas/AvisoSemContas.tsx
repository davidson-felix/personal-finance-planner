import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useTravaDeEnvio } from "@/hooks/useAcaoInline";
import { useAppRoot, useEscolherRaiz } from "@/hooks/useCaminhos";
import { mensagemDeErro } from "@/lib/erros";
import { avisarGravado } from "@/lib/feedback";
import { cn } from "@/lib/utils";

interface AvisoSemContasProps {
  /** Texto de quando a pasta existe mas não tem contas (ou nunca foi definida). */
  texto: string;
  className?: string;
  /** Mostra "Escolher pasta" também no caso comum (pasta nunca definida ou vazia). */
  oferecerEscolherPasta?: boolean;
}

/**
 * Estado vazio das telas que dependem do scan. Se a pasta gravada sumiu do
 * disco (movida, OneDrive desligado) e o boot não conseguiu reencontrá-la,
 * diz isso com o caminho e oferece escolher de novo, em vez de um "nenhuma
 * conta" que parece dado perdido.
 */
export function AvisoSemContas({ texto, className, oferecerEscolherPasta = false }: AvisoSemContasProps) {
  const { data: appRoot } = useAppRoot();
  const escolher = useEscolherRaiz();
  const travar = useTravaDeEnvio();

  function escolherPasta() {
    if (escolher.isPending) return;
    travar((liberar) => {
      escolher.mutate(undefined, {
        onSettled: liberar,
        onSuccess: (resultado) => {
          if (!resultado.ok) toast.error(resultado.erro ?? "Não foi possível definir a pasta de documentos.");
          else if (!resultado.root.raizAusente) avisarGravado("Pasta de documentos atualizada.");
        },
        onError: (erro) => toast.error(`Não foi possível abrir o diálogo de pasta: ${mensagemDeErro(erro)}`),
      });
    });
  }

  if (!appRoot?.raizAusente) {
    if (!oferecerEscolherPasta) return <p className={cn("text-sm text-fg-muted", className)}>{texto}</p>;
    return (
      <div className={cn("flex flex-col items-center gap-3 text-sm text-fg-muted", className)}>
        <p>{texto}</p>
        <Button size="sm" onClick={escolherPasta} aria-disabled={escolher.isPending}>
          Escolher pasta
        </Button>
      </div>
    );
  }

  return (
    <div role="alert" className={cn("flex flex-col items-center gap-3 text-center text-sm text-fg-muted", className)}>
      <p>
        A pasta de documentos não foi encontrada em <span className="font-mono break-all">{appRoot.root}</span>. Ela
        pode ter sido movida.
      </p>
      <Button size="sm" onClick={escolherPasta} aria-disabled={escolher.isPending}>
        Escolher pasta
      </Button>
    </div>
  );
}
