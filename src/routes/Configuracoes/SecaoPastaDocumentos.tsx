import { useTravaDeEnvio } from "@/hooks/useAcaoInline";
import { useAppRoot, useEscolherRaiz } from "@/hooks/useCaminhos";
import { mensagemDeErro } from "@/lib/erros";
import { avisarErro, avisarGravado } from "@/lib/feedback";
import { BOTAO_SECUNDARIO, LinhaConfig } from "./SecaoConfig";

export interface SecaoPastaDocumentosProps {
  parte: "basico";
}

export function SecaoPastaDocumentos(_props: SecaoPastaDocumentosProps) {
  const { data: appRoot, isPending, isError, refetch } = useAppRoot();
  const escolherRaiz = useEscolherRaiz();
  const travar = useTravaDeEnvio();
  const raiz = appRoot?.root ?? null;

  function escolherPasta() {
    travar((liberar) => {
      escolherRaiz
        .mutateAsync()
        .then((resultado) => {
          if (!resultado.ok) {
            avisarErro(resultado.erro ?? "Não foi possível definir a pasta de documentos.");
            return;
          }
          if (resultado.root.root && resultado.root.root !== raiz) {
            avisarGravado("Pasta de documentos atualizada.");
          }
        })
        .catch((erro: unknown) => avisarErro(`Não foi possível abrir o diálogo de pasta: ${mensagemDeErro(erro)}`))
        .finally(liberar);
    });
  }

  return (
    <LinhaConfig
      rotulo="Pasta das faturas"
      detalhe={
        isPending ? (
          "Carregando…"
        ) : isError ? (
          "—"
        ) : (
          <span className="font-mono wrap-anywhere">{raiz ?? "D:\\Contas\\AAAA\\Contas\\MÊS"}</span>
        )
      }
      falhouLeitura={isError}
      aoTentarDeNovo={() => void refetch()}
    >
      <button
        type="button"
        onClick={escolherPasta}
        aria-disabled={escolherRaiz.isPending || undefined}
        aria-busy={escolherRaiz.isPending || undefined}
        className={BOTAO_SECUNDARIO}
      >
        {escolherRaiz.isPending ? "Abrindo…" : "Trocar pasta…"}
      </button>
    </LinhaConfig>
  );
}
