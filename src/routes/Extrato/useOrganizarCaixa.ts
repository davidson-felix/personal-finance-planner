import { useIsMutating } from "@tanstack/react-query";
import { useTravaDeEnvio } from "@/hooks/useAcaoInline";
import { useCaixaOrganizar, CHAVE_CAIXA_ORGANIZAR } from "@/hooks/useCaixaEntrada";
import { mensagemOrganizar } from "@/lib/caixaOrganizar";
import { mensagemDeErro } from "@/lib/erros";
import { avisarErro, avisarGravado } from "@/lib/feedback";

/** Organizar a Caixa pelo menu ou pelo rodapé: trava síncrona contra clique duplo e erro em linguagem simples. */
export function useOrganizarCaixa() {
  const mutacao = useCaixaOrganizar();
  const travar = useTravaDeEnvio();
  const emVooGlobal = useIsMutating({ mutationKey: CHAVE_CAIXA_ORGANIZAR }) > 0;
  const organizando = emVooGlobal || mutacao.isPending;

  function organizar() {
    if (emVooGlobal) return;
    travar((liberar) => {
      mutacao
        .mutateAsync()
        .then((resumo) => avisarGravado(mensagemOrganizar(resumo)))
        .catch((erro: unknown) =>
          avisarErro(`Não foi possível organizar a Caixa: ${mensagemDeErro(erro)}. Confira a pasta de documentos em Configurações.`),
        )
        .finally(liberar);
    });
  }
  return { organizar, organizando };
}
