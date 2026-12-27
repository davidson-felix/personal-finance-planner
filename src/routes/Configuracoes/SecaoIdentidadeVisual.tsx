import { cn } from "cn";
import { useTravaDeEnvio } from "@/hooks/useAcaoInline";
import { useIconThemeRead, useIconThemeSet } from "@/hooks/useIconTheme";
import { mensagemDeErro } from "@/lib/erros";
import { avisarErro } from "@/lib/feedback";
import { oferecerDesfazer } from "@/lib/desfazerProtecao";
import { temaEfetivo, type TemaEfetivo } from "@/lib/temaIcone";
import { CLASSE_SELECT, LinhaConfig } from "./SecaoConfig";

const TEMAS: readonly { id: TemaEfetivo; nome: string }[] = [
  { id: "ouro", nome: "Escudo & Casa (Ouro)" },
  { id: "barras", nome: "Gráfico & Seta (Grafite)" },
  { id: "escovado", nome: "Seta & Barras (Escovado)" },
  { id: "silver", nome: "Moeda & Mãos (Prata)" },
  { id: "copper", nome: "Moeda & Mãos (Cobre)" },
];

interface SecaoIdentidadeVisualProps {
  parte: "basico";
}

export function SecaoIdentidadeVisual(_props: SecaoIdentidadeVisualProps) {
  const { data: temaAtual, isPending, isError, refetch } = useIconThemeRead();
  const definirTema = useIconThemeSet();
  const travar = useTravaDeEnvio();
  const ocupado = isPending || definirTema.isPending;

  const temaSelecionado = temaEfetivo(temaAtual);

  function selecionar(tema: (typeof TEMAS)[number]) {
    const atualId = temaSelecionado;
    if (ocupado || atualId === tema.id) return;
    const anterior = TEMAS.find((t) => t.id === atualId) ?? TEMAS[0];
    travar((liberar) => {
      void definirTema
        .mutateAsync(tema.id)
        .then(() => {
          oferecerDesfazer(`Ícone do app: ${tema.nome}.`, () => {
            void definirTema.mutateAsync(anterior.id).catch((erro) => {
              avisarErro(`Não foi possível desfazer a troca de ícone: ${mensagemDeErro(erro)}`);
            });
          });
        })
        .catch((erro) => {
          avisarErro(`Não foi possível trocar o tema: ${mensagemDeErro(erro)}`);
        })
        .finally(liberar);
    });
  }

  return (
    <LinhaConfig
      rotulo="Ícone do app"
      detalhe="Na janela, na barra de tarefas e na bandeja."
      htmlFor="cfg-icone"
      falhouLeitura={isError}
      aoTentarDeNovo={() => void refetch()}
    >
      <select
        id="cfg-icone"
        aria-label="Ícone do app"
        value={temaSelecionado}
        disabled={isPending || isError}
        aria-disabled={definirTema.isPending || undefined}
        aria-busy={definirTema.isPending || undefined}
        onChange={(e) => {
          if (definirTema.isPending) return;
          const novoTema = e.target.value as TemaEfetivo;
          const temaEncontrado = TEMAS.find((t) => t.id === novoTema);
          if (temaEncontrado) selecionar(temaEncontrado);
        }}
        className={cn(CLASSE_SELECT, "aria-disabled:cursor-not-allowed aria-disabled:opacity-60")}
      >
        {TEMAS.map((tema) => (
          <option key={tema.id} value={tema.id}>
            {tema.nome}
          </option>
        ))}
      </select>
    </LinhaConfig>
  );
}
