import { useEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { Pencil, Star, StarOff, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { DescricaoSimulacao, IdCalculadora, SimulacaoSalva } from "./historicoSimulacoes";
import { sugerirNome, tempoRelativo, TETO_FIXADOS } from "./historicoSimulacoes";
import { useTravaDeEnvio, useVoltarFoco } from "@/hooks/useAcaoInline";
import { CampoNome, ConfirmarApagar, useFocarQuando } from "./RecentesCampos";
import { useFixarSimulacao, useRenomearSimulacao } from "./useHistoricoSimulacoes";

/** Uma linha da lista: a simulação e como a calculadora a descreve. */
export interface ItemDaLista {
  simulacao: SimulacaoSalva;
  descricao: DescricaoSimulacao;
}

interface PropsItem {
  calculadora: IdCalculadora;
  item: ItemDaLista;
  aoEscolher: (simulacao: SimulacaoSalva) => void;
  /** O item acabou de mudar de seção e deve receber o foco. */
  focar: boolean;
  aoFocar: () => void;
  aoApagar: () => void;
}

/** O corpo clicável do item: devolve as entradas aos campos. */
function BotaoRestaurar({ ref, aoClicar, children }: { ref?: Ref<HTMLButtonElement>; aoClicar: () => void; children: ReactNode }) {
  return (
    <button
      ref={ref}
      type="button"
      onClick={aoClicar}
      className="flex min-w-0 flex-1 flex-col rounded-md px-2 py-1.5 text-left outline-none hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-cta/60"
    >
      {children}
    </button>
  );
}

function ResumoRecente({ descricao, quando }: { descricao: DescricaoSimulacao; quando: string }) {
  return (
    <>
      <span className="flex items-baseline justify-between gap-2">
        <span className="truncate font-mono text-sm tabular-nums text-fg">{descricao.resultado}</span>
        <span className="shrink-0 text-xs text-fg-muted">{quando}</span>
      </span>
      <span className="truncate text-xs text-fg-muted">{descricao.resumo}</span>
    </>
  );
}

interface PropsItemRecente extends PropsItem {
  /** Já há `TETO_FIXADOS` fixados: a ★ avisa em vez de abrir o nome. */
  fixadosCheios: boolean;
  apagando?: boolean;
  /** Chamado antes de fixar, para o foco seguir o item até "Fixados". */
  aoFixando: () => void;
  aoFalharFixar: () => void;
  aoAvisarTeto?: () => void;
}

export function ItemRecente(props: PropsItemRecente) {
  const { calculadora, item, aoEscolher, focar, aoFocar, aoApagar, fixadosCheios, apagando } = props;
  const { simulacao, descricao } = item;
  const quando = tempoRelativo(simulacao.simuladoEm);
  const deQuando = quando ? ` de ${quando}` : "";
  const [editando, setEditando] = useState(false);
  const [avisoTeto, setAvisoTeto] = useState(false);
  const principal = useFocarQuando(focar, aoFocar);
  const estrela = useVoltarFoco(editando);
  const fixar = useFixarSimulacao(calculadora);
  const travar = useTravaDeEnvio();

  function abrir() {
    if (editando) {
      cancelar();
      return;
    }
    setAvisoTeto(fixadosCheios);
    if (fixadosCheios) props.aoAvisarTeto?.();
    else setEditando(true);
  }
  function salvar(nome: string) {
    // `mutateAsync`: Cancelar/Esc em voo chama `reset()`, que desliga os callbacks de `mutate` — a trava ficaria presa.
    travar((liberar) => {
      props.aoFixando();
      void fixar.mutateAsync({ id: simulacao.id, nome }).catch(props.aoFalharFixar).finally(liberar);
    });
  }
  function cancelar() {
    fixar.reset();
    setEditando(false);
  }

  return (
    <li className="group flex flex-col">
      <div className="flex items-start gap-1">
        <BotaoRestaurar ref={principal} aoClicar={() => aoEscolher(simulacao)}>
          <ResumoRecente descricao={descricao} quando={quando} />
        </BotaoRestaurar>
        <div className="flex gap-1 opacity-70 transition-opacity duration-150 group-hover:opacity-100 group-focus-within:opacity-100 motion-reduce:transition-none">
          <AcaoItem
            rotulo={`Fixar a simulação${deQuando}: ${descricao.resumo}`}
            ref={estrela}
            expandido={editando}
            desabilitado={apagando || fixar.isPending}
            aoClicar={abrir}
          >
            <Star aria-hidden="true" />
          </AcaoItem>
          <AcaoItem
            rotulo={`Apagar a simulação${deQuando}: ${descricao.resumo}`}
            desabilitado={apagando || fixar.isPending}
            ocupado={apagando}
            aoClicar={aoApagar}
          >
            <X aria-hidden="true" />
          </AcaoItem>
        </div>
      </div>
      {avisoTeto && fixadosCheios && (
        <p className="px-2 pb-1.5 text-xs text-warning">
          Limite de {TETO_FIXADOS} fixados nesta calculadora. Desfixe um para fixar outro.
        </p>
      )}
      {editando && (
        <CampoNome
          inicial={sugerirNome(descricao)}
          pendente={fixar.isPending}
          erroServidor={fixar.error}
          aoSalvar={salvar}
          aoCancelar={cancelar}
          aoLimparErro={() => {
            if (!fixar.isPending) fixar.reset();
          }}
        />
      )}
    </li>
  );
}

type ModoFixado = "normal" | "renomeando" | "apagando";

interface PropsItemFixado extends PropsItem {
  apagando: boolean;
  desfixando?: boolean;
  aoDesfixar: () => void;
}

export function ItemFixado(props: PropsItemFixado) {
  const { calculadora, item, aoEscolher, focar, aoFocar } = props;
  const { simulacao, descricao } = item;
  const nome = simulacao.nome ?? descricao.resumo;
  const [modo, setModo] = useState<ModoFixado>("normal");
  const [renomearEmVoo, setRenomearEmVoo] = useState(false);
  const principal = useFocarQuando(focar, aoFocar);
  const lapis = useRef<HTMLButtonElement>(null);
  const lixeira = useRef<HTMLButtonElement>(null);
  const ultimoModo = useRef<ModoFixado>("normal");
  const envioRenomearRef = useRef(0);
  const renomear = useRenomearSimulacao(calculadora);
  const travar = useTravaDeEnvio();
  const renomeandoPendente = renomear.isPending || renomearEmVoo;

  useEffect(() => {
    const anterior = ultimoModo.current;
    ultimoModo.current = modo;
    if (modo !== "normal") return;
    if (anterior === "renomeando") lapis.current?.focus();
    else if (anterior === "apagando") lixeira.current?.focus();
  }, [modo]);

  function salvarNome(novo: string) {
    // `mutateAsync`, como em `ItemRecente.salvar`: sobrevive ao `reset()` do Cancelar.
    travar((liberar) => {
      const token = ++envioRenomearRef.current;
      setRenomearEmVoo(true);
      void renomear
        .mutateAsync({ id: simulacao.id, nome: novo, nomeAnterior: nome })
        .then(
          () => {
            if (envioRenomearRef.current === token) {
              setModo((m) => (m === "renomeando" ? "normal" : m));
            }
          },
          () => {},
        )
        .finally(() => {
          setRenomearEmVoo(false);
          liberar();
        });
    });
  }
  function voltar() {
    envioRenomearRef.current += 1;
    renomear.reset();
    setModo("normal");
  }

  return (
    <li className="group flex flex-col">
      <div className="flex items-start gap-1">
        <BotaoRestaurar ref={principal} aoClicar={() => aoEscolher(simulacao)}>
          <span className="flex items-center gap-1.5 text-sm font-medium text-fg">
            <Star aria-hidden="true" className="size-3 shrink-0 fill-current text-warning" />
            <span className="truncate">{nome}</span>
          </span>
          <span className="truncate font-mono text-xs tabular-nums text-fg">{descricao.resultado}</span>
          <span className="truncate text-xs text-fg-muted">{descricao.resumo}</span>
        </BotaoRestaurar>
        <div className="flex gap-1 opacity-70 transition-opacity duration-150 group-hover:opacity-100 group-focus-within:opacity-100 motion-reduce:transition-none">
          <AcaoItem
            rotulo={`Renomear o cenário ${nome}`}
            ref={lapis}
            expandido={modo === "renomeando"}
            desabilitado={props.apagando || props.desfixando}
            aoClicar={() => {
              if (modo === "renomeando") {
                voltar();
                return;
              }
              if (!renomear.isPending) renomear.reset();
              setModo("renomeando");
            }}
          >
            <Pencil aria-hidden="true" />
          </AcaoItem>
          <AcaoItem
            rotulo={`Desfixar o cenário ${nome}`}
            desabilitado={props.desfixando || props.apagando || renomeandoPendente}
            ocupado={props.desfixando}
            aoClicar={props.aoDesfixar}
          >
            <StarOff aria-hidden="true" />
          </AcaoItem>
          <AcaoItem
            rotulo={`Apagar o cenário ${nome}`}
            ref={lixeira}
            expandido={modo === "apagando"}
            desabilitado={props.apagando || props.desfixando || renomear.isPending}
            ocupado={props.apagando}
            aoClicar={() => {
              if (modo === "apagando") {
                voltar();
                return;
              }
              if (modo === "renomeando") {
                envioRenomearRef.current += 1;
                if (!renomear.isPending) renomear.reset();
              }
              setModo("apagando");
            }}
          >
            <Trash2 aria-hidden="true" />
          </AcaoItem>
        </div>
      </div>
      {modo === "renomeando" && (
        <CampoNome
          inicial={nome}
          pendente={renomeandoPendente}
          erroServidor={renomear.error}
          aoSalvar={salvarNome}
          aoCancelar={voltar}
          aoLimparErro={() => {
            if (!renomear.isPending) renomear.reset();
          }}
        />
      )}
      {modo === "apagando" && (
        <ConfirmarApagar nome={nome} pendente={props.apagando} aoApagar={props.aoApagar} aoCancelar={voltar} />
      )}
    </li>
  );
}

interface PropsAcaoItem {
  rotulo: string;
  ref?: Ref<HTMLButtonElement>;
  /** Para a ★ e o lápis: o campo do nome está aberto. */
  expandido?: boolean;
  desabilitado?: boolean;
  ocupado?: boolean;
  aoClicar: () => void;
  children: ReactNode;
}

/** Botão-ícone de uma ação do item (fixar, apagar, renomear, desfixar). */
function AcaoItem({ rotulo, ref, expandido, desabilitado, ocupado, aoClicar, children }: PropsAcaoItem) {
  return (
    <Button
      ref={ref}
      variant="ghost"
      size="icon-sm"
      className="mt-1 text-fg-muted hover:text-fg focus-visible:ring-2 focus-visible:ring-cta/60 [&_svg:not([class*='size-'])]:size-3.5"
      aria-label={rotulo}
      aria-expanded={expandido}
      aria-disabled={desabilitado || undefined}
      aria-busy={ocupado || undefined}
      onClick={() => {
        if (!desabilitado) aoClicar();
      }}
    >
      {children}
    </Button>
  );
}
