import { memo, useCallback, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Popover as PopoverPrimitive } from "@base-ui/react/popover";
import { Clock, Star } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverDescription, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import { primeiroCampoAPreencher } from "./LayoutCalculadora";
import type { DescricaoSimulacao, IdCalculadora, SimulacaoNova, SimulacaoSalva } from "./historicoSimulacoes";
import { mensagemErroHistorico, separarPorFixacao, TETO_FIXADOS } from "./historicoSimulacoes";
import { useTravaDeEnvio, useVoltarFoco } from "@/hooks/useAcaoInline";
import { useFocarQuando } from "./RecentesCampos";
import { ItemFixado, ItemRecente, type ItemDaLista } from "./RecentesItens";
import { usePrivacidade } from "@/hooks/usePrivacidade";
import {
  useApagarSimulacao,
  useDesfixarSimulacao,
  useLimparHistorico,
  useSimulacoesRecentes,
} from "./useHistoricoSimulacoes";

interface PropsRecentes {
  calculadora: IdCalculadora;
  /** `null` = entrada ilegível: o item não aparece. */
  descrever: (simulacao: SimulacaoSalva) => DescricaoSimulacao | null;
  /** Devolve a entrada aos campos; `false` se não deu (entrada estranha). */
  aoRestaurar: (simulacao: SimulacaoSalva) => boolean;
  /** A última gravação falhou — avisado aqui, sem banner. */
  falhouGravar?: boolean;
}

/**
 * Botão discreto "Recentes": no topo os cenários **fixados** (★, com nome,
 * não expiram), depois as simulações dos últimos 30 dias desta calculadora
 * (no máximo 20). Clicar numa refaz a conta com aquelas entradas. A lista
 * só é pedida ao Rust quando abre.
 *
 * Teclado: o foco fica preso na lista aberta (`trap-focus`); Esc ou "Fechar"
 * fecham e o foco volta ao botão "Recentes".
 */
export const Recentes = memo(function Recentes({ calculadora, descrever, aoRestaurar, falhouGravar = false }: PropsRecentes) {
  const [aberto, setAberto] = useState(false);
  const [erroRestaurar, setErroRestaurar] = useState(false);
  const [avisoTetoId, setAvisoTetoId] = useState<number | null>(null);
  const gatilho = useRef<HTMLButtonElement>(null);
  // Lista vazia → "Ir para os campos": ao fechar, o foco vai ao 1º campo em vez de voltar ao gatilho.
  const irAosCampos = useRef(false);
  const lista = useSimulacoesRecentes(calculadora, aberto);
  const carregando = aberto && lista.isPending;
  const dados = lista.data ?? [];
  const fixadosCheios = dados.filter((s) => s.fixadoEm !== null).length >= TETO_FIXADOS;
  const avisoTetoAtivo = avisoTetoId !== null && fixadosCheios && !carregando;
  const textoStatus = carregando
    ? "Carregando…"
    : avisoTetoAtivo
      ? `Limite de ${TETO_FIXADOS} fixados atingido. Desfixe um cenário para fixar outro.`
      : falhouGravar
        ? "A última simulação não foi guardada no histórico."
        : "";
  const classeStatus = carregando
    ? "text-xs text-fg-muted"
    : falhouGravar && !avisoTetoAtivo
      ? "text-xs text-warning"
      : "sr-only";

  function mudarAberto(proximo: boolean) {
    setAberto(proximo);
    if (!proximo) {
      setErroRestaurar(false);
      setAvisoTetoId(null);
    }
  }
  function restaurar(simulacao: SimulacaoSalva) {
    if (aoRestaurar(simulacao)) {
      setErroRestaurar(false);
      setAberto(false);
    } else {
      setErroRestaurar(true);
    }
  }
  function comecar() {
    irAosCampos.current = true;
    setAberto(false);
  }
  function focoAoFechar() {
    if (!irAosCampos.current) return true;
    irAosCampos.current = false;
    return primeiroCampoAPreencher(gatilho.current) ?? true;
  }

  return (
    <Popover open={aberto} onOpenChange={mudarAberto} modal="trap-focus">
      <PopoverTrigger
        ref={gatilho}
        render={
          <Button
            variant="outline"
            size="sm"
            className="h-8 gap-1.5 border-field-border bg-bg-elevated text-xs text-fg-muted hover:text-fg focus-visible:ring-2 focus-visible:ring-cta/60"
          >
            <Clock aria-hidden="true" className="size-3.5" />
            Recentes
          </Button>
        }
      />
      <PopoverContent align="end" aria-busy={carregando || undefined} className="w-88 gap-2" finalFocus={focoAoFechar}>
        <div>
          <PopoverTitle className="text-sm text-fg">Simulações</PopoverTitle>
          <PopoverDescription className="text-xs text-fg-muted">
            Fixados ficam até você tirar; recentes, 30 dias. Clique numa para refazer a conta.
          </PopoverDescription>
        </div>
        {erroRestaurar && (
          <p role="alert" className="text-xs text-warning">
            Não foi possível carregar esta simulação nos campos.
          </p>
        )}
        {falhouGravar && (carregando || avisoTetoAtivo) && (
          <p className="text-xs text-warning">A última simulação não foi guardada no histórico.</p>
        )}
        <p role="status" aria-live="polite" className={classeStatus}>
          {textoStatus}
        </p>
        {aberto && (
          <ListaRecentes
            calculadora={calculadora}
            descrever={descrever}
            lista={lista}
            fixadosCheios={fixadosCheios}
            aoEscolher={restaurar}
            aoComecar={comecar}
            aoAvisarTeto={setAvisoTetoId}
          />
        )}
        <PopoverPrimitive.Close
          render={
            <Button variant="ghost" size="xs" className="min-h-7 self-end text-fg-muted focus-visible:ring-2 focus-visible:ring-cta/60">
              Fechar
            </Button>
          }
        />
      </PopoverContent>
    </Popover>
  );
});

type IdSecao = "fixados" | "recentes";

/**
 * Para onde o foco vai depois de uma mudança na lista: o item que mudou de
 * seção (fixou/desfixou), o vizinho do que foi apagado ou, sem vizinho
 * (`id: null`), o título da seção. Nunca o `body`.
 */
type PedidoDeFoco = { id: number | null; secao: IdSecao } | null;

/** Conjunto com trava síncrona (clique duplo no mesmo tick) + estado reativo (`aria-busy`/`aria-disabled`). */
function useConjuntoEmVoo() {
  const ref = useRef(new Set<number>());
  const [ids, setIds] = useState<ReadonlySet<number>>(() => new Set());
  const entrar = useCallback((id: number) => {
    if (ref.current.has(id)) return false;
    ref.current.add(id);
    setIds(new Set(ref.current));
    return true;
  }, []);
  const sair = useCallback((id: number) => {
    if (!ref.current.delete(id)) return;
    setIds(new Set(ref.current));
  }, []);
  return { ids, ref, entrar, sair };
}

/**
 * Apagar com trava por item: clique duplo no X (ou no Apagar da confirmação)
 * não manda o mesmo id duas vezes — o `isPending` chegaria tarde.
 * `mutateAsync` porque apagar outro item antes deste terminar troca a mutation
 * do observer e desliga os callbacks de `mutate` (o id ficaria preso).
 * `aoFalhar`: o item continua na lista e o foco volta para ele.
 */
function useApagarUmaVez(calculadora: IdCalculadora) {
  const apagar = useApagarSimulacao(calculadora);
  const emVoo = useConjuntoEmVoo();
  function apagarUmaVez(id: number, aoFalhar: () => void, recente?: SimulacaoNova): boolean {
    if (!emVoo.entrar(id)) return false;
    void apagar
      .mutateAsync({ id, recente })
      .catch(aoFalhar)
      .finally(() => emVoo.sair(id));
    return true;
  }
  return { apagar, apagarUmaVez, apagandoIds: emVoo.ids, emVooRef: emVoo.ref };
}

/** Quem recebe o foco quando o item `indice` sai da lista: o seguinte, senão o anterior (pulando itens em voo), senão o título. */
function vizinhoDe(itens: ItemDaLista[], indice: number, secao: IdSecao, emVoo: ReadonlySet<number>): PedidoDeFoco {
  for (let i = indice + 1; i < itens.length; i += 1) {
    if (!emVoo.has(itens[i].simulacao.id)) return { id: itens[i].simulacao.id, secao };
  }
  for (let i = indice - 1; i >= 0; i -= 1) {
    if (!emVoo.has(itens[i].simulacao.id)) return { id: itens[i].simulacao.id, secao };
  }
  return { id: null, secao };
}

interface PropsLista {
  calculadora: IdCalculadora;
  descrever: PropsRecentes["descrever"];
  lista: ReturnType<typeof useSimulacoesRecentes>;
  fixadosCheios: boolean;
  aoEscolher: (simulacao: SimulacaoSalva) => void;
  /** Lista toda vazia: fecha e leva o foco ao primeiro campo da calculadora. */
  aoComecar: () => void;
  aoAvisarTeto: (id: number) => void;
}

function ListaRecentes({ calculadora, descrever, lista, fixadosCheios, aoEscolher, aoComecar, aoAvisarTeto }: PropsLista) {
  usePrivacidade();
  const [foco, setFoco] = useState<PedidoDeFoco>(null);
  const limparFoco = useCallback(() => setFoco(null), []);

  if (lista.isPending) return null;
  const dados = lista.data ?? [];
  const itens = dados.flatMap((s): ItemDaLista[] => {
    const descricao = descrever(s);
    return descricao ? [{ simulacao: s, descricao }] : [];
  });
  const { fixados, recentes } = separarPorFixacao(itens);
  const comuns = { calculadora, aoEscolher, aoFocar: limparFoco, pedirFoco: setFoco };

  return (
    <>
      {lista.error && (
        <p role="alert" className="text-xs text-warning">
          {mensagemErroHistorico(lista.error)}
        </p>
      )}
      {/* decisão B-CALC-14 de 18/11/2026: erro sem cache não mostra «Nenhum cenário fixado» nem «Nada por aqui ainda» */}
      {(!lista.error || lista.data !== undefined) && (
        <div className="-mx-1 flex max-h-96 flex-col gap-3 overflow-y-auto overflow-x-clip">
          <SecaoFixados {...comuns} itens={fixados} foco={foco?.secao === "fixados" ? foco : null} />
          <SecaoRecentes
            {...comuns}
            itens={recentes}
            foco={foco?.secao === "recentes" ? foco : null}
            fixadosCheios={fixadosCheios}
            aoAvisarTeto={aoAvisarTeto}
          />
        </div>
      )}
      {itens.length === 0 && !lista.error && (
        <Button variant="outline" size="xs" className="min-h-7 self-start focus-visible:ring-2 focus-visible:ring-cta/60" onClick={aoComecar}>
          Ir para os campos
        </Button>
      )}
      {recentes.length > 0 && (
        <LimparHistorico
          calculadora={calculadora}
          quantas={recentes.length}
          temFixados={fixados.length > 0}
          aoLimpar={() => setFoco({ id: null, secao: "recentes" })}
        />
      )}
    </>
  );
}

interface PropsSecaoItens {
  calculadora: IdCalculadora;
  itens: ItemDaLista[];
  aoEscolher: (simulacao: SimulacaoSalva) => void;
  /** Pedido de foco desta seção (ou `null`). */
  foco: PedidoDeFoco;
  aoFocar: () => void;
  pedirFoco: (pedido: PedidoDeFoco) => void;
}

function SecaoFixados({ itens, foco, pedirFoco, ...comuns }: PropsSecaoItens) {
  const { apagar, apagarUmaVez, apagandoIds, emVooRef } = useApagarUmaVez(comuns.calculadora);
  const desfixar = useDesfixarSimulacao(comuns.calculadora);
  const desfixando = useConjuntoEmVoo();
  const erro = apagar.error ?? desfixar.error;
  return (
    <Secao
      titulo="Fixados"
      icone={<Star aria-hidden="true" className="size-3 fill-current text-warning" />}
      rotuloLista="Cenários fixados"
      vazio="Nenhum cenário fixado. Use a ★ de uma simulação para guardá-la com um nome."
      erro={erro}
      focarTitulo={foco !== null && foco.id === null}
      aoFocar={comuns.aoFocar}
    >
      {itens.map((item, indice) => (
        <ItemFixado
          key={item.simulacao.id}
          {...comuns}
          item={item}
          focar={foco?.id === item.simulacao.id}
          apagando={apagandoIds.has(item.simulacao.id)}
          desfixando={desfixando.ids.has(item.simulacao.id)}
          aoApagar={() => {
            const id = item.simulacao.id;
            if (apagarUmaVez(id, () => pedirFoco({ id, secao: "fixados" }))) {
              pedirFoco(vizinhoDe(itens, indice, "fixados", emVooRef.current));
            }
          }}
          aoDesfixar={() => {
            const { id, nome } = item.simulacao;
            if (!desfixando.entrar(id)) return;
            pedirFoco({ id, secao: "recentes" });
            desfixar
              .mutateAsync({ id, nome })
              .then((ok) => {
                if (!ok) pedirFoco({ id, secao: "fixados" });
              })
              .catch(() => {
                pedirFoco({ id, secao: "fixados" });
              })
              .finally(() => {
                desfixando.sair(id);
              });
          }}
        />
      ))}
    </Secao>
  );
}

function SecaoRecentes({
  itens,
  foco,
  pedirFoco,
  fixadosCheios,
  aoAvisarTeto,
  ...comuns
}: PropsSecaoItens & { fixadosCheios: boolean; aoAvisarTeto: (id: number) => void }) {
  const { apagar, apagarUmaVez, apagandoIds, emVooRef } = useApagarUmaVez(comuns.calculadora);
  return (
    <Secao
      titulo="Recentes"
      rotuloLista="Simulações recentes"
      vazio="Nada por aqui ainda: as contas que você fizer aparecem nesta lista."
      erro={apagar.error}
      focarTitulo={foco !== null && foco.id === null}
      aoFocar={comuns.aoFocar}
    >
      {itens.map((item, indice) => (
        <ItemRecente
          key={item.simulacao.id}
          {...comuns}
          item={item}
          focar={foco?.id === item.simulacao.id}
          fixadosCheios={fixadosCheios}
          apagando={apagandoIds.has(item.simulacao.id)}
          aoApagar={() => {
            const { id, calculadora: calc, entrada, resultadoCentavos, resultadoMeses } = item.simulacao;
            const recente: SimulacaoNova = { calculadora: calc, entrada, resultadoCentavos, resultadoMeses };
            if (apagarUmaVez(id, () => pedirFoco({ id, secao: "recentes" }), recente)) {
              pedirFoco(vizinhoDe(itens, indice, "recentes", emVooRef.current));
            }
          }}
          aoFixando={() => pedirFoco({ id: item.simulacao.id, secao: "fixados" })}
          aoFalharFixar={() => pedirFoco(null)}
          aoAvisarTeto={() => aoAvisarTeto(item.simulacao.id)}
        />
      ))}
    </Secao>
  );
}

interface PropsSecao {
  titulo: string;
  icone?: ReactNode;
  rotuloLista: string;
  vazio: string;
  erro: unknown;
  /** O último item desta seção saiu: o foco vem para o título, não cai no `body`. */
  focarTitulo: boolean;
  aoFocar: () => void;
  children: ReactNode[];
}

function Secao({ titulo, icone, rotuloLista, vazio, erro, focarTitulo, aoFocar, children }: PropsSecao) {
  const id = useId();
  const tituloRef = useFocarQuando<HTMLHeadingElement>(focarTitulo, aoFocar);
  return (
    <section aria-labelledby={id} className="flex flex-col gap-1">
      <h3
        id={id}
        ref={tituloRef}
        tabIndex={-1}
        className="flex items-center gap-1 rounded px-2 text-xs font-medium uppercase tracking-wider text-fg-muted outline-none focus-visible:ring-2 focus-visible:ring-cta/60"
      >
        {icone}
        {titulo}
      </h3>
      {erro ? (
        <p role="alert" className="px-2 text-xs text-warning">
          {mensagemErroHistorico(erro)}
        </p>
      ) : null}
      {children.length === 0 ? (
        <p className="px-2 text-xs text-fg-muted">{vazio}</p>
      ) : (
        <ul aria-label={rotuloLista} className="flex flex-col">
          {children}
        </ul>
      )}
    </section>
  );
}

/**
 * "Limpar recentes" pede confirmação ali mesmo e deixa claro que os fixados
 * ficam. O foco começa no Cancelar (nunca no destrutivo); Esc ou Cancelar
 * devolvem o foco ao "Limpar recentes"; depois de apagar, ele vai ao título.
 */
function LimparHistorico(props: { calculadora: IdCalculadora; quantas: number; temFixados: boolean; aoLimpar: () => void }) {
  const { calculadora, quantas, temFixados, aoLimpar } = props;
  const limpar = useLimparHistorico(calculadora);
  const [confirmando, setConfirmando] = useState(false);
  const botaoLimpar = useVoltarFoco(confirmando);
  const travar = useTravaDeEnvio();

  if (!confirmando) {
    return (
      <Button
        ref={botaoLimpar}
        variant="ghost"
        size="xs"
        className="min-h-7 self-start text-fg-muted focus-visible:ring-2 focus-visible:ring-cta/60"
        onClick={() => setConfirmando(true)}
      >
        Limpar recentes
      </Button>
    );
  }
  const alvo = quantas === 1 ? "a simulação recente" : `as ${quantas} simulações recentes`;
  return (
    <ConfirmarLimpar
      pergunta={`Apagar ${alvo}?${temFixados ? " Os fixados ficam." : ""}`}
      pendente={limpar.isPending}
      erro={limpar.error}
      // `mutateAsync`: o botão some quando a lista esvazia, e callback de `mutate` não roda após desmontar.
      // A falha fica em `limpar.error`, mostrada logo abaixo.
      aoApagar={() =>
        travar(
          (liberar) =>
            void limpar
              .mutateAsync(undefined, { onSuccess: () => aoLimpar() })
              .catch(() => {})
              .finally(liberar),
        )
      }
      aoCancelar={() => setConfirmando(false)}
    />
  );
}

interface PropsConfirmarLimpar {
  pergunta: string;
  pendente: boolean;
  erro: unknown;
  aoApagar: () => void;
  aoCancelar: () => void;
}

const semAcao = () => {};

function ConfirmarLimpar({ pergunta, pendente, erro, aoApagar, aoCancelar }: PropsConfirmarLimpar) {
  const cancelar = useFocarQuando(true, semAcao);

  function aoTeclar(evento: KeyboardEvent<HTMLDivElement>) {
    if (evento.defaultPrevented || evento.key !== "Escape") return;
    // Esc cancela a confirmação sem chegar ao Popover (que fecharia a lista).
    evento.preventDefault();
    evento.stopPropagation();
    if (!pendente) aoCancelar();
  }

  return (
    <div role="group" aria-label="Confirmar limpeza" onKeyDown={aoTeclar} className="flex flex-col gap-1 text-xs text-fg-muted">
      <div className="flex items-center gap-2">
        <span className="flex-1">{pergunta}</span>
        <Button
          variant="destructive"
          size="xs"
          className="min-h-7 focus-visible:ring-2 focus-visible:ring-cta/60"
          aria-disabled={pendente || undefined}
          aria-busy={pendente || undefined}
          onClick={() => {
            if (!pendente) aoApagar();
          }}
        >
          {pendente ? "Apagando…" : "Apagar"}
        </Button>
        <Button
          ref={cancelar}
          variant="ghost"
          size="xs"
          className="min-h-7 focus-visible:ring-2 focus-visible:ring-cta/60"
          aria-disabled={pendente || undefined}
          onClick={() => {
            if (!pendente) aoCancelar();
          }}
        >
          Cancelar
        </Button>
      </div>
      {erro ? (
        <p role="alert" className="text-warning">
          {mensagemErroHistorico(erro)}
        </p>
      ) : null}
    </div>
  );
}
