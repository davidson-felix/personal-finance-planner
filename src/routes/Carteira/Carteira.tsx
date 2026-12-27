import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { mensagemAtualizacao } from "@/lib/cotacoes";
import { useSearchParams } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { avisarErro, avisarGravado } from "@/lib/feedback";
import { useAgora, useAgoraNoInstante } from "@/hooks/useAgora";
import { useHoje } from "@/hooks/useHoje";
import { useCapacidadeAporteMesAtual } from "@/hooks/useCapacidadeAporte";
import { useIsFetching, useQueryClient } from "@tanstack/react-query";
import {
  CHAVE_APORTADO,
  CHAVE_POSICOES,
  usePortfolioAtivoRemover,
  usePortfolioAtivoRestaurar,
  usePortfolioAtualizarCotacoes,
  usePortfolioListar,
  useSugestaoAportes,
} from "@/hooks/usePortfolio";
import { CHAVE_STATUS_B3, usePortfolioStatusB3 } from "@/hooks/usePortfolioB3";
import {
  type ClasseCarteira,
  SLUG_POR_CLASSE,
  TIPO_PADRAO_POR_CLASSE,
  agruparPorClasse,
  cotacaoMaisAntiga,
  resolverClasseDaUrl,
  resumoPatrimonioAlocado,
} from "@/lib/alocacao";
import { formatarTempoCotacoes, instanteCotacaoDesatualiza } from "@/lib/cotacoes";
import { filtrarPosicoes } from "@/lib/filtrarPosicoes";
import { executarDesfazer, oferecerDesfazer, useCtrlZDesfazer } from "@/lib/desfazerProtecao";
import { traduzirErroCarteira } from "@/lib/mensagemErroCarteira";
import { listarAvisosCarteira } from "@/lib/avisosCarteira";
import type { PosicaoComCotacao, TipoAtivo } from "@/types/domain";
import { BotaoAvisosCarteira, PainelAvisosCarteira } from "./AvisosCarteira";
import { EditarAtivoDialog } from "./EditarAtivoDialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useImportarB3ComAtalho } from "./ImportarB3";
import { NovoAtivoDialog } from "./NovoAtivoDialog";
import { BarraAlocacao, ROTULO_ALOCACAO_CLASSES } from "./BarraAlocacao";
import { TabelaPosicoes } from "./TabelaPosicoes";
import { FaixaResumo } from "./FaixaResumo";
import { VenderAtivoDialog } from "./VenderAtivoDialog";

/**
 * De onde o "Novo ativo" foi aberto. Só o aporte do mês carrega a sugestão:
 * pelo cabeçalho ou por uma classe, o valor seria de outra classe.
 */
type OrigemNovoAtivo = "cabecalho" | "aporte" | "sub-aba";

interface AberturaNovoAtivo {
  origem: OrigemNovoAtivo;
  tipoInicial?: TipoAtivo;
}

// Referência estável enquanto a query não tem dado — `?? []` criaria um
// array novo a cada render e invalidaria os useMemo abaixo.
const SEM_POSICOES: PosicaoComCotacao[] = [];

const RELOGIO_COTACOES_MS = 60_000;

/**
 * O relógio mora aqui, e não em `Carteira`: o tick de 60 s re-renderiza só este rótulo, em vez da
 * rota inteira e da tabela ativa. Sem o relógio, "cotações há 5 min" congelaria até a próxima atualização.
 */
const InfoCotacoes = memo(function InfoCotacoes({
  cotacaoAntigaIso,
  atualizando,
}: {
  cotacaoAntigaIso: string | null;
  atualizando?: boolean;
}) {
  const agora = useAgora(RELOGIO_COTACOES_MS);
  const info = formatarTempoCotacoes(cotacaoAntigaIso, agora);
  return (
    <>
      <span role="status" aria-live="polite" className="sr-only">
        {atualizando ? "Atualizando cotações…" : ""}
      </span>
      {atualizando ? (
        <span className="text-fg-muted">Atualizando…</span>
      ) : (
        <span className={info.desatualizada ? "text-warning" : "text-fg-muted"}>{info.texto}</span>
      )}
    </>
  );
});

function emCampoDeTexto(alvo: EventTarget | null): boolean {
  if (!(alvo instanceof HTMLElement)) return false;
  return (
    alvo.isContentEditable ||
    alvo instanceof HTMLInputElement ||
    alvo instanceof HTMLTextAreaElement ||
    alvo instanceof HTMLSelectElement
  );
}

function dialogoAberto(): boolean {
  return (
    document.querySelector(
      "[role='dialog'], [role='alertdialog'], [role='menu'], [role='listbox']",
    ) !== null
  );
}

export function Carteira() {
  useCtrlZDesfazer();
  const statusB3 = usePortfolioStatusB3();
  const posicoesQuery = usePortfolioListar();
  const atualizarCotacoes = usePortfolioAtualizarCotacoes();
  const removerAtivo = usePortfolioAtivoRemover();
  const restaurarAtivo = usePortfolioAtivoRestaurar();
  const queryClient = useQueryClient();
  const hoje = useHoje();
  const dia = hoje.toDateString();
  const diaVisto = useRef(dia);
  useEffect(() => {
    if (diaVisto.current === dia) return;
    diaVisto.current = dia;
    void queryClient.invalidateQueries({ queryKey: CHAVE_POSICOES });
    void queryClient.invalidateQueries({ queryKey: CHAVE_STATUS_B3 }, { cancelRefetch: false });
  }, [dia, queryClient]);
  const desfazendoRemocaoRef = useRef(false);
  const atualizandoCotacoesRef = useRef(false);
  const recarregandoCarteiraRef = useRef(false);
  const [tentandoAbrirCarteira, setTentandoAbrirCarteira] = useState(false);
  const gatilhoLinhaRef = useRef<HTMLElement | null>(null);
  const confirmouRemocaoRef = useRef(false);
  const removendoAnteriorRef = useRef<PosicaoComCotacao | null>(null);
  const sobraDoMes = useCapacidadeAporteMesAtual();
  const { capacidadeAporteCentavos: capacidadeLida, carregando: carregandoCapacidade } = sobraDoMes;
  const {
    mes,
    receitaCentavos,
    contasCentavos,
    rotuloBaseReceita,
    aportadoCentavos,
    erroAportado,
    refazerAportado,
  } = sobraDoMes;
  const { aportesSemCambio } = sobraDoMes;
  const saldoResolvido =
    sobraDoMes.saldoNaContaCentavos !== undefined
      ? sobraDoMes.saldoNaContaCentavos
      : (sobraDoMes.capacidadeAporteCentavos ?? null);
  const saldoNaContaCentavos = carregandoCapacidade ? null : saldoResolvido;
  const contaDaSobra = useMemo(
    () => ({
      mes,
      receitaCentavos,
      contasCentavos,
      saldoNaContaCentavos,
      rotuloBaseReceita,
      aportadoCentavos,
      erroAportado: erroAportado === true,
      aportesSemCambio,
    }),
    [
      mes,
      receitaCentavos,
      contasCentavos,
      saldoNaContaCentavos,
      rotuloBaseReceita,
      aportadoCentavos,
      erroAportado,
      aportesSemCambio,
    ],
  );
  // Enquanto scan e orçamento carregam, a capacidade é provisória (receita sem descontar as contas):
  // fica `null`, a mesma chave da primeira sugestão, e a tela mostra "—" em vez de um valor errado.
  const capacidadeAporteCentavos = carregandoCapacidade ? null : capacidadeLida;
  const sugestaoQuery = useSugestaoAportes(capacidadeAporteCentavos);
  const [parametros, setParametros] = useSearchParams();

  const [novoAtivo, setNovoAtivo] = useState<AberturaNovoAtivo | null>(null);
  const [editando, setEditando] = useState<PosicaoComCotacao | null>(null);
  const [vendendo, setVendendo] = useState<PosicaoComCotacao | null>(null);
  const [removendo, setRemovendo] = useState<PosicaoComCotacao | null>(null);
  const { disparar: dispararImportarB3, ocupado: importandoB3 } = useImportarB3ComAtalho();
  const [editandoMetas, setEditandoMetas] = useState(false);
  const origemMetasRef = useRef<"menu" | "barra">("menu");
  const handleAbrirEditarMetasMenu = useCallback(() => {
    if (posicoesQuery.isLoading || posicoesQuery.isError || tentandoAbrirCarteira || (posicoesQuery.data?.length ?? 0) === 0) {
      return;
    }
    origemMetasRef.current = "menu";
    setEditandoMetas(true);
  }, [posicoesQuery.isLoading, posicoesQuery.isError, tentandoAbrirCarteira, posicoesQuery.data?.length]);
  const handleAbrirEditarMetasBarra = useCallback(() => {
    origemMetasRef.current = "barra";
    setEditandoMetas(true);
  }, []);
  const handleFecharEditarMetas = useCallback(() => setEditandoMetas(false), []);
  const botaoMaisOpcoesRef = useRef<HTMLButtonElement>(null);
  const botaoEditarMetasBarraRef = useRef<HTMLButtonElement>(null);
  const editandoMetasAnteriorRef = useRef(false);
  const [busca, setBusca] = useState("");
  const buscaDiferida = useDeferredValue(busca);
  const handleLimparBusca = useCallback(() => setBusca(""), []);
  const buscaInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    function aoTeclar(evento: KeyboardEvent) {
      if (
        evento.key !== "/" ||
        evento.ctrlKey ||
        evento.altKey ||
        evento.metaKey ||
        evento.isComposing ||
        evento.keyCode === 229 ||
        evento.repeat ||
        evento.defaultPrevented
      ) {
        return;
      }
      if (emCampoDeTexto(evento.target) || dialogoAberto()) return;
      const campo = buscaInputRef.current;
      if (!campo) return;
      evento.preventDefault();
      campo.focus();
    }
    window.addEventListener("keydown", aoTeclar);
    return () => window.removeEventListener("keydown", aoTeclar);
  }, []);

  const [avisosAberto, setAvisosAberto] = useState(false);
  const botaoAvisosRef = useRef<HTMLButtonElement>(null);

  const posicoes = posicoesQuery.data ?? SEM_POSICOES;
  const podeEditarMetas =
    !posicoesQuery.isLoading && !posicoesQuery.isError && !tentandoAbrirCarteira && posicoes.length > 0;
  useEffect(() => {
    if (editandoMetas && (posicoes.length === 0 || posicoesQuery.isError)) {
      setEditandoMetas(false);
    }
  }, [editandoMetas, posicoes.length, posicoesQuery.isError]);
  useEffect(() => {
    if (editandoMetasAnteriorRef.current && !editandoMetas && podeEditarMetas && !deveFocarFiltroAtivoRef.current) {
      const alvo =
        origemMetasRef.current === "barra"
          ? (botaoEditarMetasBarraRef.current ?? botaoMaisOpcoesRef.current)
          : botaoMaisOpcoesRef.current;
      alvo?.focus();
    }
    editandoMetasAnteriorRef.current = editandoMetas;
  }, [editandoMetas, podeEditarMetas]);
  const porClasse = useMemo(() => agruparPorClasse(posicoes), [posicoes]);
  const resumoPatrimonio = useMemo(() => resumoPatrimonioAlocado(posicoes), [posicoes]);
  const cotacaoAntigaIso = useMemo(() => cotacaoMaisAntiga(posicoes), [posicoes]);
  // O aviso de cotação antiga só muda quando a mais antiga passa de 24 h: acorda nesse instante, sem tick por minuto na rota.
  const agoraTick = useAgoraNoInstante(instanteCotacaoDesatualiza(cotacaoAntigaIso));

  const classeSelecionada = useMemo<ClasseCarteira | null>(() => {
    return resolverClasseDaUrl(parametros);
  }, [parametros]);

  const posicoesFiltradas = useMemo(() => {
    const listaBase = classeSelecionada ? porClasse[classeSelecionada] : posicoes;
    return filtrarPosicoes(listaBase, buscaDiferida);
  }, [classeSelecionada, porClasse, posicoes, buscaDiferida]);

  const avisos = useMemo(
    () =>
      listarAvisosCarteira({
        statusB3: statusB3.data,
        resumo: resumoPatrimonio,
        cotacaoAntigaIso,
        agora: agoraTick,
      }),
    [statusB3.data, resumoPatrimonio, cotacaoAntigaIso, agoraTick],
  );

  // Estável entre renders pra `React.memo` segurar.
  const abrirNovoAtivoPeloAporte = useCallback((tipo: TipoAtivo) => {
    setNovoAtivo({ origem: "aporte", tipoInicial: tipo });
  }, []);
  const abrirNovoAtivoPelaClasse = useCallback((tipo: TipoAtivo) => {
    setNovoAtivo({ origem: "sub-aba", tipoInicial: tipo });
  }, []);
  const abrirNovoAtivoPeloCabecalho = useCallback(() => setNovoAtivo({ origem: "cabecalho" }), []);

  const handleSelecionarClasse = useCallback(
    (classe: ClasseCarteira | null) => {
      if (!classe) {
        setParametros({}, { replace: true });
      } else {
        setParametros({ classe: SLUG_POR_CLASSE[classe] }, { replace: true });
      }
    },
    [setParametros],
  );

  const handleAdicionarNaLista = useCallback(() => {
    if (classeSelecionada) {
      abrirNovoAtivoPelaClasse(TIPO_PADRAO_POR_CLASSE[classeSelecionada]);
    } else {
      abrirNovoAtivoPeloCabecalho();
    }
  }, [classeSelecionada, abrirNovoAtivoPelaClasse, abrirNovoAtivoPeloCabecalho]);

  const refazendoSugestaoRef = useRef(false);
  const [tentandoSugestao, setTentandoSugestao] = useState(false);
  const buscandoAportado = useIsFetching({ queryKey: CHAVE_APORTADO }) > 0;
  const tentarDeNovoSugestao = useCallback(() => {
    if (refazendoSugestaoRef.current) return;
    refazendoSugestaoRef.current = true;
    const promessas: Promise<unknown>[] = [];
    // Sem o aportado não há sobra para pedir a sugestão; se as duas leituras falharam, refaz as duas.
    if (erroAportado) {
      const p: unknown = refazerAportado?.();
      if (p instanceof Promise) promessas.push(p);
    }
    if (!erroAportado || sugestaoQuery.isError) {
      promessas.push(sugestaoQuery.refetch());
    }
    if (promessas.length === 0) {
      refazendoSugestaoRef.current = false;
      return;
    }
    setTentandoSugestao(true);
    void Promise.allSettled(promessas).finally(() => {
      refazendoSugestaoRef.current = false;
      setTentandoSugestao(false);
    });
  }, [sugestaoQuery.refetch, sugestaoQuery.isError, erroAportado, refazerAportado]);

  const capturarGatilhoTabela = useCallback(() => {
    const ativo = document.activeElement;
    gatilhoLinhaRef.current =
      ativo instanceof HTMLElement && ativo.closest("table") ? ativo : null;
  }, []);

  const handleEditarPosicao = useCallback(
    (p: PosicaoComCotacao) => {
      capturarGatilhoTabela();
      setEditando(p);
    },
    [capturarGatilhoTabela],
  );

  const handleRemoverPosicao = useCallback(
    (p: PosicaoComCotacao) => {
      capturarGatilhoTabela();
      setRemovendo(p);
    },
    [capturarGatilhoTabela],
  );

  const deveFocarFiltroAtivoRef = useRef(false);

  const adicionarPrimeiroRef = useRef<HTMLButtonElement>(null);

  const focarFiltroAtivo = useCallback(() => {
    const focar = () => {
      const secao = document.querySelector<HTMLElement>(
        `section[aria-label="${ROTULO_ALOCACAO_CLASSES}"]`,
      );
      const botaoAtivo = secao?.querySelector<HTMLElement>(
        'button[aria-pressed="true"]',
      );
      // Sem ativo nenhum não há cartões; se o filtro ativo (ex.: Cripto 0%) sumiu, cai em "Todos os ativos".
      const botaoSeguro =
        botaoAtivo ??
        secao?.querySelector<HTMLElement>('button[aria-pressed]') ??
        adicionarPrimeiroRef.current ??
        botaoMaisOpcoesRef.current;
      botaoSeguro?.focus();
    };
    focar();
    queueMicrotask(focar);
  }, []);

  // `posicoes` nas dependências: a lista sem o ativo só renderiza depois do onSuccess, e o alvo
  // (cartão ativo ou o estado vazio) pode ainda não existir quando o onSuccess pede o foco.
  useEffect(() => {
    if (!deveFocarFiltroAtivoRef.current) return;
    if (removendo === null && vendendo === null) {
      deveFocarFiltroAtivoRef.current = false;
      focarFiltroAtivo();
    }
  }, [removendo, vendendo, posicoes, focarFiltroAtivo]);

  useEffect(() => {
    const fechouConfirmacao = removendoAnteriorRef.current !== null && removendo === null;
    removendoAnteriorRef.current = removendo;
    if (fechouConfirmacao) {
      if (confirmouRemocaoRef.current) {
        confirmouRemocaoRef.current = false;
        gatilhoLinhaRef.current = null;
        return;
      }
      const gatilho = gatilhoLinhaRef.current;
      gatilhoLinhaRef.current = null;
      if (!gatilho) return;
      const focarAlvo = () => {
        if (gatilho.isConnected) {
          gatilho.focus();
        } else {
          focarFiltroAtivo();
        }
      };
      focarAlvo();
      queueMicrotask(focarAlvo);
      return;
    }
    if (editando === null && removendo === null) {
      gatilhoLinhaRef.current = null;
    }
  }, [editando, removendo, focarFiltroAtivo]);

  function mensagemFalhaRemover(ticker: string, erro: string | null | undefined): string {
    const traduzido = erro ? traduzirErroCarteira(erro) : null;
    if (traduzido) {
      return `Não foi possível remover ${ticker}. ${traduzido}`;
    }
    return `Não foi possível remover ${ticker}. Tente de novo.`;
  }

  function confirmarRemocao() {
    if (!removendo) return;
    confirmouRemocaoRef.current = true;
    const gatilho = gatilhoLinhaRef.current;
    gatilhoLinhaRef.current = null;
    const restaurarGatilho = () => {
      if (!gatilho) return;
      const focarAlvo = () => {
        if (gatilho.isConnected) {
          gatilho.focus();
        } else {
          focarFiltroAtivo();
        }
      };
      focarAlvo();
      queueMicrotask(focarAlvo);
    };
    const ticker = removendo.ticker;
    const idRemovido = removendo.id;
    const controladoB3 = removendo.controladoB3;
    removerAtivo.mutate(removendo.id, {
      onSuccess: (resultado) => {
        if (!resultado.ok) {
          avisarErro(mensagemFalhaRemover(ticker, resultado.erro));
          restaurarGatilho();
        } else {
          deveFocarFiltroAtivoRef.current = true;
          focarFiltroAtivo();
          if (controladoB3) {
            avisarGravado(`${ticker} removido.`);
            return;
          }
          oferecerDesfazer(`${ticker} removido.`, () => {
            if (desfazendoRemocaoRef.current) return;
            const posicoesAtuais = queryClient.getQueryData<PosicaoComCotacao[]>(CHAVE_POSICOES);
            // Outro lote do mesmo ticker lançado à mão não impede; o que a B3 trouxe impede (contaria em dobro).
            const existe = posicoesAtuais?.some((p) => p.id === idRemovido || (p.ticker === ticker && p.controladoB3));
            if (existe) {
              avisarErro("Esse ativo mudou depois da remoção.");
              return;
            }
            return executarDesfazer(
              desfazendoRemocaoRef,
              () => restaurarAtivo.mutateAsync(idRemovido),
              "Ativo restaurado.",
            );
          });
        }
      },
      onError: (erro) => {
        avisarErro(mensagemFalhaRemover(ticker, erro instanceof Error ? erro.message : erro ? String(erro) : undefined));
        restaurarGatilho();
      },
    });
    setRemovendo(null);
  }

  function handleAtualizarCotacoes() {
    // `isPending` só muda no render seguinte: a guarda síncrona segura dois acionamentos no mesmo instante.
    if (atualizandoCotacoesRef.current || atualizarCotacoes.isPending) return;
    atualizandoCotacoesRef.current = true;
    atualizarCotacoes.mutate(undefined, {
      onSettled: () => {
        atualizandoCotacoesRef.current = false;
      },
      onSuccess: ({ atualizados, falhas }) => {
        const mensagem = mensagemAtualizacao(atualizados, falhas);
        if (falhas.length === 0) avisarGravado(mensagem);
        else avisarErro(`${mensagem}. Tente de novo mais tarde.`);
      },
      onError: () => avisarErro("Não foi possível atualizar as cotações. Confira a internet e tente de novo."),
    });
  }

  return (
    <div className="pagina flex min-h-full flex-col">
      <div className="flex flex-col gap-1">
        <div className="flex items-center justify-between">
          <h1 className="text-lg font-semibold text-fg">Carteira</h1>
          <div className="flex items-center gap-3">
            <div className="flex items-center gap-1.5 text-xs">
              <InfoCotacoes
                cotacaoAntigaIso={cotacaoAntigaIso}
                atualizando={atualizarCotacoes.isPending}
              />
            </div>
            <BotaoAvisosCarteira
              ref={botaoAvisosRef}
              totalAvisos={avisos.length}
              aberto={avisosAberto}
              onToggle={() => setAvisosAberto((prev) => !prev)}
            />
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button ref={botaoMaisOpcoesRef} variant="outline" size="sm" aria-label="Mais opções">
                    ⋯
                  </Button>
                }
              />
              <DropdownMenuContent align="end">
                <DropdownMenuItem onClick={abrirNovoAtivoPeloCabecalho}>
                  Novo ativo
                </DropdownMenuItem>
                <DropdownMenuItem
                  disabled={atualizarCotacoes.isPending}
                  onClick={handleAtualizarCotacoes}
                >
                  Atualizar cotações
                </DropdownMenuItem>
                <DropdownMenuItem disabled={importandoB3} onClick={dispararImportarB3}>
                  <span>Importar da B3</span>
                  <span className="ml-auto text-xs text-fg-muted">Ctrl+I</span>
                </DropdownMenuItem>
                <DropdownMenuItem disabled={!podeEditarMetas} onClick={handleAbrirEditarMetasMenu}>
                  Editar metas
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
        {avisosAberto && (
          <PainelAvisosCarteira
            avisos={avisos}
            statusB3={statusB3.data}
            onAtualizarCotacoes={handleAtualizarCotacoes}
            atualizandoCotacoes={atualizarCotacoes.isPending}
            onImportarB3={dispararImportarB3}
            importandoB3={importandoB3}
            onClose={() => {
              setAvisosAberto(false);
              botaoAvisosRef.current?.focus();
            }}
          />
        )}
      </div>

      {posicoesQuery.isLoading && !tentandoAbrirCarteira ? (
        <>
          <FaixaResumo
            totalCentavos={0}
            liquidoCentavos={null}
            lucroCentavosBrl={0}
            retornoBp={null}
            carregandoPatrimonio={true}
            capacidadeAporteCentavos={capacidadeAporteCentavos}
            sugestao={undefined}
            carregandoAporte={true}
            onRegistrarAporte={abrirNovoAtivoPeloAporte}
          />
          <BarraAlocacao
            classes={undefined}
            carregandoAlocacao={true}
            classeSelecionada={null}
            onSelecionarClasse={() => {}}
            editandoMetas={false}
            onFecharEditarMetas={handleFecharEditarMetas}
            capacidadeAporteCentavos={capacidadeAporteCentavos}
          />
        </>
      ) : posicoesQuery.isError || tentandoAbrirCarteira ? (
        <div className="flex items-center gap-3 pt-3 text-sm text-negative">
          <p role="alert">Não foi possível abrir a carteira. Tente de novo.</p>
          <Button
            variant="ghost"
            size="sm"
            aria-disabled={tentandoAbrirCarteira || posicoesQuery.isFetching || undefined}
            aria-busy={tentandoAbrirCarteira || posicoesQuery.isFetching ? "true" : undefined}
            onClick={() => {
              if (tentandoAbrirCarteira || posicoesQuery.isFetching || recarregandoCarteiraRef.current) return;
              recarregandoCarteiraRef.current = true;
              setTentandoAbrirCarteira(true);
              void posicoesQuery.refetch().finally(() => {
                recarregandoCarteiraRef.current = false;
                setTentandoAbrirCarteira(false);
              });
            }}
          >
            {tentandoAbrirCarteira || posicoesQuery.isFetching ? "Tentando…" : "Tentar de novo"}
          </Button>
        </div>
      ) : posicoes.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-3 py-16 text-center">
          <p className="text-base text-fg">Carteira vazia.</p>
          <p className="text-sm text-fg-muted">Registre o que você já tem para ver patrimônio e alocação.</p>
          <Button
            ref={adicionarPrimeiroRef}
            variant="cta"
            className="mt-2"
            onClick={abrirNovoAtivoPeloCabecalho}
          >
            Adicionar primeiro ativo
          </Button>
        </div>
      ) : (
        <>
          <FaixaResumo
            totalCentavos={resumoPatrimonio.totalCentavos}
            liquidoCentavos={resumoPatrimonio.liquidoCentavos}
            lucroCentavosBrl={resumoPatrimonio.lucroCentavosBrl}
            retornoBp={resumoPatrimonio.retornoBp}
            carregandoPatrimonio={false}
            semCotacao={resumoPatrimonio.semCotacao}
            capacidadeAporteCentavos={capacidadeAporteCentavos}
            sugestao={sugestaoQuery.data}
            carregandoAporte={sugestaoQuery.isLoading || carregandoCapacidade || sugestaoQuery.isPlaceholderData}
            erroAporte={sugestaoQuery.isError}
            contaDaSobra={contaDaSobra}
            onRegistrarAporte={abrirNovoAtivoPeloAporte}
            onTentarDeNovoAporte={tentarDeNovoSugestao}
            tentandoDeNovoAporte={
              (erroAportado || sugestaoQuery.isError) &&
              (sugestaoQuery.isFetching || buscandoAportado || tentandoSugestao)
            }
          />
          <BarraAlocacao
            classes={sugestaoQuery.data?.classes}
            carregandoAlocacao={sugestaoQuery.isLoading || sugestaoQuery.isPlaceholderData}
            erroAlocacao={sugestaoQuery.isError}
            classeSelecionada={classeSelecionada}
            onSelecionarClasse={handleSelecionarClasse}
            posicoesPorClasse={porClasse}
            onAbrirEditarMetas={handleAbrirEditarMetasBarra}
            editandoMetas={editandoMetas && podeEditarMetas}
            onFecharEditarMetas={handleFecharEditarMetas}
            botaoEditarMetasRef={botaoEditarMetasBarraRef}
            capacidadeAporteCentavos={capacidadeAporteCentavos}
            onTentarDeNovo={tentarDeNovoSugestao}
            tentandoDeNovo={sugestaoQuery.isError && sugestaoQuery.isFetching}
          />

          <div className="flex flex-1 flex-col gap-2 pt-2">
            <div className="flex items-center justify-between gap-3 mb-1">
              <span role="status" aria-live="polite" className="sr-only">
                {classeSelecionada ?? "Todos os ativos"} ({posicoesFiltradas.length})
              </span>
              <div className="w-64 max-w-xs">
                <Input
                  ref={buscaInputRef}
                  type="text"
                  value={busca}
                  onChange={(e) => setBusca(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing || e.keyCode === 229 || e.repeat) return;
                    if (e.key === "Escape") {
                      e.preventDefault();
                      setBusca("");
                    } else if (e.key === "Enter") {
                      e.preventDefault();
                    }
                  }}
                  aria-label="Buscar ativo (ticker ou nome)"
                  placeholder="Buscar ativo (ticker ou nome)"
                  className="h-8 text-xs"
                />
              </div>
            </div>
            <TabelaPosicoes
              posicoes={posicoesFiltradas}
              mostrarTotal={classeSelecionada !== null}
              nomeAba={classeSelecionada ?? "Todos os ativos"}
              busca={buscaDiferida}
              onLimparBusca={handleLimparBusca}
              onAdicionar={handleAdicionarNaLista}
              onEditar={handleEditarPosicao}
              onVender={setVendendo}
              onRemover={handleRemoverPosicao}
            />
          </div>
        </>
      )}

      {novoAtivo && (
        <NovoAtivoDialog
          open
          onOpenChange={(open) => !open && setNovoAtivo(null)}
          tipoInicial={novoAtivo.tipoInicial}
          valorSugeridoCentavos={
            novoAtivo.origem === "aporte" ? sugestaoQuery.data?.valorSugeridoCentavos : undefined
          }
        />
      )}

      {editando && (
        <EditarAtivoDialog
          posicao={editando}
          open
          onOpenChange={(open) => !open && setEditando(null)}
          onRemover={() => {
            const p = editando;
            setEditando(null);
            setRemovendo(p);
          }}
        />
      )}

      {vendendo && (
        <VenderAtivoDialog
          posicao={vendendo}
          open
          onOpenChange={(open) => !open && setVendendo(null)}
          onVendaZerou={() => {
            deveFocarFiltroAtivoRef.current = true;
          }}
        />
      )}

      <ConfirmDialog
        open={removendo !== null}
        onOpenChange={(open) => !open && setRemovendo(null)}
        title={removendo ? `Remover ${removendo.ticker}?` : "Remover ativo?"}
        description={
          removendo
            ? "Apaga o ativo da carteira. Use só para lançamento errado. Se você vendeu, use Vender: guarda o preço e o resultado."
            : ""
        }
        confirmLabel="Remover"
        onConfirm={confirmarRemocao}
      />
    </div>
  );
}
