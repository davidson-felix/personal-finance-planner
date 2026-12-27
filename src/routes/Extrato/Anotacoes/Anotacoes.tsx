import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { CurrencyCell } from "@/components/currency-cell/CurrencyCell";
import { SeletorPeriodoCapsula } from "@/components/periodo/SeletorPeriodoCapsula";
import { converterMesParaNumero, numeroParaSigla } from "@/components/periodo/gradeMeses";
import {
  useAnotacoesAbrir,
  useAnotacoesDefinirLivre,
  useAnotacoesDefinirParcela,
  useAnotacoesDefinirStatus,
  useAnotacoesEditarItem,
  useAnotacoesEscolher,
  useAnotacoesLer,
  useAnotacoesMeses,
  useAnotacoesRemoverItem,
  useAnotacoesRestaurarTexto,
  useAnotacoesVersoes,
} from "@/hooks/useAnotacoes";
import { useTravaDeEnvio } from "@/hooks/useAcaoInline";
import { useHoje } from "@/hooks/useHoje";
import { atalhoPorId, casaAtalho } from "@/lib/atalhos";
import { esquecerSePendente, limparDesfazerPendente, oferecerDesfazer, registrarDesfazer } from "@/lib/desfazerProtecao";
import { mensagemDeErro } from "@/lib/erros";
import { avisarErro, avisarGravado } from "@/lib/feedback";
import { MESES_LABEL, ORDEM_MESES } from "@/lib/format";
import { mensagemErroExtrato } from "@/lib/mensagemErroExtrato";
import { cn } from "@/lib/utils";
import type { AnotacoesLeitura, ItemAnotacao, ParcelaAnotacao, StatusAnotacao } from "@/types/domain";
import { ColunasAnotacoes } from "./ColunasAnotacoes";
import { totalAnotado } from "./colunasDasAnotacoes";
import { FormNovaConta, ID_CAMPO_NOVA_CONTA } from "./FormNovaConta";

const ATRASO_SALVAR_LIVRE_MS = 600;
const PRAZO_DESFAZER_MS = 5000;

function rotuloMesCompetencia(mes: string): string {
  if (MESES_LABEL[mes]) return MESES_LABEL[mes];
  const num = parseInt(mes, 10);
  if (!Number.isNaN(num) && num >= 1 && num <= 12) {
    const chave = ORDEM_MESES[num - 1];
    return MESES_LABEL[chave] ?? mes;
  }
  return mes;
}

/** Frases do aviso (com Desfazer) e do leitor de tela depois de mover a conta de `de` para `para`. */
function frasesDoMovimento(nome: string, de: StatusAnotacao | null, para: StatusAnotacao | null): { aviso: string; anuncio: string } {
  if (para === "ok") return { aviso: `"${nome}" foi para Pago.`, anuncio: `${nome}: agora em Pago.` };
  if (para === "parcial") return { aviso: `"${nome}" marcada como parcial.`, anuncio: `${nome}: parcial, continua em Pagar.` };
  if (para === null) return { aviso: `"${nome}" voltou para Buscar.`, anuncio: `${nome}: agora em Buscar.` };
  if (de === "parcial") return { aviso: `"${nome}" não está mais parcial.`, anuncio: `${nome}: continua em Pagar, sem parcial.` };
  return {
    aviso: de === "ok" ? `"${nome}" voltou para Pagar.` : `"${nome}" foi para Pagar.`,
    anuncio: `${nome}: agora em Pagar.`,
  };
}

/** O total do herói em mono grande: só renderiza de novo quando o valor muda. */
const TotalAnotado = memo(function TotalAnotado({ centavos }: { centavos: number | null }) {
  const idRotulo = useId();
  return (
    <div role="group" aria-labelledby={idRotulo} className="font-mono text-2xl font-semibold tracking-tight text-fg">
      <span id={idRotulo} className="sr-only">Anotado no mês</span>
      <CurrencyCell centavos={centavos} />
    </div>
  );
});

/** Cartões de todas as colunas, na ordem da tela. */
function linhasDe(lista: HTMLElement | null): HTMLElement[] {
  return lista ? Array.from(lista.querySelectorAll<HTMLElement>("[data-linha-anotacao]")) : [];
}

const ID_CAMPO_LIVRE = "anotacoes-livre";

function CampoLivre({
  valorInicial,
  onSalvar,
  salvando,
  erro,
  onLimparErro,
  flushRef,
}: {
  valorInicial: string;
  onSalvar: (t: string) => Promise<boolean>;
  salvando: boolean;
  erro: string | null;
  onLimparErro?: () => void;
  flushRef?: RefObject<(() => void) | null>;
}) {
  const [texto, setTexto] = useState(valorInicial);
  const [focado, setFocado] = useState(false);
  const [salvo, setSalvo] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const montado = useRef(true);
  const seqRef = useRef(0);
  const textoRef = useRef(valorInicial);
  const valorInicialRef = useRef(valorInicial);
  const onSalvarRef = useRef(onSalvar);

  useEffect(() => {
    valorInicialRef.current = valorInicial;
    onSalvarRef.current = onSalvar;
  }, [valorInicial, onSalvar]);

  useEffect(() => {
    montado.current = true;
    if (flushRef) {
      flushRef.current = () => {
        if (timer.current) {
          clearTimeout(timer.current);
          timer.current = null;
          if (textoRef.current !== valorInicialRef.current) {
            void onSalvarRef.current(textoRef.current);
          }
        }
      };
    }
    return () => {
      montado.current = false;
      if (flushRef) flushRef.current = null;
      if (timer.current) {
        clearTimeout(timer.current);
        timer.current = null;
      }
    };
  }, [flushRef]);

  useEffect(() => {
    if (!focado) {
      setTexto(valorInicial);
      textoRef.current = valorInicial;
    }
  }, [valorInicial, focado]);

  async function executarSalvar(t: string) {
    const seq = ++seqRef.current;
    const ok = await onSalvar(t);
    if (montado.current && seq === seqRef.current) {
      setSalvo(ok);
    }
  }

  function dispararSalvar(t: string) {
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = null;
    }
    if (t !== valorInicial) {
      void executarSalvar(t);
    }
  }

  function agendar(t: string) {
    seqRef.current += 1;
    textoRef.current = t;
    setTexto(t);
    setSalvo(false);
    if (erro) onLimparErro?.();
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      timer.current = null;
      void executarSalvar(t);
    }, ATRASO_SALVAR_LIVRE_MS);
  }

  function onBlur() {
    setFocado(false);
    if (timer.current) {
      dispararSalvar(texto);
    }
  }

  const statusTexto = salvando ? "Salvando…" : salvo ? "Salvo ✓" : null;

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <Label htmlFor={ID_CAMPO_LIVRE} className="sr-only">
          Não esquecer
        </Label>
        <span aria-live="polite" className="text-xs text-fg-muted">
          {statusTexto}
        </span>
      </div>
      <Textarea
        id={ID_CAMPO_LIVRE}
        value={texto}
        autoFocus
        onFocus={() => setFocado(true)}
        onBlur={onBlur}
        onChange={(e) => agendar(e.target.value)}
        aria-invalid={Boolean(erro) || undefined}
        aria-describedby={erro ? "anotacoes-livre-dica anotacoes-livre-erro" : "anotacoes-livre-dica"}
        rows={6}
      />
      <p id="anotacoes-livre-dica" className="text-xs text-fg-subtle">
        Salva sozinho ao parar de digitar
      </p>
      {erro && (
        <p id="anotacoes-livre-erro" role="alert" className="text-xs text-negative">
          {erro}
        </p>
      )}
    </div>
  );
}

/**
 * Pedido do menu Adicionar ou do ⋯: abre a seção correspondente e foca o campo dela.
 */
export interface PedidoDeFoco {
  alvo: "nova-anotacao" | "texto-livre" | "versoes";
  seq: number;
}

const ID_DO_ALVO: Record<"nova-anotacao", string> = {
  "nova-anotacao": ID_CAMPO_NOVA_CONTA,
};

const ID_ESCOLHER_ARQUIVO = "anotacoes-escolher-arquivo";

function vizinhoDoMes(ano: number, mesNum: number, passo: -1 | 1): { ano: string; mes: string } {
  let novoMes = mesNum + passo;
  let novoAno = ano;
  if (novoMes < 1) {
    novoMes = 12;
    novoAno -= 1;
  } else if (novoMes > 12) {
    novoMes = 1;
    novoAno += 1;
  }
  return { ano: String(novoAno), mes: numeroParaSigla(novoMes) };
}

/** Anotações estilo 1 (Quadro limpo) fiel à maquete. */
export const Anotacoes = memo(function Anotacoes({
  pedidoDeFoco,
  ativa = true,
}: {
  pedidoDeFoco?: PedidoDeFoco | null;
  /** Sub-aba visível: só ela ouve Alt+←/→. */
  ativa?: boolean;
}) {
  const hoje = useHoje();
  const mesesQuery = useAnotacoesMeses();
  const mesesDados = mesesQuery.data;
  const [escolhido, setEscolhido] = useState<{ ano: number; mes: string; chave: string } | null>(null);
  const chaveEscolhida = useMemo(() => {
    if (!escolhido) return null;
    if (
      mesesDados?.vivo &&
      mesesDados.vivo.ano === escolhido.ano &&
      converterMesParaNumero(mesesDados.vivo.mes) === converterMesParaNumero(escolhido.mes)
    ) {
      return null;
    }
    return escolhido.chave;
  }, [escolhido, mesesDados]);

  const anotacoesQuery = useAnotacoesLer(chaveEscolhida);
  const queryClient = useQueryClient();
  const dia = hoje.toDateString();
  const diaVisto = useRef(dia);
  useEffect(() => {
    if (diaVisto.current === dia) return;
    diaVisto.current = dia;
    void queryClient.invalidateQueries({ queryKey: ["anotacoes"] });
  }, [dia, queryClient]);

  const definirStatus = useAnotacoesDefinirStatus(chaveEscolhida);
  const definirParcela = useAnotacoesDefinirParcela(chaveEscolhida);
  const editarItem = useAnotacoesEditarItem(chaveEscolhida);
  const definirLivre = useAnotacoesDefinirLivre(chaveEscolhida);
  const removerItem = useAnotacoesRemoverItem(chaveEscolhida);
  const restaurarTexto = useAnotacoesRestaurarTexto(chaveEscolhida);
  const { reset: resetDefinirStatus } = definirStatus;
  const { reset: resetDefinirParcela } = definirParcela;
  const { reset: resetEditarItem } = editarItem;
  const { reset: resetDefinirLivre } = definirLivre;
  const { reset: resetRemoverItem } = removerItem;
  const { reset: resetRestaurarTexto } = restaurarTexto;
  const pendentesRef = useRef({
    status: false,
    parcela: false,
    editar: false,
    livre: false,
    remover: false,
    restaurar: false,
  });
  useLayoutEffect(() => {
    pendentesRef.current = {
      status: definirStatus.isPending,
      parcela: definirParcela.isPending,
      editar: editarItem.isPending,
      livre: definirLivre.isPending,
      remover: removerItem.isPending,
      restaurar: restaurarTexto.isPending,
    };
  });
  const limparErrosIrmas = useCallback(
    (exceto?: keyof typeof pendentesRef.current) => {
      const p = pendentesRef.current;
      if (exceto !== "status" && !p.status) resetDefinirStatus();
      if (exceto !== "parcela" && !p.parcela) resetDefinirParcela();
      if (exceto !== "editar" && !p.editar) resetEditarItem();
      if (exceto !== "livre" && !p.livre) resetDefinirLivre();
      if (exceto !== "remover" && !p.remover) resetRemoverItem();
      if (exceto !== "restaurar" && !p.restaurar) resetRestaurarTexto();
    },
    [resetDefinirStatus, resetDefinirParcela, resetEditarItem, resetDefinirLivre, resetRemoverItem, resetRestaurarTexto],
  );
  const limparErros = useCallback(() => {
    resetDefinirStatus();
    resetDefinirParcela();
    resetEditarItem();
    resetDefinirLivre();
    resetRemoverItem();
    resetRestaurarTexto();
  }, [resetDefinirStatus, resetDefinirParcela, resetEditarItem, resetDefinirLivre, resetRemoverItem, resetRestaurarTexto]);
  const escolher = useAnotacoesEscolher();
  const abrir = useAnotacoesAbrir();

  const [desfazer, setDesfazer] = useState<{ nome: string; texto: string; esperado: string } | null>(null);
  const faixaRef = useRef<HTMLDivElement>(null);
  const restaurarRef = useRef<(() => void) | null>(null);
  const flushLivreRef = useRef<(() => void) | null>(null);

  useEffect(() => () => esquecerSePendente(restaurarRef.current), []);

  const focoNaLinha = useRef<number | null>(null);
  const focoNaContaMovida = useRef<number | null>(null);
  const focoNoCartaoRestaurado = useRef<string | null>(null);

  const chaveAnteriorRef = useRef(chaveEscolhida);
  useEffect(() => {
    if (chaveAnteriorRef.current === chaveEscolhida) return;
    chaveAnteriorRef.current = chaveEscolhida;
    focoNaLinha.current = null;
    focoNaContaMovida.current = null;
    focoNoCartaoRestaurado.current = null;
    if (restaurarRef.current) {
      esquecerSePendente(restaurarRef.current);
    }
    limparDesfazerPendente();
    setDesfazer(null);
    limparErros();
  }, [chaveEscolhida, limparErros]);

  useEffect(() => {
    if (!desfazer) return;
    const timer = setTimeout(() => {
      if (faixaRef.current?.contains(document.activeElement)) {
        document.getElementById(ID_CAMPO_NOVA_CONTA)?.focus();
      }
      setDesfazer(null);
    }, PRAZO_DESFAZER_MS);
    return () => clearTimeout(timer);
  }, [desfazer]);

  const [dialogoLivreAberto, setDialogoLivreAberto] = useState(false);
  const [dialogoVersoesAberto, setDialogoVersoesAberto] = useState(false);
  const versoesQuery = useAnotacoesVersoes(dialogoVersoesAberto);

  const doc = anotacoesQuery.data?.doc ?? null;
  const anotado = useMemo(() => (doc ? totalAnotado(doc) : null), [doc]);

  const comp = doc?.competencia;
  const anoAtual = comp?.ano
    ? typeof comp.ano === "number"
      ? comp.ano
      : parseInt(String(comp.ano), 10) || hoje.getFullYear()
    : escolhido?.ano ?? hoje.getFullYear();
  const mesAtualStr = comp?.mes ?? (escolhido ? escolhido.mes : numeroParaSigla(hoje.getMonth() + 1));
  const mesSiglaAtual = numeroParaSigla(converterMesParaNumero(mesAtualStr));
  const mesNumAtual = converterMesParaNumero(mesSiglaAtual);

  const vizinhoAnterior = useMemo(() => vizinhoDoMes(anoAtual, mesNumAtual, -1), [anoAtual, mesNumAtual]);
  const vizinhoSeguinte = useMemo(() => vizinhoDoMes(anoAtual, mesNumAtual, 1), [anoAtual, mesNumAtual]);

  const anosDisponiveis = useMemo(() => {
    const anos = new Set<string>();
    anos.add(String(hoje.getFullYear()));
    if (anoAtual) anos.add(String(anoAtual));
    if (mesesDados?.vivo) anos.add(String(mesesDados.vivo.ano));
    if (mesesDados?.fechados) {
      for (const f of mesesDados.fechados) anos.add(String(f.ano));
    }
    return Array.from(anos).sort();
  }, [mesesDados, anoAtual, hoje]);

  const mesesDisponiveis = useMemo(() => {
    if (!mesesDados) return undefined;
    const lista: string[] = [];
    if (mesesDados.vivo) {
      lista.push(`${mesesDados.vivo.ano}-${numeroParaSigla(converterMesParaNumero(mesesDados.vivo.mes))}`);
    }
    for (const f of mesesDados.fechados) {
      lista.push(`${f.ano}-${numeroParaSigla(converterMesParaNumero(f.mes))}`);
    }
    return lista.length > 0 ? lista : undefined;
  }, [mesesDados]);

  const aoEscolherPeriodo = useCallback((alvo: { ano: string; mes?: string }) => {
    const anoNum = parseInt(alvo.ano, 10);
    const num = alvo.mes ? converterMesParaNumero(alvo.mes) : 1;
    const ehVivo =
      mesesDados?.vivo &&
      mesesDados.vivo.ano === anoNum &&
      converterMesParaNumero(mesesDados.vivo.mes) === num;
    if (ehVivo) {
      setEscolhido(null);
    } else {
      const chave = `${anoNum}-${String(num).padStart(2, "0")}`;
      setEscolhido({ ano: anoNum, mes: numeroParaSigla(num), chave });
    }
  }, [mesesDados]);

  const irParaMes = useCallback(
    (passo: -1 | 1) => {
      const vizinho = passo === -1 ? vizinhoAnterior : vizinhoSeguinte;
      aoEscolherPeriodo(vizinho);
    },
    [vizinhoAnterior, vizinhoSeguinte, aoEscolherPeriodo],
  );

  // Alt+← / Alt+→
  useEffect(() => {
    if (!ativa) return;
    function aoTeclar(evento: globalThis.KeyboardEvent) {
      const anterior = casaAtalho(evento, atalhoPorId("anotacoes-mes-anterior").teclas);
      if (!anterior && !casaAtalho(evento, atalhoPorId("anotacoes-mes-seguinte").teclas)) return;
      evento.preventDefault();
      if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
      irParaMes(anterior ? -1 : 1);
    }
    window.addEventListener("keydown", aoTeclar);
    return () => window.removeEventListener("keydown", aoTeclar);
  }, [ativa, irParaMes]);

  const pedidoAtendido = useRef<number | null>(null);
  const carregado = !anotacoesQuery.isLoading;
  useEffect(() => {
    if (!pedidoDeFoco || !carregado || pedidoAtendido.current === pedidoDeFoco.seq) return;
    if (pedidoDeFoco.alvo === "texto-livre") {
      pedidoAtendido.current = pedidoDeFoco.seq;
      setDialogoLivreAberto(true);
      return;
    }
    if (pedidoDeFoco.alvo === "versoes") {
      pedidoAtendido.current = pedidoDeFoco.seq;
      setDialogoVersoesAberto(true);
      return;
    }
    const alvo = document.getElementById(ID_DO_ALVO[pedidoDeFoco.alvo]) ?? document.getElementById(ID_ESCOLHER_ARQUIVO);
    if (!alvo) return;
    pedidoAtendido.current = pedidoDeFoco.seq;
    alvo.focus();
  }, [pedidoDeFoco, carregado]);

  const listaRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const restaurada = focoNoCartaoRestaurado.current;
    if (restaurada != null) {
      focoNoCartaoRestaurado.current = null;
      const item = doc?.itens.find((i) => i.nome === restaurada);
      if (item) {
        const cartao = listaRef.current?.querySelector<HTMLElement>(`[data-linha-anotacao="${item.linha}"]`);
        const alvo = cartao?.querySelector<HTMLElement>("[data-foco-cartao]") ?? cartao?.querySelector<HTMLElement>("button");
        alvo?.focus();
        return;
      }
    }
    const movida = focoNaContaMovida.current;
    const posicao = focoNaLinha.current;
    if (movida == null && posicao == null) return;
    focoNaContaMovida.current = null;
    focoNaLinha.current = null;
    const ativo = document.activeElement;
    if (ativo && ativo !== document.body) return;
    if (movida != null) {
      const cartao = listaRef.current?.querySelector<HTMLElement>(`[data-linha-anotacao="${movida}"]`);
      cartao?.querySelector<HTMLElement>("[data-foco-cartao]")?.focus();
      return;
    }
    const cartoes = linhasDe(listaRef.current);
    const vizinho = cartoes[Math.min(posicao!, cartoes.length - 1)];
    const alvo = vizinho?.querySelector<HTMLElement>("[data-foco-cartao]") ?? vizinho?.querySelector<HTMLElement>("button");
    (alvo ?? document.getElementById(ID_CAMPO_NOVA_CONTA))?.focus();
  }, [doc?.itens]);

  const definirLivreMutateAsync = definirLivre.mutateAsync;

  const salvarLivre = useCallback(
    async (texto: string): Promise<boolean> => {
      try {
        const resultado = await definirLivreMutateAsync(texto);
        if (resultado.ok) {
          limparErrosIrmas("livre");
        }
        return resultado.ok;
      } catch {
        return false;
      }
    },
    [definirLivreMutateAsync, limparErrosIrmas],
  );

  const linhasEmVoo = useRef(new Set<number>());
  const [linhasEmVooEstado, setLinhasEmVooEstado] = useState<ReadonlySet<number>>(() => new Set());
  const marcarEmVoo = useCallback((linha: number) => {
    linhasEmVoo.current.add(linha);
    setLinhasEmVooEstado(new Set(linhasEmVoo.current));
  }, []);
  const desmarcarEmVoo = useCallback((linha: number) => {
    linhasEmVoo.current.delete(linha);
    setLinhasEmVooEstado(new Set(linhasEmVoo.current));
  }, []);
  const [anuncio, setAnuncio] = useState("");
  const definirStatusMutateAsync = definirStatus.mutateAsync;
  const definirParcelaMutateAsync = definirParcela.mutateAsync;
  const editarItemMutateAsync = editarItem.mutateAsync;
  const restaurarTextoMutateAsync = restaurarTexto.mutateAsync;

  const oferecerRestaurarTexto = useCallback(
    (aviso: string, textoAnterior?: string | null, textoPosterior?: string | null, mesOperacao?: string | null) => {
      if (!textoAnterior || !textoPosterior) return;
      const mesAlvo = mesOperacao !== undefined ? mesOperacao : chaveEscolhida;
      if ((mesAlvo ?? null) !== (chaveAnteriorRef.current ?? null)) return;
      oferecerDesfazer(aviso, async () => {
        try {
          const desfeito = await restaurarTextoMutateAsync({
            texto: textoAnterior,
            esperado: textoPosterior,
            mes: mesAlvo,
          });
          if (desfeito.ok) {
            limparErrosIrmas("restaurar");
          } else {
            avisarErro(desfeito.erro ?? "Não foi possível desfazer: o arquivo mudou.");
          }
        } catch (erro) {
          avisarErro(`Não foi possível desfazer: ${mensagemDeErro(erro)}`);
        }
      });
    },
    [restaurarTextoMutateAsync, chaveEscolhida, limparErrosIrmas],
  );

  const alterarParcela = useCallback(
    async (item: ItemAnotacao, parcela: ParcelaAnotacao | null) => {
      if (linhasEmVoo.current.has(item.linha)) return;
      const mesOperacao = chaveEscolhida;
      marcarEmVoo(item.linha);
      try {
        const resultado = await definirParcelaMutateAsync({
          linha: item.linha,
          atual: parcela?.atual ?? null,
          total: parcela?.total ?? null,
          mes: mesOperacao,
        });
        if (!resultado.ok) return;
        if (chaveAnteriorRef.current !== mesOperacao) return;
        limparErrosIrmas("parcela");
        const rotulo = parcela ? `${parcela.atual}/${parcela.total}` : "sem parcela";
        setAnuncio(`${item.nome}: parcela ${rotulo}.`);
        oferecerRestaurarTexto(
          parcela ? `Parcela de "${item.nome}" atualizada para ${rotulo}.` : `Parcela removida de "${item.nome}".`,
          resultado.textoAnterior,
          resultado.textoPosterior,
          mesOperacao,
        );
      } catch (erro) {
        avisarErro(`Não foi possível atualizar parcela de "${item.nome}": ${mensagemDeErro(erro)}`);
      } finally {
        desmarcarEmVoo(item.linha);
      }
    },
    [definirParcelaMutateAsync, chaveEscolhida, marcarEmVoo, desmarcarEmVoo, limparErrosIrmas, oferecerRestaurarTexto],
  );

  const salvarEdicaoItem = useCallback(
    async (item: ItemAnotacao, texto: string): Promise<boolean> => {
      if (linhasEmVoo.current.has(item.linha)) return false;
      const mesOperacao = chaveEscolhida;
      marcarEmVoo(item.linha);
      try {
        const resultado = await editarItemMutateAsync({ linha: item.linha, texto, mes: mesOperacao });
        if (!resultado.ok) return false;
        if (chaveAnteriorRef.current !== mesOperacao) return true;
        limparErrosIrmas("editar");
        setAnuncio(`${item.nome}: conta atualizada.`);
        oferecerRestaurarTexto(
          `"${item.nome}" atualizada.`,
          resultado.textoAnterior,
          resultado.textoPosterior,
          mesOperacao,
        );
        return true;
      } catch (erro) {
        avisarErro(`Não foi possível editar "${item.nome}": ${mensagemDeErro(erro)}`);
        return false;
      } finally {
        desmarcarEmVoo(item.linha);
      }
    },
    [editarItemMutateAsync, chaveEscolhida, marcarEmVoo, desmarcarEmVoo, limparErrosIrmas, oferecerRestaurarTexto],
  );

  const moverConta = useCallback(
    async (item: ItemAnotacao, status: StatusAnotacao | null) => {
      if (linhasEmVoo.current.has(item.linha)) return;
      const mesOperacao = chaveEscolhida;
      marcarEmVoo(item.linha);
      const anterior = item.status;
      const cartao = document.activeElement?.closest("[data-linha-anotacao]");
      if (cartao && cartao.getAttribute("data-linha-anotacao") === String(item.linha)) focoNaContaMovida.current = item.linha;
      try {
        const resultado = await definirStatusMutateAsync({ linha: item.linha, status, mes: mesOperacao });
        if (!resultado.ok) {
          focoNaContaMovida.current = null;
          return;
        }
        if (chaveAnteriorRef.current !== mesOperacao) {
          focoNaContaMovida.current = null;
          return;
        }
        limparErrosIrmas("status");
        const { aviso, anuncio: frase } = frasesDoMovimento(item.nome, anterior, status);
        setAnuncio(frase);
        oferecerDesfazer(aviso, async () => {
          const cache = queryClient.getQueryData<AnotacoesLeitura>(
            mesOperacao ? ["anotacoes", mesOperacao] : ["anotacoes"],
          );
          const atual = cache?.doc?.itens.find((i) => i.linha === item.linha);
          if (!atual || atual.nome !== item.nome || atual.status !== status) {
            avisarErro(`"${item.nome}" mudou depois do aviso: não desfiz.`);
            return;
          }
          try {
            const desfeito = await definirStatusMutateAsync({ linha: item.linha, status: anterior, mes: mesOperacao });
            if (desfeito.ok) {
              limparErrosIrmas("status");
            } else {
              avisarErro(desfeito.erro ?? "Não foi possível desfazer.");
            }
          } catch (erro) {
            avisarErro(`Não foi possível desfazer: ${mensagemDeErro(erro)}`);
          }
        });
      } catch (erro) {
        focoNaContaMovida.current = null;
        avisarErro(`Não foi possível mudar "${item.nome}": ${mensagemDeErro(erro)}`);
      } finally {
        desmarcarEmVoo(item.linha);
      }
    },
    [definirStatusMutateAsync, queryClient, chaveEscolhida, marcarEmVoo, desmarcarEmVoo, limparErrosIrmas],
  );

  const travarDesfazer = useTravaDeEnvio();
  const removerItemMutate = removerItem.mutate;
  const restaurarTextoMutate = restaurarTexto.mutate;
  const removendo = useRef(false);
  const executarRemocao = useCallback(
    (item: ItemAnotacao) => {
      if (removendo.current || linhasEmVoo.current.has(item.linha)) return;
      const mesOperacao = chaveEscolhida;
      removendo.current = true;
      marcarEmVoo(item.linha);
      const indice = linhasDe(listaRef.current).findIndex((l) => l.contains(document.activeElement));
      focoNaLinha.current = indice >= 0 ? indice : null;
      removerItemMutate(
        { linha: item.linha, mes: mesOperacao },
        {
          onSettled: () => {
            removendo.current = false;
            desmarcarEmVoo(item.linha);
          },
          onSuccess: (resultado) => {
            if (chaveAnteriorRef.current !== mesOperacao) {
              focoNaLinha.current = null;
              return;
            }
            if (resultado.ok) {
              limparErrosIrmas("remover");
            }
            if (resultado.ok && resultado.textoAnterior && resultado.textoPosterior) {
              const nome = item.nome;
              const textoAnterior = resultado.textoAnterior;
              const textoEsperado = resultado.textoPosterior;
              setDesfazer({ nome, texto: textoAnterior, esperado: textoEsperado });
              const restaurar = () => {
                travarDesfazer((liberar) => {
                  restaurarTextoMutate(
                    { texto: textoAnterior, esperado: textoEsperado, mes: mesOperacao },
                    {
                      onSettled: liberar,
                      onSuccess: (res) => {
                        if (chaveAnteriorRef.current !== mesOperacao) return;
                        const focoNaFaixa = faixaRef.current?.contains(document.activeElement);
                        setDesfazer(null);
                        if (!res.ok) {
                          if (focoNaFaixa) document.getElementById(ID_CAMPO_NOVA_CONTA)?.focus();
                          avisarErro("Não deu para desfazer: as anotações mudaram depois da remoção.");
                          return;
                        }
                        limparErrosIrmas("restaurar");
                        focoNoCartaoRestaurado.current = nome;
                        avisarGravado(`"${nome}" voltou para as anotações.`);
                      },
                      onError: (erro) => {
                        if (chaveAnteriorRef.current !== mesOperacao) return;
                        const focoNaFaixa = faixaRef.current?.contains(document.activeElement);
                        setDesfazer(null);
                        if (focoNaFaixa) document.getElementById(ID_CAMPO_NOVA_CONTA)?.focus();
                        avisarErro(`Não foi possível desfazer: ${mensagemDeErro(erro)}`);
                      },
                    },
                  );
                });
              };
              restaurarRef.current = restaurar;
              registrarDesfazer(restaurar);
            }
          },
          onError: (erro) => {
            focoNaLinha.current = null;
            avisarErro(`Não foi possível remover "${item.nome}": ${mensagemDeErro(erro)}`);
          },
        },
      );
    },
    [
      chaveEscolhida,
      removerItemMutate,
      restaurarTextoMutate,
      travarDesfazer,
      marcarEmVoo,
      desmarcarEmVoo,
      limparErrosIrmas,
    ],
  );

  const desfazerRemocao = useCallback(() => {
    const acao = restaurarRef.current;
    if (acao) {
      esquecerSePendente(acao);
      acao();
    }
  }, []);

  const travarAbrir = useTravaDeEnvio();
  const abrirMutate = abrir.mutate;
  const abrirArquivo = useCallback(
    (caminho?: string) => {
      travarAbrir((liberar) => {
        abrirMutate(caminho, {
          onSettled: liberar,
          onSuccess: (resultado) => {
            if (!resultado.ok) avisarErro(resultado.erro ?? "Não foi possível abrir o arquivo.");
          },
          onError: (erro) => avisarErro(`Não foi possível abrir o arquivo: ${mensagemDeErro(erro)}`),
        });
      });
    },
    [abrirMutate, travarAbrir],
  );

  const travarEscolher = useTravaDeEnvio();
  function escolherArquivo() {
    travarEscolher((liberar) => {
      escolher.mutate(undefined, {
        onSettled: liberar,
        onSuccess: (resultado) => {
          if (resultado.ok) avisarGravado("Arquivo de anotações definido.");
          else if (!resultado.cancelado) avisarErro(resultado.erro ?? "Não foi possível usar esse arquivo.");
        },
        onError: (erro) => avisarErro(`Não foi possível abrir o seletor: ${mensagemDeErro(erro)}`),
      });
    });
  }

  const operacaoComErro = [
    definirStatus.data,
    definirParcela.data,
    editarItem.data,
    definirLivre.data,
    removerItem.data,
  ].find((op) => op && (!op.ok || Boolean(op.erro)));

  const falhaDefinirLivre =
    definirLivre.isError || Boolean(definirLivre.data && !definirLivre.data.ok);

  const mensagemErroLivre =
    definirLivre.data && !definirLivre.data.ok
      ? definirLivre.data.conflito
        ? (definirLivre.data.erro ?? "Arquivo alterado por outro aplicativo.")
        : `Não salvou — ${definirLivre.data.erro ?? "Tente de novo."}`
      : definirLivre.isError
        ? `Não salvou — ${mensagemDeErro(definirLivre.error)}`
        : null;

  const erroBanner = operacaoComErro
    ? {
        mensagem: operacaoComErro.conflito
          ? (operacaoComErro.erro ?? "Arquivo alterado por outro aplicativo.")
          : `Não salvou — ${operacaoComErro.erro ?? "Tente de novo."}`,
        conflito: Boolean(operacaoComErro.conflito),
      }
    : falhaDefinirLivre && mensagemErroLivre
      ? {
          mensagem: mensagemErroLivre,
          conflito: false,
        }
      : null;

  const formNovaConta = useMemo(
    () => <FormNovaConta key={chaveEscolhida ?? "vivo"} mes={chaveEscolhida} />,
    [chaveEscolhida],
  );

  const resultado = anotacoesQuery.data;

  if (anotacoesQuery.isLoading) {
    return <p role="status" className="text-sm text-fg-muted">Carregando…</p>;
  }

  if (!resultado || (!resultado.ok && !resultado.semArquivo)) {
    return (
      <p role="alert" className="text-sm text-negative">
        Erro ao carregar anotações: {resultado?.erro ? resultado.erro : mensagemErroExtrato(anotacoesQuery.error)}
      </p>
    );
  }

  if (resultado.semArquivo || !doc) {
    return (
      <div className="flex flex-col items-center gap-3 py-10 text-center">
        <p className="text-sm text-fg-muted">Nenhum arquivo de anotações encontrado na pasta de documentos.</p>
        <Button id={ID_ESCOLHER_ARQUIVO} size="sm" onClick={escolherArquivo} aria-disabled={escolher.isPending}>
          Escolher o arquivo
        </Button>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col">
      <h2 id="anotacoes-titulo" className="sr-only">
        {`Anotações de ${rotuloMesCompetencia(mesAtualStr)}/${anoAtual}`}
      </h2>

      {/* Cabeçalho numa linha: cápsula, total e pendentes */}
      <div
        data-cabecalho-anotacoes=""
        data-testid="cabecalho-anotacoes"
        className="mb-4 flex flex-wrap items-center gap-4 border-b border-border pb-4"
      >
        <SeletorPeriodoCapsula
          modo="mes"
          valor={{ ano: String(anoAtual), mes: mesSiglaAtual }}
          anosDisponiveis={anosDisponiveis}
          mesesDisponiveis={mesesDisponiveis}
          vizinhoAnterior={vizinhoAnterior}
          vizinhoSeguinte={vizinhoSeguinte}
          onEscolher={aoEscolherPeriodo}
          hoje={hoje}
        />
        <TotalAnotado centavos={anotado} />
        <span className={cn("text-sm", doc.pendentes > 0 ? "text-warning" : "text-fg-muted")}>
          {doc.pendentes > 0
            ? `${doc.pendentes} pendente${doc.pendentes > 1 ? "s" : ""}`
            : "Nada pendente"}
        </span>
      </div>

      {erroBanner && !dialogoLivreAberto && (
        <div role="alert" className="flex items-center justify-between gap-2 pb-2 text-sm text-negative">
          <p className="flex flex-wrap items-center gap-1">
            <span>{erroBanner.mensagem}</span>
            {erroBanner.conflito && (
              <Button
                variant="link"
                size="xs"
                onClick={() => {
                  limparErros();
                  void anotacoesQuery.refetch();
                  document.getElementById(ID_CAMPO_NOVA_CONTA)?.focus();
                }}
              >
                Recarregar
              </Button>
            )}
          </p>
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label="Dispensar erro"
            onClick={() => {
              limparErros();
              document.getElementById(ID_CAMPO_NOVA_CONTA)?.focus();
            }}
          >
            <X aria-hidden="true" />
          </Button>
        </div>
      )}

      {desfazer && (
        <div
          ref={faixaRef}
          role="status"
          className="mb-2 flex items-center justify-between rounded-[var(--radius-card)] border border-border bg-surface px-3 py-2 text-sm"
        >
          <span className="text-fg-muted">"{desfazer.nome}" removido das anotações.</span>
          <div className="flex items-center gap-1">
            <Button
              variant="link"
              size="xs"
              aria-disabled={restaurarTexto.isPending}
              aria-busy={restaurarTexto.isPending || undefined}
              onClick={desfazerRemocao}
            >
              Desfazer
            </Button>
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label="Dispensar aviso"
              onClick={() => {
                if (restaurarRef.current) {
                  esquecerSePendente(restaurarRef.current);
                }
                setDesfazer(null);
                document.getElementById(ID_CAMPO_NOVA_CONTA)?.focus();
              }}
            >
              <X aria-hidden="true" />
            </Button>
          </div>
        </div>
      )}

      <div ref={listaRef}>
        <ColunasAnotacoes
          key={chaveEscolhida ?? "vivo"}
          doc={doc}
          linhaEmVoo={linhasEmVooEstado}
          removendo={removerItem.isPending}
          formNovaConta={formNovaConta}
          onMover={moverConta}
          onRemover={executarRemocao}
          onDefinirParcela={alterarParcela}
          onEditar={salvarEdicaoItem}
        />
        <p aria-live="polite" className="sr-only">
          {anuncio}
        </p>
      </div>

      {/* Não esquecer e Versões via Dialog acionados pelo menu ⋯ */}
      <Dialog
        open={dialogoLivreAberto}
        onOpenChange={(aberto) => {
          if (!aberto) flushLivreRef.current?.();
          setDialogoLivreAberto(aberto);
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Não esquecer</DialogTitle>
          </DialogHeader>
          <CampoLivre
            valorInicial={doc.livre}
            onSalvar={salvarLivre}
            salvando={definirLivre.isPending}
            erro={mensagemErroLivre}
            onLimparErro={resetDefinirLivre}
            flushRef={flushLivreRef}
          />
        </DialogContent>
      </Dialog>

      <Dialog open={dialogoVersoesAberto} onOpenChange={setDialogoVersoesAberto}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Versões e histórico</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div className="text-xs font-medium uppercase tracking-wider text-fg-muted">
              Versões deste mês
            </div>
            {versoesQuery.isLoading && versoesQuery.errorUpdateCount === 0 ? (
              <p role="status" className="text-xs text-fg-muted">Carregando versões…</p>
            ) : versoesQuery.isError || (versoesQuery.isFetching && versoesQuery.errorUpdateCount > 0 && !versoesQuery.data) ? (
              <div role="alert" className="flex flex-wrap items-center gap-2 text-xs text-negative">
                <p>Não foi possível carregar as versões.</p>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  aria-disabled={versoesQuery.isFetching}
                  aria-busy={versoesQuery.isFetching || undefined}
                  onClick={() => !versoesQuery.isFetching && void versoesQuery.refetch()}
                >
                  Tentar de novo
                </Button>
              </div>
            ) : !versoesQuery.data?.versoes.length ? (
              <p className="text-xs text-fg-muted">Nenhuma versão anterior guardada para este mês.</p>
            ) : (
              <ul className="space-y-1">
                {versoesQuery.data.versoes.map((v) => (
                  <li key={v.caminho} className="flex items-center justify-between text-xs">
                    <span className="text-fg-muted">{v.nome}</span>
                    <Button
                      variant="link"
                      size="xs"
                      aria-label={`Abrir ${v.nome}`}
                      aria-disabled={abrir.isPending}
                      onClick={() => abrirArquivo(v.caminho)}
                    >
                      Abrir
                    </Button>
                  </li>
                ))}
              </ul>
            )}
            {resultado && resultado.outros.length > 0 && (
              <div className="mt-4 border-t border-border pt-3 space-y-2">
                <div className="text-xs font-medium uppercase tracking-wider text-fg-muted">
                  Outros meses
                </div>
                <div className="flex flex-wrap gap-2">
                  {resultado.outros.map((o) => (
                    <Button
                      key={o.caminho}
                      variant="ghost"
                      size="xs"
                      aria-disabled={abrir.isPending}
                      onClick={() => abrirArquivo(o.caminho)}
                      title={o.caminho}
                    >
                      {o.nome}
                    </Button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
});
