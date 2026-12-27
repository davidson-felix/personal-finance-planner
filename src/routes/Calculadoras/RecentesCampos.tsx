import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { erroDoNome, mensagemErroHistorico } from "./historicoSimulacoes";

/**
 * Peças inline de "Recentes": o campo do nome (fixar/renomear) e a
 * confirmação de apagar um fixado. Esc cancela sem fechar a lista — o
 * `stopPropagation` segura a tecla antes do Popover.
 */

/** Foca o elemento quando `ativo` vira verdadeiro (item que acabou de mudar de seção) e avisa que já focou. */
export function useFocarQuando<T extends HTMLElement = HTMLButtonElement>(ativo: boolean, aoFocar: () => void) {
  const botao = useRef<T>(null);
  useEffect(() => {
    if (!ativo) return;
    botao.current?.focus();
    aoFocar();
  }, [ativo, aoFocar]);
  return botao;
}

interface PropsCampoNome {
  inicial: string;
  pendente: boolean;
  /** Recusa do Rust (teto de fixados, simulação que já saiu). */
  erroServidor: unknown;
  aoSalvar: (nome: string) => void;
  aoCancelar: () => void;
  aoLimparErro?: () => void;
}

/** Enter salva; Esc cancela sem deixar a tecla chegar ao Popover (que fecharia a lista). */
function teclarNoCampo(evento: KeyboardEvent<HTMLInputElement>, salvar: () => void, cancelar: () => void) {
  if (evento.defaultPrevented) return;
  if (evento.key === "Enter") {
    if (evento.nativeEvent.isComposing || evento.keyCode === 229) {
      evento.stopPropagation();
      return;
    }
    if (evento.repeat) return;
    evento.preventDefault();
    salvar();
  } else if (evento.key === "Escape") {
    if (evento.nativeEvent.isComposing || evento.keyCode === 229) {
      evento.stopPropagation();
      return;
    }
    evento.preventDefault();
    evento.stopPropagation();
    cancelar();
  }
}

/** Nome do cenário: já vem selecionado; Enter salva, Esc cancela. */
export function CampoNome({ inicial, pendente, erroServidor, aoSalvar, aoCancelar, aoLimparErro }: PropsCampoNome) {
  const [texto, setTexto] = useState(inicial);
  const [erro, setErro] = useState<string | null>(null);
  const idAjuda = useId();
  const entrada = useRef<HTMLInputElement>(null);
  useEffect(() => {
    entrada.current?.focus();
    entrada.current?.select();
  }, []);

  function salvar() {
    if (pendente) return;
    const problema = erroDoNome(texto);
    setErro(problema);
    if (problema === null) aoSalvar(texto.trim());
  }

  const aoTeclar = (evento: KeyboardEvent<HTMLInputElement>) => teclarNoCampo(evento, salvar, aoCancelar);
  const mensagem = erro ?? (erroServidor ? mensagemErroHistorico(erroServidor) : null);
  return (
    <div className="flex flex-col gap-1 px-2 pb-1.5">
      <div className="flex items-center gap-1">
        <Input
          ref={entrada}
          aria-label="Nome do cenário"
          aria-invalid={mensagem !== null}
          aria-describedby={idAjuda}
          value={texto}
          onChange={(e) => {
            setTexto(e.target.value);
            setErro(null);
            aoLimparErro?.();
          }}
          onKeyDown={aoTeclar}
          className="h-7 text-xs focus-visible:border-cta focus-visible:ring-2 focus-visible:ring-cta/60"
        />
        <Button
          variant="outline"
          size="xs"
          className="min-h-7 border-field-border focus-visible:ring-2 focus-visible:ring-cta/60"
          aria-disabled={pendente || undefined}
          aria-busy={pendente || undefined}
          onClick={salvar}
        >
          {pendente ? "Salvando…" : "Salvar"}
        </Button>
        <Button variant="ghost" size="xs" className="min-h-7 focus-visible:ring-2 focus-visible:ring-cta/60" onClick={aoCancelar}>
          Cancelar
        </Button>
      </div>
      <p id={idAjuda} role={mensagem ? "alert" : undefined} className={mensagem ? "text-xs text-warning" : "text-xs text-fg-muted"}>
        {mensagem ?? "Enter salva · Esc cancela"}
      </p>
    </div>
  );
}

interface PropsConfirmarApagar {
  nome: string;
  pendente: boolean;
  aoApagar: () => void;
  aoCancelar: () => void;
}

/** "Apagar o fixado?" ali mesmo; o foco começa no Cancelar, nunca no destrutivo. */
export function ConfirmarApagar({ nome, pendente, aoApagar, aoCancelar }: PropsConfirmarApagar) {
  const cancelar = useRef<HTMLButtonElement>(null);
  useEffect(() => cancelar.current?.focus(), []);

  function aoTeclar(evento: KeyboardEvent<HTMLDivElement>) {
    if (evento.defaultPrevented || evento.key !== "Escape") return;
    evento.preventDefault();
    evento.stopPropagation();
    if (!pendente) aoCancelar();
  }

  return (
    <div
      role="group"
      aria-label={`Confirmar apagar o cenário ${nome}`}
      onKeyDown={aoTeclar}
      className="flex items-center gap-2 px-2 pb-1.5 text-xs text-fg-muted"
    >
      <span className="flex-1">Apagar este cenário fixado? Não dá para desfazer.</span>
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
  );
}
