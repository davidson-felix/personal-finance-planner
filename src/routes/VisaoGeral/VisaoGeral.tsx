import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { useOutletContext } from "react-router-dom";
import { FileUp, Plus, RefreshCw, UploadCloud } from "lucide-react";
import { CurrencyCell } from "@/components/currency-cell/CurrencyCell";
import { ProximaAcaoCard, type ContaMarcadaPaga } from "@/components/proxima-acao/ProximaAcaoCard";
import { AvisoSemContas } from "@/components/sem-contas/AvisoSemContas";
import type { AppShellContext } from "@/components/layout/AppShell";
import { Button } from "@/components/ui/button";
import { esquecerSePendente, useCtrlZDesfazer } from "@/lib/desfazerProtecao";
import { ImportarDropZone, useImportacao } from "@/routes/Extrato/ImportarDropZone";
import { DockIntermediario } from "./DockIntermediario";
import { LinhaCaixaEntrada } from "./LinhaCaixaEntrada";
import { PainelCaixaEntrada } from "./PainelCaixaEntrada";
import { useVisaoGeral } from "./useVisaoGeral";

// Lazy: a lista de frases não pesa na abertura do app.
const FraseDoDiaBanner = lazy(() =>
  import("@/components/ticker/FraseDoDiaBanner").then((m) => ({ default: m.FraseDoDiaBanner })),
);

function ContaDaVezPlaceholder() {
  return (
    <div
      role="status"
      aria-busy="true"
      aria-label="Carregando conta da vez"
      className="border-b border-hairline px-7 py-6 text-center"
    >
      <div className="mx-auto flex w-full max-w-container-foco flex-col items-center gap-3">
        <div className="h-4 w-36 rounded bg-surface-hover/50" />
        <div className="h-8 w-56 rounded bg-surface-hover/50" />
        <div className="h-11 w-48 rounded bg-surface-hover/50" />
        <div className="mt-1 flex gap-2">
          <div className="h-8.5 w-24 rounded-md bg-surface-hover/50" />
          <div className="h-8.5 w-16 rounded-md bg-surface-hover/30" />
        </div>
      </div>
    </div>
  );
}

/**
 * Mês aberto sem nenhuma conta: em vez de silêncio, as portas de entrada a
 * um gesto — soltar o PDF na janela (ImportarDropZone já escuta), escolher
 * os PDFs pelo seletor do Windows (Tab + Enter) ou lançar um avulso pela
 * Busca Rápida.
 */
function MesSemContas({ nomeMes, aoLancarAvulso }: { nomeMes: string; aoLancarAvulso: () => void }) {
  const importacao = useImportacao();
  return (
    <section
      aria-label="Nenhuma conta neste mês"
      className="mx-auto my-6 flex w-full max-w-container-foco flex-col items-center gap-3 rounded-lg border border-dashed border-hairline px-6 py-8 text-center"
    >
      <UploadCloud className="size-6 text-fg-subtle" aria-hidden="true" />
      <p className="text-sm text-fg">Nenhuma conta em {nomeMes} ainda.</p>
      <p className="text-rotulo text-fg-muted">
        Arraste o PDF da conta para esta janela, ou lance um gasto avulso.
      </p>
      <div className="flex flex-wrap justify-center gap-2">
        {importacao && (
          <Button
            size="sm"
            onClick={() => !importacao.ocupado && importacao.escolherArquivos()}
            aria-disabled={importacao.ocupado}
            aria-busy={importacao.ocupado || undefined}
          >
            <FileUp aria-hidden="true" />
            Escolher PDFs
          </Button>
        )}
        <Button size="sm" variant="outline" onClick={aoLancarAvulso}>
          <Plus />
          Lançar avulso
        </Button>
      </div>
    </section>
  );
}

/**
 * Núcleo da Visão Geral OLED:
 * F5 (FraseDoDiaBanner) -> faixa undo-strip -> Opção 6 (ProximaAcaoCard) ->
 * Dock 5 (DockIntermediario: Sobra, Próximas, Análise A2) -> C8 (Caixa de Entrada).
 */
export function VisaoGeral() {
  const { openCommandBar } = useOutletContext<AppShellContext>();
  const dados = useVisaoGeral();
  const [caixaAberta, setCaixaAberta] = useState(false);
  const [caminhoCaixa, setCaminhoCaixa] = useState<string | null>(null);
  const [anuncioConta, setAnuncioConta] = useState(false);
  const [ultimoPago, setUltimoPago] = useState<ContaMarcadaPaga | null>(null);
  const paginaRef = useRef<HTMLDivElement>(null);
  const tituloRef = useRef<HTMLHeadingElement>(null);
  const caixaEstavaAberta = useRef(false);
  const mesSemContas = !dados.carregandoContas && dados.contas.length === 0;
  const { fila } = dados;
  // Sem leitura ou sem pasta não há sobra a dizer: a receita cheia pareceria dinheiro livre.
  const temContas = !dados.erroLeitura && !dados.semDados;
  // Um ouvinte de Ctrl+Z só, o de `oferecerDesfazer`: desfaz o último «Marcar como paga».
  useCtrlZDesfazer(!caixaAberta);

  const pularConta = useCallback(
    (id: string) => {
      setAnuncioConta(true);
      dados.pular(id);
    },
    [dados.pular],
  );

  const priorizarConta = useCallback(
    (id: string) => {
      setAnuncioConta(true);
      dados.priorizar(id);
    },
    [dados.priorizar],
  );

  const aoLimparUltimoPago = useCallback((id: string) => {
    setUltimoPago((atual) => (atual?.id === id ? null : atual));
  }, []);

  const desfazerPelaFaixa = useCallback(() => {
    if (!ultimoPago) return;
    esquecerSePendente(ultimoPago.desfazer);
    void ultimoPago.desfazer();
  }, [ultimoPago]);

  const abrirCaixa = useCallback((caminho?: string) => {
    setCaminhoCaixa(caminho ?? null);
    setCaixaAberta(true);
  }, []);

  const fecharCaixa = useCallback(() => {
    setCaixaAberta(false);
    setCaminhoCaixa(null);
  }, []);

  useEffect(() => {
    if (caixaAberta) {
      caixaEstavaAberta.current = true;
      return;
    }
    if (!caixaEstavaAberta.current) return;
    caixaEstavaAberta.current = false;

    let cancelado = false;
    const restaurarFocoFallback = () => {
      if (cancelado) return;
      const gatilho = paginaRef.current?.querySelector('button[aria-controls="painel-caixa-entrada"]');
      if (gatilho) return;
      const ativo = document.activeElement;
      if (ativo && ativo !== document.body && ativo.isConnected && !ativo.closest('[role="dialog"]')) {
        return;
      }
      const botaoConta = paginaRef.current?.querySelector<HTMLElement>(
        'section[aria-label="Conta da vez"] button:not([disabled])',
      );
      if (botaoConta) {
        botaoConta.focus();
      } else {
        tituloRef.current?.focus();
      }
    };

    restaurarFocoFallback();
    queueMicrotask(restaurarFocoFallback);
    return () => {
      cancelado = true;
    };
  }, [caixaAberta]);

  return (
    <ImportarDropZone ano={dados.ano} mes={dados.mes}>
      <div ref={paginaRef} className="flex min-h-full flex-col pb-8">
        <h1 ref={tituloRef} tabIndex={-1} className="sr-only">
          {dados.tituloPeriodo}
        </h1>

        <Suspense fallback={null}>
          <FraseDoDiaBanner />
        </Suspense>

        {dados.erroLeitura ? (
          <section className="mx-auto my-6 flex w-full max-w-container-foco flex-col items-center gap-3 rounded-lg border border-hairline px-6 py-8 text-center">
            <div role="alert" className="flex flex-col items-center gap-3">
              <p className="text-sm text-negative">Não foi possível ler as contas.</p>
              <p className="text-rotulo text-fg-muted">
                Confira se a pasta das contas está acessível e tente de novo. Detalhe: {dados.erroLeitura}
              </p>
            </div>
            <Button
              size="sm"
              aria-busy={dados.refazendo || undefined}
              aria-disabled={dados.refazendo || undefined}
              onClick={() => !dados.refazendo && dados.tentarDeNovo()}
            >
              <RefreshCw aria-hidden="true" />
              Tentar de novo
            </Button>
          </section>
        ) : dados.semDados ? (
          <div className="mx-auto my-6 w-full max-w-container-foco px-6">
            <AvisoSemContas
              className="text-center"
              oferecerEscolherPasta
              texto="Nenhuma conta encontrada. Escolha a pasta onde ficam os PDFs das contas."
            />
          </div>
        ) : (
          <>
            {ultimoPago && (
              <div
                role="status"
                className="undo-strip flex flex-wrap items-center justify-between gap-3 border-b border-hairline bg-esmeralda-bg px-7 py-2.5 text-rotulo text-fg"
              >
                <span>
                  Marcada como paga: <strong>{ultimoPago.nome}</strong> (
                  <CurrencyCell centavos={ultimoPago.valorCentavos} />)
                </span>
                <button
                  type="button"
                  onClick={desfazerPelaFaixa}
                  className="rounded-sm text-rotulo text-fg-muted underline decoration-hairline-strong underline-offset-4 transition-colors hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta"
                >
                  Desfazer
                </button>
              </div>
            )}

            {dados.carregandoContas ? (
              <ContaDaVezPlaceholder />
            ) : mesSemContas ? (
              <MesSemContas nomeMes={dados.nomeMes} aoLancarAvulso={openCommandBar} />
            ) : (
              <>
                <ProximaAcaoCard
                  conta={fila.foco}
                  hoje={dados.hoje}
                  totalDoMes={fila.total}
                  nomeMes={dados.nomeMes}
                  podePular={fila.depois.length > 0}
                  aoPular={pularConta}
                  aoMarcarPaga={setUltimoPago}
                  aoLimparUltimoPago={aoLimparUltimoPago}
                />
                <div className="sr-only" role="status" aria-live="polite">
                  {anuncioConta && fila.foco ? `Conta da vez: ${fila.foco.entidadeNome}` : ""}
                </div>
              </>
            )}

            <DockIntermediario
              sobraCentavos={temContas ? dados.sobraCentavos : null}
              mostrarProximas={!dados.carregandoContas && !mesSemContas}
              depois={fila.depois}
              pagas={fila.pagas}
              total={fila.total}
              hoje={dados.hoje}
              aoPriorizar={priorizarConta}
              mostrarAnalise={!dados.carregando}
              analises={dados.analises}
            />

            <LinhaCaixaEntrada aberta={caixaAberta} aoAbrir={(caminho) => abrirCaixa(caminho)} />
            <PainelCaixaEntrada aberto={caixaAberta} caminhoInicial={caminhoCaixa} aoFechar={fecharCaixa} />
          </>
        )}
      </div>
    </ImportarDropZone>
  );
}
