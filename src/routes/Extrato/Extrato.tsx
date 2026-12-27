import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { FileUp, Plus, UploadCloud } from "lucide-react";
import { AvisoSemContas } from "@/components/sem-contas/AvisoSemContas";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useAnoDoContracheque } from "@/hooks/useAnoDoContracheque";
import { useNavegacaoMes } from "@/hooks/useNavegacaoMes";
import { opcoesScanMonth, opcoesScanYearTotal, useScanMonth } from "@/hooks/useScan";
import { temDialogoAberto } from "@/lib/atalhos";
import { useCtrlZDesfazer } from "@/lib/desfazerProtecao";
import { MESES_LABEL } from "@/lib/format";
import { mensagemErroExtrato } from "@/lib/mensagemErroExtrato";
import type { ContaSaida } from "@/types/domain";
import { Anotacoes, type PedidoDeFoco } from "./Anotacoes/Anotacoes";
import { ajustarFiltroParaMes, aplicarFiltroExtrato, FILTRO_VAZIO, filtroAtivo, type FiltroExtrato } from "./regrasFiltroExtrato";
import { BotaoFiltrosExtrato, ChipsFiltrosExtrato } from "./FiltrosExtrato";
import { ContasPorCategoria } from "./ContasPorCategoria";
import { ImportarDropZone, useImportacao } from "./ImportarDropZone";
import { ABA_DO_ITEM, MenuAdicionar, type AbaExtrato, type ItemAdicionar } from "./MenuAdicionar";
import { EstadoDaCaixa } from "./EstadoDaCaixa";
import { MaisAcoesAno, MaisAcoesAnotacoes, MaisAcoesContas } from "./MenuMaisAcoes";
import { NovoAvulsoDialog } from "./NovoAvulsoDialog";
import { ResumoMes } from "./ResumoMes";
import { SeletorPeriodoCapsula } from "@/components/periodo/SeletorPeriodoCapsula";
import { converterMesParaNumero } from "@/components/periodo/gradeMeses";
import { SubAbaContracheque } from "./SubAbaContracheque";
import { VisaoDoAno } from "./VisaoDoAno";

type Aba = AbaExtrato;

/** Painel rolável. `relative` segura dentro dele os `sr-only` (absolutos) —
 * sem isso eles escapavam do recorte e faziam a janela inteira rolar. */
const PAINEL = "relative min-h-0 flex-1 overflow-y-auto overflow-x-clip";

const EMPTY_CATEGORIAS: string[] = [];

function categoriasDe(contas: ContaSaida[] | undefined): string[] {
  if (!contas) return EMPTY_CATEGORIAS;
  const set = new Set<string>();
  for (const c of contas) {
    const cat = c.categoria?.trim();
    if (cat) set.add(cat);
  }
  return Array.from(set).sort((a, b) => a.localeCompare(b, "pt-BR"));
}

/**
 * Mês aberto sem contas: o vazio já é a porta de entrada — arrastar o PDF
 * para a janela, escolher os arquivos ou lançar um avulso, tudo a 1 clique.
 */
function MesVazio({
  onNovoAvulso,
  containerRef,
}: {
  onNovoAvulso: () => void;
  containerRef?: RefObject<HTMLDivElement | null>;
}) {
  const importacao = useImportacao();
  return (
    <div
      ref={containerRef}
      data-mes-vazio=""
      className="flex flex-col items-center gap-3 rounded-[var(--radius-card)] border-2 border-dashed border-border px-4 py-10 text-center"
    >
      <UploadCloud className="size-8 text-fg-muted" aria-hidden />
      <p className="text-sm text-fg-muted">Nenhuma conta neste mês. Arraste o PDF da conta para esta janela.</p>
      <div className="flex flex-wrap justify-center gap-2">
        {importacao && (
          <Button
            size="sm"
            onClick={() => !importacao.ocupado && importacao.escolherArquivos()}
            aria-disabled={importacao.ocupado}
            aria-busy={importacao.ocupado || undefined}
          >
            <FileUp />
            {importacao.ocupado ? "Importando…" : "Escolher PDFs"}
          </Button>
        )}
        <Button size="sm" variant="outline" onClick={onNovoAvulso}>
          <Plus />
          Lançar avulso
        </Button>
      </div>
    </div>
  );
}

/**
 * Moldura: sub-abas Contas · Ano · Contracheque · Anotações, o período num controle
 * só, o menu Adicionar (igual em todas) e o ⋯ de cada sub-aba.
 *
 * Cada aba só consulta o backend quando é aberta (a sub-aba Ano varre os 12
 * meses do disco); voltar a ela é instantâneo pelo cache do TanStack Query.
 * Anotações fica montada depois da primeira visita: o "Desfazer" de uma
 * remoção e o rascunho de "Nova conta" são estado local e sumiriam na troca.
 */
export function Extrato() {
  const queryClient = useQueryClient();
  useCtrlZDesfazer();
  const [aba, setAba] = useState<Aba>("contas");
  const [anotacoesVisitadas, setAnotacoesVisitadas] = useState(false);
  const [novoAvulsoAberto, setNovoAvulsoAberto] = useState(false);
  const [pedidoDeFoco, setPedidoDeFoco] = useState<PedidoDeFoco | null>(null);
  const botaoAdicionarRef = useRef<HTMLButtonElement>(null);

  const navegacao = useNavegacaoMes();
  const { ano, mes, anos, hoje, carregando, irPara, selecionarAno, erro: erroNavegacao, tentarDeNovo } = navegacao;
  useAnoDoContracheque({ ano, anos, ativo: aba === "contracheque", selecionarAno });
  const periodo = navegacao;

  const contasQuery = useScanMonth(ano, mes, { enabled: aba === "contas" });
  const contas = contasQuery.data;
  const categoriasExistentes = useMemo(() => categoriasDe(contas), [contas]);

  // O intervalo de datas vale só para o mês em que foi escolhido; a ordem acompanha a troca de mês.
  const [filtroBruto, setFiltroBruto] = useState<{ filtro: FiltroExtrato; mesDoIntervalo: string }>({
    filtro: FILTRO_VAZIO,
    mesDoIntervalo: "",
  });
  const [painelFiltrosAberto, setPainelFiltrosAberto] = useState(false);
  const [focoBuscaSeq, setFocoBuscaSeq] = useState(0);
  const mesVazioRef = useRef<HTMLDivElement>(null);
  const mesAnteriorRef = useRef("");
  const tinhaContasRef = useRef(false);

  const podeFiltrar =
    !carregando &&
    !erroNavegacao &&
    anos.length > 0 &&
    !contasQuery.isLoading &&
    !contasQuery.isError &&
    (contas?.length ?? 0) > 0;

  useEffect(() => {
    function aoTeclar(e: KeyboardEvent) {
      const outroDialogoOuMenu =
        document.querySelector('[role="menu"], [role="alertdialog"], [role="dialog"]:not([data-slot="popover-content"])') !== null ||
        (!painelFiltrosAberto && temDialogoAberto());
      if (aba !== "contas" || outroDialogoOuMenu) return;
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "f") {
        if (!podeFiltrar) return;
        e.preventDefault();
        if (painelFiltrosAberto) setFocoBuscaSeq((n) => n + 1);
        else setPainelFiltrosAberto(true);
      }
    }
    window.addEventListener("keydown", aoTeclar);
    return () => window.removeEventListener("keydown", aoTeclar);
  }, [aba, podeFiltrar, painelFiltrosAberto]);

  const chaveMes = `${ano ?? ""}-${mes ?? ""}`;

  // Se a última conta do mês acabou de ser removida e o foco ficou órfão, leva para o 1º botão de MesVazio.
  useLayoutEffect(() => {
    const mesmoMes = mesAnteriorRef.current === chaveMes;
    const tinhaContas = tinhaContasRef.current;
    mesAnteriorRef.current = chaveMes;
    tinhaContasRef.current = !contasQuery.isLoading && !contasQuery.isError && (contas?.length ?? 0) > 0;
    if (mesmoMes && tinhaContas && !contasQuery.isLoading && !contasQuery.isError && contas?.length === 0) {
      const ativo = document.activeElement;
      if (ativo == null || ativo === document.body) {
        mesVazioRef.current?.querySelector<HTMLButtonElement>("button")?.focus();
      }
    }
  }, [chaveMes, contas?.length, contasQuery.isLoading, contasQuery.isError]);
  const filtro = useMemo<FiltroExtrato>(
    () =>
      ajustarFiltroParaMes(filtroBruto.filtro, filtroBruto.mesDoIntervalo, chaveMes),
    [filtroBruto, chaveMes],
  );
  const filtrando = filtroAtivo(filtro);
  const contasFiltradas = useMemo(
    () => (contas ? aplicarFiltroExtrato(contas, filtro, hoje) : contas),
    [contas, filtro, hoje],
  );
  const mudarFiltro = useCallback(
    (novo: FiltroExtrato) => setFiltroBruto({ filtro: novo, mesDoIntervalo: chaveMes }),
    [chaveMes],
  );

  const cabecalhoFiltros = useMemo(
    () => (
      <BotaoFiltrosExtrato
        filtro={filtro}
        aoMudar={mudarFiltro}
        exibidas={contasFiltradas?.length ?? 0}
        total={contas?.length ?? 0}
        categorias={categoriasExistentes}
        hoje={hoje}
        anoAtual={ano}
        mesAtual={mes}
        aberto={painelFiltrosAberto}
        aoMudarAberto={setPainelFiltrosAberto}
        focoBuscaSeq={focoBuscaSeq}
      />
    ),
    [
      filtro,
      mudarFiltro,
      contasFiltradas?.length,
      contas?.length,
      categoriasExistentes,
      hoje,
      ano,
      mes,
      painelFiltrosAberto,
      focoBuscaSeq,
    ],
  );

  const prefetchMes = useCallback(
    (alvo: { ano?: string; mes?: string } | null | undefined) => {
      if (!alvo || !alvo.ano || !alvo.mes) return;
      queryClient.prefetchQuery(opcoesScanMonth(alvo.ano, alvo.mes));
    },
    [queryClient],
  );

  const trocarAba = useCallback((nova: Aba) => {
    setAba(nova);
    if (nova === "anotacoes") setAnotacoesVisitadas(true);
  }, []);

  const irParaContas = useCallback(() => trocarAba("contas"), [trocarAba]);

  const abrirMes = useCallback(
    (novoMes: string) => {
      irPara({ ano, mes: novoMes });
      setAba("contas");
      requestAnimationFrame(() => {
        const rotulo =
          document.getElementById("seletor-periodo-capsula-rotulo") ??
          document.querySelector<HTMLElement>('[title="Escolher período"]');
        rotulo?.focus();
      });
    },
    [ano, irPara],
  );

  const abrirNovoAvulso = useCallback(() => setNovoAvulsoAberto(true), []);

  const escolherAdicionar = useCallback(
    (item: ItemAdicionar) => {
      trocarAba(ABA_DO_ITEM[item]);
      if (item === "avulso") setNovoAvulsoAberto(true);
      else if (item === "anotacao") {
        setPedidoDeFoco((anterior) => ({
          alvo: "nova-anotacao",
          seq: (anterior?.seq ?? 0) + 1,
        }));
      }
    },
    [trocarAba],
  );

  const mostrarNasAnotacoes = useCallback((secao: "texto-livre" | "versoes") => {
    setPedidoDeFoco((anterior) => ({ alvo: secao, seq: (anterior?.seq ?? 0) + 1 }));
  }, []);

  const mesDisponivel = useCallback(
    (anoAlvo: number, mesAlvo: number | string) => {
      const anoStr = String(anoAlvo);
      if (periodo.anos.length > 0 && !periodo.anos.includes(anoStr)) return false;
      const numMes = typeof mesAlvo === "number" ? mesAlvo : converterMesParaNumero(mesAlvo);
      if (anoStr === periodo.ano) {
        return periodo.meses.some((m) => converterMesParaNumero(m) === numMes);
      }
      const mesesEmCache = queryClient.getQueryData<string[]>(["scan", "months", anoStr]);
      if (mesesEmCache) {
        return mesesEmCache.some((m) => converterMesParaNumero(m) === numMes);
      }
      return true;
    },
    [periodo.anos, periodo.ano, periodo.meses, queryClient],
  );

  return (
    <ImportarDropZone ano={ano} mes={mes}>
      <h1 className="sr-only">Extrato</h1>
      <Tabs value={aba} onValueChange={(v) => trocarAba((v as Aba) ?? "contas")} className="pagina flex h-full min-h-0 flex-col">
        <div className="flex flex-wrap items-center gap-2 pb-4">
          <TabsList>
            <TabsTrigger value="contas">Contas</TabsTrigger>
            <TabsTrigger
              value="ano"
              onPointerEnter={() => ano && queryClient.prefetchQuery(opcoesScanYearTotal(ano))}
              onFocus={() => ano && queryClient.prefetchQuery(opcoesScanYearTotal(ano))}
            >
              Ano
            </TabsTrigger>
            <TabsTrigger value="contracheque">Contracheque</TabsTrigger>
            <TabsTrigger value="anotacoes">Anotações</TabsTrigger>
          </TabsList>

          <div className="flex-1" />

          {/* Anotações e Ano têm o seletor na própria linha de cabeçalho */}
          {aba !== "anotacoes" && aba !== "ano" && (
            <SeletorPeriodoCapsula
              modo={aba === "contracheque" ? "ano" : "mes"}
              valor={{ ano: periodo.ano ?? String(hoje.getFullYear()), mes: periodo.mes }}
              anosDisponiveis={periodo.anos}
              mesesDisponiveis={periodo.meses}
              mesDisponivel={mesDisponivel}
              vizinhoAnterior={periodo.vizinhoAnterior}
              vizinhoSeguinte={periodo.vizinhoSeguinte}
              onEscolher={(alvo) => {
                if (aba === "contracheque") {
                  periodo.selecionarAno(alvo.ano);
                } else {
                  periodo.irPara({ ano: alvo.ano, mes: alvo.mes ?? periodo.mes ?? "OUT" });
                }
              }}
              onPrefetch={prefetchMes}
              hoje={hoje}
            />
          )}

          <MenuAdicionar aba={aba} semPeriodo={!ano || !mes} onEscolher={escolherAdicionar} botaoRef={botaoAdicionarRef} />

          {aba === "contas" && <MaisAcoesContas ano={ano} mes={mes} contas={contas} hoje={hoje} />}
          {aba === "ano" && <MaisAcoesAno ano={ano} />}
          {aba === "anotacoes" && <MaisAcoesAnotacoes onMostrar={mostrarNasAnotacoes} />}
        </div>

        <TabsContent value="contas" className={`flex flex-col ${PAINEL}`}>
          {/* Troca de mês sem mouse: o leitor de tela ouve onde o foco "caiu". */}
          <p role="status" className="sr-only">
            {mes && ano ? `Extrato de ${MESES_LABEL[mes] ?? mes} de ${ano}` : ""}
          </p>

          {carregando ? (
            <p role="status" className="text-sm text-fg-muted">Carregando…</p>
          ) : erroNavegacao ? (
            <div role="alert" className="flex flex-col items-start gap-2 py-10">
              <p className="text-sm text-negative">Não foi possível ler as pastas de contas.</p>
              <Button type="button" variant="outline" size="sm" onClick={tentarDeNovo}>
                Tentar de novo
              </Button>
            </div>
          ) : anos.length === 0 ? (
            <AvisoSemContas
              className="py-10"
              oferecerEscolherPasta
              texto="Nenhuma conta encontrada. Escolha a pasta onde ficam as contas."
            />
          ) : contasQuery.isLoading ? (
            <p role="status" className="text-sm text-fg-muted">Carregando contas do mês…</p>
          ) : contasQuery.isError ? (
            <p role="alert" className="text-sm text-negative">Erro ao carregar contas: {mensagemErroExtrato(contasQuery.error)}</p>
          ) : !contas?.length ? (
            <MesVazio onNovoAvulso={abrirNovoAvulso} containerRef={mesVazioRef} />
          ) : (
            <>
              <div data-heroi-contas="" className="flex items-start gap-4 border-b border-border pb-4">
                <ResumoMes contas={contas} hoje={hoje} mesRotulo={(MESES_LABEL[mes ?? ""] ?? "").toLowerCase()} />
                <div className="ml-auto">{cabecalhoFiltros}</div>
              </div>
              <ChipsFiltrosExtrato
                filtro={filtro}
                aoMudar={mudarFiltro}
                exibidas={contasFiltradas?.length ?? 0}
                total={contas.length}
              />
              <ContasPorCategoria
                contas={contas}
                filtradas={filtrando ? (contasFiltradas ?? []) : null}
                hoje={hoje}
                chavePeriodo={chaveMes}
                manterOrdem={filtro.ordem !== "padrao"}
              />
              {(() => {
                const semResultados = filtrando && !contasFiltradas?.length;
                return (
                  <p
                    role="status"
                    aria-label="Resultado dos filtros"
                    className={semResultados ? "py-6 text-center text-sm text-fg-muted" : "sr-only"}
                  >
                    {semResultados ? "Nenhuma conta com esses filtros. Use «Limpar tudo»" : ""}
                  </p>
                );
              })()}
            </>
          )}
          <div className="sticky bottom-0 mt-auto bg-bg pt-3">
            <EstadoDaCaixa />
          </div>
        </TabsContent>

        <TabsContent value="ano" className={PAINEL}>
          <VisaoDoAno
            ano={ano}
            mesSelecionado={mes}
            onAbrirMes={abrirMes}
            hoje={hoje}
            anosDisponiveis={periodo.anos}
            onMudarAno={(novoAno) => periodo.selecionarAno(novoAno)}
          />
        </TabsContent>

        <TabsContent value="contracheque" className={PAINEL}>
          <SubAbaContracheque ano={ano} aoIrParaContas={irParaContas} />
        </TabsContent>

        <TabsContent value="anotacoes" keepMounted={anotacoesVisitadas} className={PAINEL}>
          <Anotacoes pedidoDeFoco={pedidoDeFoco} ativa={aba === "anotacoes"} />
        </TabsContent>
      </Tabs>

      {ano && mes && novoAvulsoAberto && (
        <NovoAvulsoDialog
          ano={ano}
          mes={mes}
          open
          onOpenChange={setNovoAvulsoAberto}
          categoriasExistentes={categoriasExistentes}
          retornoFoco={botaoAdicionarRef}
        />
      )}
    </ImportarDropZone>
  );
}
