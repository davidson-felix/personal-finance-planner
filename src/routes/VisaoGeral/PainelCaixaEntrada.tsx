import { useEffect, useRef, useState, type ChangeEvent, type KeyboardEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Check } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { useTravaDeEnvio } from "@/hooks/useAcaoInline";
import {
  useCaixaCategorias,
  useCaixaConfirmar,
  useCaixaDesfazer,
  useCaixaLixeira,
  useCaixaPendentes,
  useCaixaTirarContracheque,
  useCaixaVoltarContracheque,
  type Confirmacao,
  type Movido,
  type Pendente,
} from "@/hooks/useCaixaEntrada";
import { useMiniatura } from "@/hooks/useMiniatura";
import { brParaIso, expandirAnoData, isoParaBr, mascararData } from "@/lib/caixa";
import { ehCtrlZ } from "@/lib/desfazerProtecao";
import { mensagemDeErro } from "@/lib/erros";
import { useDesfazerProventosEmLote } from "@/hooks/useProventos";
import { avisarComDesfazer, avisarErro, avisarGravado } from "@/lib/feedback";
import { formatCentavosInput, mesPorExtenso, parseCentavosInput } from "@/lib/format";
import type { ResultadoLoteHolerite } from "@/types/proventos";
import { ConferenciaEmLote } from "./ConferenciaEmLote";
import { CartaoReceitaRecebida } from "./CartaoReceitaRecebida";
import { Aviso } from "./Aviso";
import { ItemReceitaAConfirmar } from "@/components/receitas/ItemReceitaAConfirmar";
import { useDesfazerReceitaExtra } from "@/hooks/useRenda";
import type { CandidatoRendaExtra, MotivoCandidato } from "@/types/rendaExtra";
import { cn } from "cn";

/** Valor do item "Outra…" no seletor; nunca chega ao backend. */
const OUTRA = "__outra__";
const CHAVE_PENDENTES = ["caixa", "pendentes"] as const;

interface Props {
  aberto: boolean;
  caminhoInicial?: string | null;
  aoFechar: () => void;
}

/** Erro do backend (string do Rust) em uma frase: o que falhou e o motivo. */
function explicarErro(acao: string, erro: unknown): string {
  const texto = mensagemDeErro(erro).trim();
  if (!texto) return `Não deu para ${acao}. Tente de novo.`;
  const frase = texto[0].toUpperCase() + texto.slice(1);
  return `Não deu para ${acao}. ${/[.!?]$/.test(frase) ? frase : `${frase}.`}`;
}

/** "2026/Contas/OUT/Alimentação/Pão pago.jpg" → "OUT\Alimentação\Pão pago.jpg", como no Explorador. */
function destinoCurto(relativo: string): string {
  return relativo.split("/").slice(-3).join("\\");
}

/**
 * Janela Focada J6 da caixa de entrada: um comprovante por vez para confirmar.
 * Ctrl+Z (janela aberta) ou o botão do aviso desfazem o último movimento.
 * O conteúdo desmonta ao fechar, então cada abertura começa limpa.
 */
export function PainelCaixaEntrada({ aberto, caminhoInicial = null, aoFechar }: Props) {
  return (
    <Dialog open={aberto} onOpenChange={(a) => !a && aoFechar()}>
      <DialogContent
        id="painel-caixa-entrada"
        showCloseButton={false}
        className="max-h-[85vh] gap-3.5 overflow-x-clip overflow-y-auto border border-hairline-strong bg-bg-window p-5 sm:max-w-container-analise"
        initialFocus={() => document.getElementById("caixa-nome") ?? true}
      >
        <CorpoPainel caminhoInicial={caminhoInicial} aoFechar={aoFechar} />
      </DialogContent>
    </Dialog>
  );
}

function CorpoPainel({ caminhoInicial, aoFechar }: { caminhoInicial: string | null; aoFechar: () => void }) {
  const [ultimo, setUltimo] = useState<number | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const desfazerMovimento = useCaixaDesfazer();
  const travar = useTravaDeEnvio();
  const desfazendoRef = useRef(false);
  const ultimoRef = useRef<number | null>(null);
  const toastUltimoRef = useRef<{ id: number; toastId: string | number } | null>(null);
  const montado = useRef(true);

  useEffect(() => {
    montado.current = true;
    return () => {
      montado.current = false;
    };
  }, []);

  // O botão do aviso pode ser usado depois de fechar o painel: aí o erro vai para um aviso.
  function desfazer(id: number): Promise<boolean> {
    if (desfazendoRef.current) return Promise.resolve(false);
    return new Promise((resolve) => {
      let aceitou = false;
      travar((liberar) => {
        aceitou = true;
        desfazendoRef.current = true;
        desfazerMovimento
          .mutateAsync(id)
          .then(() => {
            if (ultimoRef.current === id) ultimoRef.current = null;
            if (toastUltimoRef.current?.id === id) toastUltimoRef.current = null;
            setUltimo((u) => (u === id ? null : u));
            setErro(null);
            avisarGravado("Voltou para a caixa de entrada.");
            resolve(true);
          })
          .catch((e: unknown) => {
            const texto = explicarErro("desfazer", e);
            if (montado.current) setErro(texto);
            else avisarErro(texto);
            resolve(false);
          })
          .finally(() => {
            desfazendoRef.current = false;
            liberar();
          });
      });
      if (!aceitou) resolve(false);
    });
  }

  function aoMover(movido: Movido) {
    ultimoRef.current = movido.id;
    setUltimo(movido.id);
    setErro(null);
    const toastId = toast(`Foi para ${destinoCurto(movido.destinoRelativo)}`, {
      duration: 5000,
      action: { label: "Desfazer", onClick: () => void desfazer(movido.id) },
    });
    toastUltimoRef.current = { id: movido.id, toastId };
  }

  function teclado(e: KeyboardEvent<HTMLDivElement>) {
    if (e.repeat || e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (!ehCtrlZ(e) || ultimo === null || ultimoRef.current !== ultimo) return;
    const alvo = e.target as HTMLElement | null;
    if (
      alvo &&
      (alvo.tagName === "INPUT" ||
        alvo.tagName === "TEXTAREA" ||
        alvo.isContentEditable ||
        alvo.closest('[contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]') !== null)
    ) {
      return;
    }
    e.preventDefault();
    if (desfazendoRef.current) return;
    if (toastUltimoRef.current?.id === ultimo && toastUltimoRef.current.toastId != null) {
      toast.dismiss?.(toastUltimoRef.current.toastId);
      toastUltimoRef.current = null;
    }
    void desfazer(ultimo);
  }

  return (
    <div className="flex flex-col gap-3.5" onKeyDown={teclado}>
      <DialogTitle className="sr-only">Caixa de entrada</DialogTitle>
      <DialogDescription className="sr-only">Comprovantes que chegaram do celular</DialogDescription>
      {erro && <Aviso>{erro}</Aviso>}
      <ParaConfirmar caminhoInicial={caminhoInicial} aoFechar={aoFechar} aoMover={aoMover} />
    </div>
  );
}

interface RascunhoTroca {
  valorCentavos?: number | null;
  dataPagamento?: string | null;
  destinatario?: string | null;
}

type ModoManual = "comprovante" | "receitaRecebida";

function ParaConfirmar({
  caminhoInicial,
  aoFechar,
  aoMover,
}: {
  caminhoInicial: string | null;
  aoFechar: () => void;
  aoMover: (m: Movido) => void;
}) {
  const pendentes = useCaixaPendentes();
  const queryClient = useQueryClient();
  const [caminhoAtual, setCaminhoAtual] = useState<string | null>(caminhoInicial);
  const [verComprovantes, setVerComprovantes] = useState(false);
  const [refazendoLeitura, setRefazendoLeitura] = useState(false);
  const [modoManual, setModoManual] = useState<Record<string, ModoManual>>({});
  const [rascunhoTroca, setRascunhoTroca] = useState<Record<string, RascunhoTroca>>({});
  const refazendoLeituraRef = useRef(false);
  const desfazerProventosLote = useDesfazerProventosEmLote();
  const desfazerReceitaExtra = useDesfazerReceitaExtra();
  const tirarContracheque = useCaixaTirarContracheque();
  const voltarContracheque = useCaixaVoltarContracheque();
  const primeiroBotaoCandidatoRef = useRef<HTMLButtonElement | null>(null);
  const botaoPularFallbackRef = useRef<HTMLButtonElement | null>(null);
  const containerFallbackRef = useRef<HTMLDivElement | null>(null);
  const ultimaChaveFocadaRef = useRef<string | null>(null);

  const lista = pendentes.data ?? [];
  const contracheques = lista.filter((p) => p.tipo === "holeriteMensal");
  const outros = lista.filter((p) => p.tipo !== "holeriteMensal");

  useEffect(() => {
    if (!caminhoInicial) return;
    setCaminhoAtual(caminhoInicial);
    if (outros.some((p) => p.caminho === caminhoInicial)) {
      setVerComprovantes(true);
    }
  }, [caminhoInicial, outros.length]);

  const mostrandoConferencia = contracheques.length > 0 && (!verComprovantes || outros.length === 0);
  const indiceEncontrado = caminhoAtual ? outros.findIndex((p) => p.caminho === caminhoAtual) : -1;
  const posicao = outros.length > 0 ? Math.max(0, indiceEncontrado) : 0;
  const atual = outros[posicao];
  const podePular = outros.length > 1;

  useEffect(() => {
    if (pendentes.isLoading || pendentes.isError || lista.length === 0 || mostrandoConferencia || !atual) {
      ultimaChaveFocadaRef.current = null;
      return;
    }
    const chave = `${mostrandoConferencia}:${atual.caminho}:${atual.candidatoId ?? ""}`;
    if (ultimaChaveFocadaRef.current === chave) return;
    ultimaChaveFocadaRef.current = chave;
    if (atual.tipo !== "receitaAConfirmar") return;
    if (atual.candidatoId != null) {
      primeiroBotaoCandidatoRef.current?.focus();
    } else if (podePular && botaoPularFallbackRef.current) {
      botaoPularFallbackRef.current.focus();
    } else {
      containerFallbackRef.current?.focus();
    }
  }, [
    pendentes.isLoading,
    pendentes.isError,
    lista.length,
    mostrandoConferencia,
    atual?.caminho,
    atual?.tipo,
    atual?.candidatoId,
    podePular,
  ]);

  const ocupadoTentar = pendentes.isFetching || refazendoLeitura;

  function tentarDeNovo() {
    if (pendentes.isFetching || refazendoLeituraRef.current) return;
    refazendoLeituraRef.current = true;
    setRefazendoLeitura(true);
    void pendentes.refetch().finally(() => {
      refazendoLeituraRef.current = false;
      setRefazendoLeitura(false);
    });
  }

  function pularAtual() {
    if (!podePular) return;
    const proximo = outros[(posicao + 1) % outros.length];
    setCaminhoAtual(proximo.caminho);
  }

  if (pendentes.isLoading && !refazendoLeitura) {
    return (
      <p role="status" aria-busy="true" className="py-8 text-center text-fg-muted">
        Carregando…
      </p>
    );
  }
  if (pendentes.isError || refazendoLeitura) {
    return (
      <div className="flex flex-col items-center gap-3 py-8">
        <Aviso>{explicarErro("ler a caixa de entrada", pendentes.error)}</Aviso>
        <Button
          variant="outline"
          aria-disabled={ocupadoTentar || undefined}
          aria-busy={ocupadoTentar || undefined}
          onClick={tentarDeNovo}
        >
          Tentar de novo
        </Button>
      </div>
    );
  }

  if (lista.length === 0) {
    return (
      <div className="flex flex-col items-center gap-1 py-8 text-center">
        <p className="font-medium text-fg">Caixa vazia</p>
        <p className="text-fg-muted">Nenhum comprovante esperando você.</p>
        <Button className="mt-3" onClick={aoFechar} autoFocus>
          Fechar
        </Button>
      </div>
    );
  }

  function limparEstadoManual(caminho: string) {
    setModoManual((ant) => {
      if (!(caminho in ant)) return ant;
      const novo = { ...ant };
      delete novo[caminho];
      return novo;
    });
    setRascunhoTroca((ant) => {
      if (!(caminho in ant)) return ant;
      const novo = { ...ant };
      delete novo[caminho];
      return novo;
    });
  }

  function tirarDaLista(caminho: string) {
    limparEstadoManual(caminho);
    queryClient.setQueryData<Pendente[]>(CHAVE_PENDENTES, (antes) => antes?.filter((p) => p.caminho !== caminho));
  }

  function aoGuardados(resultado: ResultadoLoteHolerite) {
    const caminhosGuardados = new Set(
      resultado.guardados
        .map((g) => g.caminhoDocumento)
        .filter((c): c is string => typeof c === "string" && c.length > 0),
    );
    queryClient.setQueryData<Pendente[]>(CHAVE_PENDENTES, (antes) =>
      antes?.filter((p) => !caminhosGuardados.has(p.caminho)),
    );

    if (resultado.guardados.length === 0) return;

    const mensagem =
      resultado.guardados.length === 1
        ? `Contracheque de pagamento de ${mesPorExtenso(parseInt(resultado.guardados[0].mes, 10))} de ${resultado.guardados[0].ano} guardado no histórico.`
        : `${resultado.guardados.length} contracheques de pagamento guardados no histórico.`;

    const ids = resultado.guardados.map((g) => g.id);
    avisarComDesfazer(mensagem, () => {
      return desfazerProventosLote
        .mutateAsync(ids)
        .catch((e: unknown) => {
          avisarErro(explicarErro("desfazer", e));
        });
    });
  }

  async function aoTirarDaCaixa(p: Pendente) {
    await tirarContracheque.mutateAsync(p.caminho);
    tirarDaLista(p.caminho);

    const numMes = p.mesReferencia ? parseInt(p.mesReferencia, 10) : NaN;
    const temMesAno = !isNaN(numMes) && numMes >= 1 && numMes <= 12 && Boolean(p.anoReferencia);
    const mensagem = temMesAno
      ? `Contracheque de pagamento de ${mesPorExtenso(numMes)} de ${p.anoReferencia} tirado da Caixa.`
      : "Contracheque de pagamento tirado da Caixa.";

    avisarComDesfazer(mensagem, async () => {
      try {
        await voltarContracheque.mutateAsync(p.caminho);
      } catch (e: unknown) {
        avisarErro(explicarErro("desfazer", e));
      }
    });
  }

  if (mostrandoConferencia) {
    return (
      <div className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <span className="text-rotulo text-fg-muted">Contracheques de pagamento</span>
          <Button type="button" variant="ghost" size="sm" onClick={aoFechar}>
            Fechar <span className="text-fg-muted">[Esc]</span>
          </Button>
        </div>
        <ConferenciaEmLote
          contracheques={contracheques}
          aoGuardados={aoGuardados}
          aoTirarDaCaixa={aoTirarDaCaixa}
        />
        {outros.length > 0 && (
          <div className="flex items-center justify-between border-t border-hairline pt-2 text-sm text-fg-muted">
            <span>
              Depois: {outros.length} {outros.length === 1 ? "comprovante" : "comprovantes"}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setVerComprovantes(true)}
            >
              Ver comprovantes
            </Button>
          </div>
        )}
      </div>
    );
  }

  if (atual.tipo === "receitaAConfirmar") {
    if (atual.candidatoId == null) {
      return (
        <div className="flex flex-col gap-3">
          <CabecalhoJ6 posicao={`${posicao + 1} de ${outros.length}`} aoFechar={aoFechar} />
          {podePular && (
            <div className="flex justify-end">
              <Button
                ref={botaoPularFallbackRef}
                type="button"
                variant="ghost"
                size="sm"
                onClick={pularAtual}
              >
                Pular
              </Button>
            </div>
          )}
          <div
            ref={containerFallbackRef}
            tabIndex={-1}
            className="flex flex-col gap-2 rounded-md border border-hairline bg-bg-elev p-3 text-sm outline-none"
          >
            <span className="font-medium text-fg">{atual.arquivo}</span>
            <p className="text-xs text-fg-muted">Não foi possível abrir este comprovante para confirmar.</p>
          </div>
        </div>
      );
    }
    const candidato: CandidatoRendaExtra = {
      id: atual.candidatoId,
      ano: atual.anoReferencia ?? "",
      mes: atual.mesReferencia ?? "",
      valorCentavos: atual.valorCentavos,
      descricao: atual.nomeSugerido,
      motivo: (atual.motivoCandidato as MotivoCandidato) ?? "nome",
      arquivo: atual.arquivo,
    };
    return (
      <div className="flex flex-col gap-3">
        <CabecalhoJ6 posicao={`${posicao + 1} de ${outros.length}`} aoFechar={aoFechar} />
        {podePular && (
          <div className="flex justify-end">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={pularAtual}
            >
              Pular
            </Button>
          </div>
        )}
        <ItemReceitaAConfirmar
          key={atual.caminho}
          candidato={candidato}
          primeiroBotaoRef={(el) => {
            primeiroBotaoCandidatoRef.current = el;
          }}
          aoDecidido={() => tirarDaLista(atual.caminho)}
        />
      </div>
    );
  }

  const modoEfetivo = atual.tipo === "receitaRecebida" || atual.tipo === "comprovante"
    ? (modoManual[atual.caminho] ?? atual.tipo)
    : atual.tipo;
  const rascunhoAtual = rascunhoTroca[atual.caminho];
  const pendenteEfetivo: Pendente = rascunhoAtual
    ? {
        ...atual,
        valorCentavos: rascunhoAtual.valorCentavos !== undefined ? rascunhoAtual.valorCentavos : atual.valorCentavos,
        dataPagamento: rascunhoAtual.dataPagamento !== undefined ? rascunhoAtual.dataPagamento : atual.dataPagamento,
        destinatario: rascunhoAtual.destinatario !== undefined ? rascunhoAtual.destinatario : atual.destinatario,
      }
    : atual;

  if (modoEfetivo === "receitaRecebida") {
    return (
      <div className="flex flex-col gap-3">
        <CabecalhoJ6 posicao={`${posicao + 1} de ${outros.length}`} aoFechar={aoFechar} />
        <CartaoReceitaRecebida
          key={`${atual.caminho}:receita`}
          pendente={pendenteEfetivo}
          posicao={`${posicao + 1} de ${outros.length}`}
          podePular={podePular}
          aoPular={pularAtual}
          aoTrocarParaDespesa={(rascunho) => {
            setRascunhoTroca((ant) => ({ ...ant, [atual.caminho]: rascunho }));
            setModoManual((ant) => ({ ...ant, [atual.caminho]: "comprovante" }));
          }}
          aoDescartado={() => tirarDaLista(atual.caminho)}
          aoRegistrado={(linha) => {
            tirarDaLista(atual.caminho);
            avisarComDesfazer("Receita extra registrada. O arquivo permanece em Receitas extras.", () => {
              return desfazerReceitaExtra
                .mutateAsync(linha.id)
                .catch((e: unknown) => {
                  avisarErro(explicarErro("desfazer", e));
                });
            });
          }}
        />
      </div>
    );
  }

  return (
    <FormularioPendente
      key={`${atual.caminho}:comprovante`}
      pendente={pendenteEfetivo}
      posicao={`${posicao + 1} de ${outros.length}`}
      podePular={podePular}
      aoPular={pularAtual}
      aoFechar={aoFechar}
      aoTrocarParaReceita={(rascunho) => {
        setRascunhoTroca((ant) => ({ ...ant, [atual.caminho]: rascunho }));
        setModoManual((ant) => ({ ...ant, [atual.caminho]: "receitaRecebida" }));
      }}
      aoConfirmado={(m) => {
        tirarDaLista(atual.caminho);
        aoMover(m);
      }}
      aoDescartado={() => {
        tirarDaLista(atual.caminho);
        avisarGravado("Foi para a Lixeira.");
      }}
    />
  );
}

function CabecalhoJ6({ posicao, aoFechar }: { posicao: string; aoFechar: () => void }) {
  return (
    <div className="flex items-center justify-between gap-2">
      <span className="text-rotulo text-fg-muted tabular-nums">
        Comprovante{" "}
        <span aria-live="polite" aria-atomic="true">
          {posicao}
        </span>
      </span>
      <Button type="button" variant="ghost" size="sm" onClick={aoFechar} className="h-7 px-2.5 text-rotulo">
        Fechar <span className="text-fg-muted">[Esc]</span>
      </Button>
    </div>
  );
}

interface PropsFormulario {
  pendente: Pendente;
  posicao: string;
  podePular?: boolean;
  aoPular: () => void;
  aoFechar: () => void;
  aoTrocarParaReceita?: (rascunho: RascunhoTroca) => void;
  aoConfirmado: (m: Movido) => void;
  aoDescartado: () => void;
}

type Campo = "valor" | "data" | "categoria" | "nova";

function FormularioPendente({
  pendente,
  posicao,
  podePular = true,
  aoPular,
  aoFechar,
  aoTrocarParaReceita,
  aoConfirmado,
  aoDescartado,
}: PropsFormulario) {
  const categorias = useCaixaCategorias(true).data ?? [];
  const { data: miniatura } = useMiniatura(pendente.caminho, true);
  const confirmar = useCaixaConfirmar();
  const lixeira = useCaixaLixeira();
  const travar = useTravaDeEnvio();
  const [nome, setNome] = useState(pendente.nomeSugerido);
  const [destinatario, setDestinatario] = useState(pendente.destinatario ?? "");
  const [valor, setValor] = useState(formatCentavosInput(pendente.valorCentavos));
  const [data, setData] = useState(isoParaBr(pendente.dataPagamento));
  const [naoGasto, setNaoGasto] = useState(pendente.naoGastoSugerido);
  const [categoria, setCategoria] = useState<string | null>(pendente.categoriaSugerida);
  const [novaCategoria, setNovaCategoria] = useState("");
  const [lembrar, setLembrar] = useState(true);
  const [erro, setErro] = useState<{ texto: string; campo?: Campo } | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const [categoriaAberta, setCategoriaAberta] = useState(false);
  const [confirmandoLixeira, setConfirmandoLixeira] = useState(false);
  const destinatarioLimpo = destinatario.trim() || null;
  const refs = {
    valor: useRef<HTMLInputElement>(null),
    data: useRef<HTMLInputElement>(null),
    categoria: useRef<HTMLButtonElement>(null),
    nova: useRef<HTMLInputElement>(null),
  };

  useEffect(() => {
    setConfirmandoLixeira(false);
  }, [pendente.caminho]);

  const opcoes = [...new Set([pendente.categoriaSugerida, ...categorias])].filter((c): c is string => Boolean(c));
  const itens = [...opcoes.map((c) => ({ value: c, label: c })), { value: OUTRA, label: "Outra…" }];

  function editar(atualizar: (v: string) => void) {
    return (e: ChangeEvent<HTMLInputElement>) => {
      atualizar(e.target.value);
    };
  }

  function recusar(texto: string, campo: Campo): null {
    setErro({ texto, campo });
    refs[campo].current?.focus();
    return null;
  }

  /** Confere a tela e devolve o que vai ao backend, ou `null` depois de avisar o que falta. */
  function conferir(): Confirmacao | null {
    const dataExpandida = expandirAnoData(data);
    if (dataExpandida !== data) {
      setData(dataExpandida);
    }
    const iso = brParaIso(dataExpandida);
    if (!iso) return recusar("Data inválida. Use DD/MM/AAAA.", "data");
    const centavos = parseCentavosInput(valor);
    if (centavos === null || Number.isNaN(centavos) || centavos <= 0) {
      return recusar("Valor inválido. Digite um valor maior que zero.", "valor");
    }
    let escolhida: string | null = null;
    if (!naoGasto) {
      if (!categoria) return recusar("Escolha uma categoria.", "categoria");
      escolhida = categoria === OUTRA ? novaCategoria.trim() : categoria;
      if (!escolhida) return recusar("Digite o nome da nova categoria.", "nova");
    }
    return {
      caminho: pendente.caminho,
      nome: nome.trim(),
      valorCentavos: centavos,
      dataPagamento: iso,
      naoGasto,
      categoria: escolhida,
      lembrar: lembrar && destinatarioLimpo !== null,
      destinatario: destinatarioLimpo,
    };
  }

  function enviar() {
    travar((liberar) => {
      const confirmacao = conferir();
      if (!confirmacao) return liberar();
      setErro(null);
      setCategoriaAberta(false);
      setOcupado(true);
      confirmar
        .mutateAsync(confirmacao)
        .then(aoConfirmado)
        .catch((e: unknown) => setErro({ texto: explicarErro("confirmar", e) }))
        .finally(() => {
          setOcupado(false);
          liberar();
        });
    });
  }

  function mandarParaLixeira() {
    if (!confirmandoLixeira) {
      setConfirmandoLixeira(true);
      return;
    }
    travar((liberar) => {
      setErro(null);
      setCategoriaAberta(false);
      setOcupado(true);
      lixeira
        .mutateAsync(pendente.caminho)
        .then(aoDescartado)
        .catch((e: unknown) => {
          setConfirmandoLixeira(false);
          setErro({ texto: explicarErro("mandar para a Lixeira", e) });
        })
        .finally(() => {
          setOcupado(false);
          liberar();
        });
    });
  }

  function pular() {
    if (!podePular) return;
    travar((liberar) => {
      aoPular();
      liberar();
    });
  }

  function teclado(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key === "Escape" && confirmandoLixeira && !e.defaultPrevented && !categoriaAberta) {
      e.preventDefault();
      e.stopPropagation();
      e.nativeEvent.stopPropagation();
      setConfirmandoLixeira(false);
      return;
    }
    const alvo = e.target as HTMLElement;
    const emCampo = alvo.tagName === "INPUT";
    if (e.key === "Enter") {
      // Eventos da lista aberta do seletor sobem pela árvore do React (portal): não confirmam.
      if (ocupado || e.defaultPrevented || !emCampo || alvo.closest('[role="listbox"]') || e.nativeEvent.isComposing || e.keyCode === 229) return;
      e.preventDefault();
      enviar();
    }
  }

  const idErro = "caixa-erro";
  const invalido = (campo: Campo) => (erro?.campo === campo ? { "aria-invalid": true, "aria-describedby": idErro } : {});

  return (
    <div className="flex flex-col gap-3.5" aria-busy={ocupado || undefined} onKeyDown={teclado}>
      <CabecalhoJ6 posicao={posicao} aoFechar={aoFechar} />

      <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-md border border-hairline bg-bg-elev px-3.5 py-2.5 text-rotulo">
        <span className="min-w-0 truncate">
          <strong className="font-semibold text-fg">{pendente.arquivo}</strong>
          <span aria-hidden="true" className="text-fg-muted">
            {" · "}
          </span>
          <span className="text-fg-muted">{pendente.motivo}</span>
        </span>
        {destinatarioLimpo && (
          <span className="shrink-0 text-fg-muted tabular-nums">{destinatarioLimpo}</span>
        )}
      </div>

      {miniatura && (
        <div className="flex h-36 items-center justify-center overflow-hidden rounded-md border border-hairline bg-bg-elev">
          <img src={miniatura} alt={`Comprovante ${pendente.arquivo}`} className="h-full w-full object-contain" />
        </div>
      )}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="caixa-nome" className="text-rotulo font-normal text-fg-muted">
            Nome
          </Label>
          <Input id="caixa-nome" value={nome} onChange={editar(setNome)} readOnly={ocupado} autoFocus />
        </div>
        <div className={cn("flex flex-col gap-1.5 transition-opacity duration-150", naoGasto && "opacity-50")}>
          <Label htmlFor="caixa-categoria" className="text-rotulo font-normal text-fg-muted">
            Categoria
          </Label>
          <Select
            items={itens}
            value={categoria}
            open={ocupado ? false : categoriaAberta}
            onOpenChange={(prox) => {
              if (!ocupado) setCategoriaAberta(prox);
            }}
            onValueChange={(v) => {
              if (v === null || ocupado) return;
              setCategoria(v as string);
              setNaoGasto(false);
              setErro(null);
            }}
            readOnly={ocupado}
          >
            <SelectTrigger
              id="caixa-categoria"
              ref={refs.categoria}
              aria-label="Categoria"
              aria-disabled={ocupado || undefined}
              className="w-full"
              {...invalido("categoria")}
            >
              <SelectValue placeholder="Escolha a categoria" />
            </SelectTrigger>
            <SelectContent finalFocus={() => refs.nova.current ?? true}>
              {opcoes.map((c) => (
                <SelectItem key={c} value={c}>
                  {c}
                </SelectItem>
              ))}
              {opcoes.length > 0 && <SelectSeparator />}
              <SelectItem value={OUTRA}>Outra…</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>

      {categoria === OUTRA && (
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="caixa-nova-categoria" className="sr-only">
            Nova categoria
          </Label>
          <Input
            id="caixa-nova-categoria"
            ref={refs.nova}
            placeholder="Nome da nova categoria"
            value={novaCategoria}
            onChange={editar(setNovaCategoria)}
            readOnly={ocupado}
            autoFocus
            {...invalido("nova")}
          />
        </div>
      )}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="caixa-valor" className="text-rotulo font-normal text-fg-muted">
            Valor (R$)
          </Label>
          <Input
            id="caixa-valor"
            ref={refs.valor}
            inputMode="decimal"
            className="font-mono tabular-nums"
            value={valor}
            onChange={editar(setValor)}
            readOnly={ocupado}
            {...invalido("valor")}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="caixa-data" className="text-rotulo font-normal text-fg-muted">
            Data (DD/MM/AAAA)
          </Label>
          <Input
            id="caixa-data"
            ref={refs.data}
            placeholder="DD/MM/AAAA"
            inputMode="numeric"
            className="font-mono tabular-nums"
            value={data}
            onChange={editar((v) => setData(mascararData(v)))}
            readOnly={ocupado}
            {...invalido("data")}
          />
        </div>
      </div>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor="caixa-destinatario" className="text-rotulo font-normal text-fg-muted">
          Destinatário
        </Label>
        <Input
          id="caixa-destinatario"
          placeholder="Quem recebeu (opcional)"
          value={destinatario}
          onChange={editar(setDestinatario)}
          readOnly={ocupado}
        />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          role="group"
          aria-label="Tipo de lançamento"
          className={cn(
            "grid gap-1 rounded-md border border-hairline bg-bg p-0.5",
            aoTrocarParaReceita ? "w-72 grid-cols-3" : "w-56 grid-cols-2",
          )}
        >
          <OpcaoTipo rotulo="Despesa" marcada={!naoGasto} ocupado={ocupado} aoMarcar={() => setNaoGasto(false)} />
          <OpcaoTipo rotulo="Não é gasto" marcada={naoGasto} ocupado={ocupado} aoMarcar={() => setNaoGasto(true)} />
          {aoTrocarParaReceita && (
            <OpcaoTipo
              rotulo="Receita"
              marcada={false}
              ocupado={ocupado}
              aoMarcar={() =>
                aoTrocarParaReceita({
                  valorCentavos: parseCentavosInput(valor),
                  dataPagamento: brParaIso(expandirAnoData(data)),
                  destinatario: destinatarioLimpo,
                })
              }
            />
          )}
        </div>
        {destinatarioLimpo && (
          <div className="flex items-center gap-2.5">
            <Switch id="caixa-lembrar" checked={lembrar} pendente={ocupado} onCheckedChange={setLembrar} />
            <Label htmlFor="caixa-lembrar" className="text-rotulo font-normal text-fg-muted">
              Lembrar para {destinatarioLimpo}
            </Label>
          </div>
        )}
      </div>

      {erro && <Aviso id={idErro}>{erro.texto}</Aviso>}

      <div className="flex items-center justify-between gap-2 pt-1">
        <div className="flex items-center gap-2">
          {podePular && (
            <Button
              type="button"
              variant="outline"
              aria-disabled={ocupado || undefined}
              onClick={() => !ocupado && pular()}
            >
              Pular
            </Button>
          )}
          <Button
            type="button"
            variant="outline"
            aria-label={confirmandoLixeira ? "Confirmar Lixeira?" : "Mandar para a Lixeira"}
            aria-disabled={ocupado || undefined}
            onClick={() => !ocupado && mandarParaLixeira()}
            className={cn(
              confirmandoLixeira &&
                "border-coral-sobria/40 bg-coral-sobria/10 text-coral-sobria hover:bg-coral-sobria/15",
            )}
          >
            {confirmandoLixeira ? "Confirmar Lixeira?" : "Lixeira"}
          </Button>
        </div>
        <Button
          type="button"
          variant="ghost"
          aria-disabled={ocupado || undefined}
          onClick={() => !ocupado && enviar()}
          className="h-8.5 gap-1.5 rounded-sm border border-esmeralda-border bg-esmeralda-bg px-3.5 text-rotulo font-semibold text-esmeralda-fg hover:border-esmeralda-border-hover hover:bg-esmeralda-bg-hover"
        >
          <Check className="size-3.5" aria-hidden="true" />
          Confirmar
        </Button>
      </div>
    </div>
  );
}

function OpcaoTipo({
  rotulo,
  marcada,
  ocupado,
  aoMarcar,
}: {
  rotulo: string;
  marcada: boolean;
  ocupado?: boolean;
  aoMarcar: () => void;
}) {
  return (
    <label
      className={cn(
        "flex h-7.5 cursor-pointer items-center justify-center rounded-sm text-rotulo transition-colors duration-150",
        "has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-focus",
        ocupado && "cursor-progress",
        marcada ? "bg-surface-hover font-semibold text-fg" : "text-fg-muted hover:text-fg",
      )}
    >
      <input
        type="radio"
        name="caixa-tipo"
        className="sr-only"
        checked={marcada}
        aria-disabled={ocupado || undefined}
        onChange={() => !ocupado && aoMarcar()}
      />
      {rotulo}
    </label>
  );
}
