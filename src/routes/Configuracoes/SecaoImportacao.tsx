import {
  useMigracaoExtracaoHistoricaBackground,
  useMigracaoImportarJsonLegado,
  useProgressoVarreduraHistorica,
} from "@/hooks/useHistorico";
import { useTravaDeEnvio } from "@/hooks/useAcaoInline";
import { mensagemDeErro } from "@/lib/erros";
import { avisarErro, avisarGravado } from "@/lib/feedback";
import { BOTAO_SECUNDARIO, LinhaConfig } from "./SecaoConfig";

interface SecaoImportacaoProps {
  parte: "avancado";
}

export function SecaoImportacao(_props: SecaoImportacaoProps) {
  const { iniciar, rodando, ultimoResultado } = useMigracaoExtracaoHistoricaBackground();

  return (
    <>
      <LinhaImportarSimples />
      <LinhaVarreduraSimplesE2 iniciar={iniciar} rodando={rodando} ultimoResultado={ultimoResultado} />
    </>
  );
}

/**
 * Linha simplificada para o modo `parte="avancado"` do assunto «Arquivos e PDFs».
 * Rótulo e botão conforme o protótipo F (ITENS.importar).
 */
function LinhaImportarSimples() {
  const importarJson = useMigracaoImportarJsonLegado();
  const travar = useTravaDeEnvio();

  function importar() {
    travar((liberar) => {
      importarJson
        .mutateAsync()
        .then((resultado) => {
          if (resultado) avisarGravado("Dados do app antigo importados.");
        })
        .catch((erro: unknown) => avisarErro(`Não foi possível importar: ${mensagemDeErro(erro)}`))
        .finally(liberar);
    });
  }

  return (
    <LinhaConfig
      rotulo="Importar do app antigo"
      detalhe="Uso único: traz lançamentos e metas do app Electron."
    >
      <button
        type="button"
        onClick={importar}
        aria-disabled={importarJson.isPending || undefined}
        aria-busy={importarJson.isPending || undefined}
        className={BOTAO_SECUNDARIO}
      >
        {importarJson.isPending ? "Importando…" : "Importar…"}
      </button>
    </LinhaConfig>
  );
}

interface LinhaVarreduraSimplesE2Props {
  iniciar: ReturnType<typeof useMigracaoExtracaoHistoricaBackground>["iniciar"];
  rodando: boolean;
  ultimoResultado: ReturnType<typeof useMigracaoExtracaoHistoricaBackground>["ultimoResultado"];
}

/**
 * Varredura das faturas antigas (exceção E2 do protótipo F — vai em «Mais opções»).
 */
function LinhaVarreduraSimplesE2({ iniciar, rodando, ultimoResultado }: LinhaVarreduraSimplesE2Props) {
  const travar = useTravaDeEnvio();

  function comecar() {
    if (rodando) return;
    travar((liberar) =>
      iniciar.mutate(undefined, {
        onError: (erro) => avisarErro(`Não foi possível iniciar a varredura: ${mensagemDeErro(erro)}`),
        onSettled: liberar,
      }),
    );
  }

  return (
    <LinhaConfig
      rotulo="Varredura das faturas antigas"
      detalhe={
        <>
          Varre em segundo plano as faturas de 2023 a 2025 com valores pendentes e atualiza o gráfico «Evolução de Gastos».
          {rodando && <BarraProgressoVarredura />}
          <StatusVarredura rodando={rodando} ultimoResultado={ultimoResultado} />
        </>
      }
    >
      <button
        type="button"
        onClick={comecar}
        aria-disabled={rodando || iniciar.isPending || undefined}
        aria-busy={rodando || iniciar.isPending || undefined}
        className={BOTAO_SECUNDARIO}
      >
        {rodando ? "Processando…" : "Iniciar varredura em segundo plano"}
      </button>
    </LinhaConfig>
  );
}

/** Região live estável para anunciar início e fim da varredura, sem incluir o contador por arquivo. */
function StatusVarredura({
  rodando,
  ultimoResultado,
}: {
  rodando: boolean;
  ultimoResultado: LinhaVarreduraSimplesE2Props["ultimoResultado"];
}) {
  const progresso = useProgressoVarreduraHistorica();
  const preparando = rodando && !progresso;
  const concluido = !rodando && ultimoResultado;

  return (
    <p
      role="status"
      aria-live="polite"
      className={
        preparando
          ? "mt-2"
          : concluido
            ? "mt-1.5 font-mono tabular-nums"
            : "sr-only"
      }
    >
      {preparando
        ? "Preparando a fila…"
        : concluido
          ? `Última varredura: ${ultimoResultado.arquivosProcessados} faturas processadas (${ultimoResultado.materializacao.contasGravadas} contas consolidadas).`
          : ""}
    </p>
  );
}

/** Único componente que re-renderiza a cada fatura processada. `scaleX` anima só no compositor (sem layout). */
function BarraProgressoVarredura() {
  const progresso = useProgressoVarreduraHistorica();

  if (!progresso) {
    return null;
  }

  const fracao = progresso.total > 0 ? progresso.processados / progresso.total : 0;

  return (
    <div className="mt-2.5">
      <div
        role="progressbar"
        aria-label="Progresso da varredura"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(fracao * 100)}
        className="h-1.5 w-full overflow-hidden rounded-full bg-surface-hover"
      >
        <div
          className="h-full w-full origin-left bg-cta transition-transform duration-150"
          style={{ transform: `scaleX(${fracao})` }}
        />
      </div>
      <div className="mt-1.5 flex flex-wrap items-center justify-between gap-3">
        <span className="font-mono tabular-nums">
          {progresso.processados}/{progresso.total} faturas processadas
        </span>
        {progresso.arquivo && (
          <span className="max-w-60 truncate font-mono text-xs text-fg-muted" title={progresso.arquivo}>
            {progresso.arquivo}
          </span>
        )}
      </div>
    </div>
  );
}
