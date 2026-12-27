import { Button } from "@/components/ui/button";
import { useTravaDeEnvio } from "@/hooks/useAcaoInline";
import { usePortfolioAtualizarCotacoes } from "@/hooks/usePortfolio";
import { useMigracaoMaterializarHistorico } from "@/hooks/useHistorico";
import { mensagemAtualizacao } from "@/lib/cotacoes";
import { mensagemDeErro } from "@/lib/erros";
import { avisarErro, avisarGravado } from "@/lib/feedback";

/**
 * Ações de 1 clique dos estados vazios: em vez de "vá até a aba X e clique
 * em Y", o próprio botão faz. `aria-disabled` durante a gravação mantém o
 * foco no lugar; a microbarra de gravação cobre o "está trabalhando".
 */

export function BotaoAtualizarCotacoes() {
  const atualizar = usePortfolioAtualizarCotacoes();
  const travar = useTravaDeEnvio();

  function aoClicar() {
    if (atualizar.isPending) return;
    travar((liberar) => {
      atualizar.mutate(undefined, {
        onSettled: liberar,
        onSuccess: ({ atualizados, falhas }) => {
          const mensagem = mensagemAtualizacao(atualizados, falhas);
          if (falhas.length === 0) avisarGravado(mensagem);
          else avisarErro(mensagem);
        },
        onError: (erro) => avisarErro(`Não foi possível atualizar cotações: ${mensagemDeErro(erro)}`),
      });
    });
  }

  return (
    <Button size="sm" onClick={aoClicar} aria-disabled={atualizar.isPending}>
      {atualizar.isPending ? "Atualizando cotações…" : "Atualizar cotações"}
    </Button>
  );
}

export function BotaoMaterializarHistorico() {
  const materializar = useMigracaoMaterializarHistorico();
  const travar = useTravaDeEnvio();

  function aoClicar() {
    if (materializar.isPending) return;
    travar((liberar) => {
      materializar.mutate(undefined, {
        onSettled: liberar,
        onSuccess: () => avisarGravado("Histórico de gastos atualizado."),
        onError: (erro) => avisarErro(`Não foi possível materializar o histórico: ${mensagemDeErro(erro)}`),
      });
    });
  }

  return (
    <Button size="sm" onClick={aoClicar} aria-disabled={materializar.isPending}>
      {materializar.isPending ? "Materializando…" : "Materializar histórico agora"}
    </Button>
  );
}
