import { useCallback, useEffect, useMemo, useRef, type Ref } from "react";
import { FileUp, UploadCloud } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { AvisoSemContas } from "@/components/sem-contas/AvisoSemContas";
import { Button, buttonVariants } from "@/components/ui/button";
import { SeletorPeriodoCapsula } from "@/components/periodo/SeletorPeriodoCapsula";
import { converterMesParaNumero } from "@/components/periodo/gradeMeses";
import { useHoje } from "@/hooks/useHoje";
import { useNavegacaoMes } from "@/hooks/useNavegacaoMes";
import { useOrcamentoRead } from "@/hooks/useOrcamento";
import { opcoesScanMonth, useScanListYears, useScanMonth } from "@/hooks/useScan";
import { atalhoPorId, casaAtalho, temDialogoAberto } from "@/lib/atalhos";
import { useCtrlZDesfazer } from "@/lib/desfazerProtecao";
import { mensagemDeErro } from "@/lib/erros";
import { MESES_LABEL, ORDEM_MESES } from "@/lib/format";
import { ImportarDropZone, useImportacao } from "@/routes/Extrato/ImportarDropZone";
import { comparativoOrcamento, contaDoMes, pedemVoce, porVencimento } from "@/lib/orcamento";
import { RendaExtra } from "./RendaExtra";
import { normalizarSiglaMes, rotuloDaBase, useReceitaDoMes } from "@/hooks/useRenda";
import { opcoesRendaExtra, somarRendaExtra, useRendaExtraDoMes } from "@/hooks/useRendaExtra";
import { ListaVencimentos, type ListaVencimentosHandle } from "./ListaVencimentos";
import { TopoOrcamento } from "./TopoOrcamento";

// Referências estáveis enquanto as queries não têm dado: `?? []` criaria um
// objeto novo a cada render e desfaria os `useMemo` abaixo.
const SEM_LISTA: never[] = [];
const SEM_METAS: Record<string, number> = {};

function emCampoDeTexto(alvo: EventTarget | null): boolean {
  if (!(alvo instanceof HTMLElement)) return false;
  return (
    alvo.isContentEditable ||
    alvo instanceof HTMLInputElement ||
    alvo instanceof HTMLTextAreaElement ||
    alvo instanceof HTMLSelectElement ||
    Boolean(alvo.closest('[contenteditable=""], [contenteditable="true"]'))
  );
}

/** Leitura falhou: diz qual e deixa tentar de novo, em vez de pintar um mês vazio que parece dado perdido. */
function FalhaLeitura({
  texto,
  erro,
  aoTentar,
  tentando = false,
}: {
  texto: string;
  erro: unknown;
  aoTentar: () => void;
  tentando?: boolean;
}) {
  return (
    <div className="flex flex-wrap items-center gap-3 text-sm text-negative">
      <p role="alert">
        {texto} ({mensagemDeErro(erro)}).
      </p>
      <Button
        variant="ghost"
        size="sm"
        aria-disabled={tentando || undefined}
        aria-busy={tentando || undefined}
        onClick={() => !tentando && aoTentar()}
      >
        {tentando ? "Tentando…" : "Tentar de novo"}
      </Button>
    </div>
  );
}

/**
 * O mês tem contas, mas nenhuma com valor (PDF sem valor lido) e nenhuma meta:
 * não há o que comparar. O valor se preenche no Extrato.
 */
function MesSemValores({
  nomeMes,
  quantidade,
  linkRef,
}: {
  nomeMes: string;
  quantidade: number;
  linkRef?: Ref<HTMLAnchorElement>;
}) {
  return (
    <section
      aria-label="Contas sem valor neste mês"
      className="flex flex-col items-center gap-3 rounded-card border border-dashed border-border px-6 py-8 text-center"
    >
      <p className="text-sm text-fg">
        {quantidade === 1 ? `1 conta de ${nomeMes} ainda sem valor.` : `${quantidade} contas de ${nomeMes} ainda sem valor.`}
      </p>
      <p className="text-xs text-fg-muted">Preencha o valor no Extrato e as categorias aparecem aqui.</p>
      <Link ref={linkRef} to="/extrato" className={buttonVariants({ size: "sm" })}>
        Abrir Extrato
      </Link>
    </section>
  );
}

/**
 * Vazio produtivo: o mês existe mas não tem contas. "Escolher PDFs" abre o seletor
 * do Windows (Tab + Enter), pelo mesmo caminho do arrastar; ‹ › continua na barra de cima.
 */
function MesSemContas({ nomeMes }: { nomeMes: string }) {
  const importacao = useImportacao();
  return (
    <section
      aria-label="Nenhuma conta neste mês"
      className="flex flex-col items-center gap-3 rounded-card border border-dashed border-border px-6 py-8 text-center"
    >
      <UploadCloud className="size-6 text-fg-subtle" aria-hidden="true" />
      <p className="text-sm text-fg">Nenhuma conta em {nomeMes} ainda.</p>
      <p className="text-xs text-fg-muted">
        Arraste o PDF para esta janela.
      </p>
      {importacao && (
        <Button
          size="sm"
          onClick={() => !importacao.ocupado && importacao.escolherArquivos()}
          aria-disabled={importacao.ocupado || undefined}
          aria-busy={importacao.ocupado || undefined}
        >
          <FileUp />
          Escolher PDFs
        </Button>
      )}
    </section>
  );
}

export function Orcamentos() {
  const {
    ano,
    mes,
    meses,
    carregando: navegando,
    erro: erroNavegacao,
    tentarDeNovo,
    vizinhoAnterior,
    vizinhoSeguinte,
    irPara,
  } = useNavegacaoMes();
  const queryClient = useQueryClient();
  // Um ouvinte de Ctrl+Z só, o de `oferecerDesfazer`: desfaz a última meta gravada ou limpa.
  useCtrlZDesfazer();
  // Prefetch por intenção (mesma forma do Extrato): o mouse para no botão, ou o Tab chega nele,
  // antes do clique; o mês vizinho já está no cache quando a troca acontece.
  const prefetchMes = useCallback(
    (alvo: { ano: string | undefined; mes: string } | undefined) => {
      if (!alvo?.ano || !alvo.mes) return;
      queryClient.prefetchQuery(opcoesScanMonth(alvo.ano, alvo.mes));
      const siglaAlvo = normalizarSiglaMes(alvo.mes);
      const indice = siglaAlvo ? ORDEM_MESES.indexOf(siglaAlvo) : -1;
      if (indice >= 0) queryClient.prefetchQuery(opcoesRendaExtra(alvo.ano, String(indice + 1).padStart(2, "0")));
    },
    [queryClient],
  );

  // Alt+← / Alt+→ (registro em `atalhos.ts`). Sempre com `preventDefault`, até na ponta da lista:
  // no WebView2 Alt+← é «voltar» e, com o roteador por hash, a aba trocaria de rota.
  useEffect(() => {
    function aoTeclar(evento: KeyboardEvent) {
      const anterior = casaAtalho(evento, atalhoPorId("mes-anterior").teclas);
      if (!anterior && !casaAtalho(evento, atalhoPorId("mes-seguinte").teclas)) return;
      evento.preventDefault();
      if (evento.isComposing || evento.keyCode === 229 || temDialogoAberto() || emCampoDeTexto(evento.target)) return;
      irPara(anterior ? vizinhoAnterior : vizinhoSeguinte);
    }
    window.addEventListener("keydown", aoTeclar);
    return () => window.removeEventListener("keydown", aoTeclar);
  }, [irPara, vizinhoAnterior, vizinhoSeguinte]);

  const anosQuery = useScanListYears();
  const anos = anosQuery.data ?? SEM_LISTA;

  const contasQuery = useScanMonth(ano, mes);
  const orcamentoQuery = useOrcamentoRead();
  const receitaDoMes = useReceitaDoMes(ano, mes, orcamentoQuery.data?.receitaMensalPrevista ?? null);
  const siglaMes = normalizarSiglaMes(mes);
  const mesNum = siglaMes ? ORDEM_MESES.indexOf(siglaMes) + 1 : mes ? converterMesParaNumero(mes) : null;
  const indiceMes = mesNum != null ? mesNum - 1 : -1;
  const numeroMes = mesNum != null ? String(mesNum).padStart(2, "0") : undefined;
  const rendaExtraQuery = useRendaExtraDoMes(ano, numeroMes);
  // Quando `renda_do_ano` já trouxe a linha do mês, `receitaComRendaExtraCentavos` atende o topo sem travar a aba inteira.
  const receitaComExtra =
    rendaExtraQuery.data != null && !rendaExtraQuery.isError
      ? somarRendaExtra(receitaDoMes.receitaCentavos, rendaExtraQuery.data)
      : receitaDoMes.receitaComRendaExtraCentavos;
  const contas = contasQuery.data ?? SEM_LISTA;
  const metas = orcamentoQuery.data?.metas ?? SEM_METAS;
  const hoje = useHoje();
  // `renda_do_ano` usa `Local::now()` no Rust; na virada do dia invalida para não congelar receita.
  const dia = hoje.toDateString();
  const diaVisto = useRef(dia);
  useEffect(() => {
    if (diaVisto.current === dia) return;
    diaVisto.current = dia;
    void queryClient.invalidateQueries({ queryKey: ["renda", "ano"] });
    void queryClient.invalidateQueries({ queryKey: ["scan"] });
  }, [dia, queryClient]);
  const mesPassado = Boolean(ano && indiceMes >= 0 && Number(ano) * 12 + indiceMes < hoje.getFullYear() * 12 + hoje.getMonth());

  const linhas = useMemo(() => comparativoOrcamento(contas, metas, hoje), [contas, metas, hoje]);
  const listaRef = useRef<ListaVencimentosHandle>(null);
  const extratoLinkRef = useRef<HTMLAnchorElement>(null);
  const conta = useMemo(() => contaDoMes(linhas, receitaComExtra), [linhas, receitaComExtra]);
  const pedem = useMemo(() => pedemVoce(linhas, contas, hoje), [linhas, contas, hoje]);
  const lista = useMemo(
    () => (ano && mes ? porVencimento(linhas, contas, hoje, ano, siglaMes ?? mes) : null),
    [linhas, contas, hoje, ano, mes, siglaMes],
  );

  const rendaExtraPendente =
    receitaDoMes.base == null &&
    rendaExtraQuery.isPending &&
    !rendaExtraQuery.isError &&
    !rendaExtraQuery.isFetched &&
    !!numeroMes;
  const carregando =
    navegando ||
    anosQuery.isLoading ||
    contasQuery.isLoading ||
    orcamentoQuery.isLoading ||
    receitaDoMes.carregando ||
    rendaExtraPendente;
  const mesNome = siglaMes ? MESES_LABEL[siglaMes] : (mesNum ? (MESES_LABEL[ORDEM_MESES[mesNum - 1]] ?? mes) : (mes ?? "—"));
  const mesLabel = mes && ano ? `${mesNome} ${ano}` : "—";

  const mesDisponivel = useCallback(
    (anoAlvo: number, mesAlvo: number | string) => {
      const anoStr = String(anoAlvo);
      if (anos.length > 0 && !anos.includes(anoStr)) return false;
      const numMes = typeof mesAlvo === "number" ? mesAlvo : converterMesParaNumero(mesAlvo);
      if (anoStr === ano) {
        return meses.some((m) => converterMesParaNumero(m) === numMes);
      }
      const mesesEmCache = queryClient.getQueryData<string[]>(["scan", "months", anoStr]);
      if (mesesEmCache) {
        return mesesEmCache.some((m) => converterMesParaNumero(m) === numMes);
      }
      return true;
    },
    [anos, ano, meses, queryClient],
  );

  return (
    <ImportarDropZone ano={ano} mes={mes}>
      <div data-tema="orcamentos" className="pagina flex min-h-full flex-col">
        <h1 className="sr-only">Orçamentos</h1>

        {/* Cabeçalho ‹ mês › (estrutura idêntica ao Extrato) */}
        <div className="flex items-center justify-between pb-4">
          <div className="flex items-center gap-2">
            <SeletorPeriodoCapsula
              modo="mes"
              valor={{ ano: ano ?? String(hoje.getFullYear()), mes }}
              anosDisponiveis={anos}
              mesesDisponiveis={meses}
              mesDisponivel={mesDisponivel}
              vizinhoAnterior={vizinhoAnterior}
              vizinhoSeguinte={vizinhoSeguinte}
              onEscolher={(alvo) => irPara({ ano: alvo.ano, mes: alvo.mes ?? mes ?? "09" })}
              onPrefetch={prefetchMes}
              hoje={hoje}
            />
            <span className="sr-only" role="status">
              Orçamentos de {mesLabel}
            </span>
          </div>
        </div>

        {/* N1 — valor sem destino, próxima conta e «pedem você» */}
        {carregando ? (
          <p role="status" className="text-sm text-fg-muted">
            Carregando…
          </p>
        ) : orcamentoQuery.isError ? (
          <FalhaLeitura
            texto="Não foi possível ler metas e receita"
            erro={orcamentoQuery.error}
            aoTentar={() => void orcamentoQuery.refetch()}
            tentando={orcamentoQuery.isFetching}
          />
        ) : contasQuery.isError ? (
          <FalhaLeitura
            texto={`Não foi possível ler as contas de ${mesLabel}`}
            erro={contasQuery.error}
            aoTentar={() => void contasQuery.refetch()}
            tentando={contasQuery.isFetching}
          />
        ) : erroNavegacao != null || anosQuery.isError ? (
          <FalhaLeitura
            texto="Não foi possível ler as pastas de contas"
            erro={erroNavegacao ?? anosQuery.error}
            aoTentar={() => {
              if (erroNavegacao != null && tentarDeNovo) {
                tentarDeNovo();
              } else {
                void anosQuery.refetch?.();
              }
            }}
            tentando={anosQuery.isFetching}
          />
        ) : anos.length === 0 ? (
          <AvisoSemContas texto="Nenhuma conta encontrada. Configure a pasta raiz em Configurações." />
        ) : (
          <>
            <TopoOrcamento
              key={`topo-${ano}-${numeroMes ?? mes}`}
              receitaCentavos={receitaComExtra}
              receitaBaseCentavos={receitaDoMes.receitaCentavos}
              receitaPrevistaCentavos={receitaDoMes.previstaCentavos}
              origemReceita={rotuloDaBase(receitaDoMes.base)}
              receitaEditavel={receitaDoMes.base !== "contracheque"}
              semContrachequeNoPassado={mesPassado && receitaDoMes.base === "nenhuma"}
              conta={conta}
              pedem={pedem}
              proxima={lista?.proxima ?? null}
              diasAteProxima={lista?.diasAteProxima ?? null}
              mes={siglaMes ?? mes ?? ""}
              onIrPara={(categoria) => {
                if (listaRef.current) {
                  listaRef.current.abrir(categoria);
                } else {
                  extratoLinkRef.current?.scrollIntoView?.({ block: "center", behavior: "smooth" });
                  extratoLinkRef.current?.focus();
                }
              }}
              rendaExtra={ano && numeroMes ? <RendaExtra key={`${ano}-${numeroMes}`} ano={ano} mes={numeroMes} somada={receitaDoMes.receitaCentavos != null} /> : undefined}
            />

            {mes && ano && linhas.length === 0 && contas.length > 0 ? (
              <MesSemValores nomeMes={mesLabel} quantidade={contas.length} linkRef={extratoLinkRef} />
            ) : !mes || !ano || !lista || linhas.length === 0 ? (
              <MesSemContas nomeMes={mesLabel} />
            ) : (
              // `key` por mês: o detalhe aberto e a linha ativa não passam de um mês para outro.
              <ListaVencimentos key={`${ano}-${mes}`} ref={listaRef} lista={lista} contas={contas} hoje={hoje} ano={ano} mes={siglaMes ?? mes} />
            )}
          </>
        )}
      </div>
    </ImportarDropZone>
  );
}
