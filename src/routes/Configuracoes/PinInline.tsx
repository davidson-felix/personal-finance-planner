import { useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { Input } from "@/components/ui/input";
import { useTravaDeEnvio } from "@/hooks/useAcaoInline";
import { BOTAO_SECUNDARIO } from "./SecaoConfig";

export interface PinInlineProps {
  /** Id do campo; a linha usa para devolver o foco depois de um erro. */
  id: string;
  conferindo: boolean;
  /** Rejeita quando o PIN não passa; a linha mostra o erro e este campo limpa e volta ao foco. */
  aoConfirmar: (pin: string) => Promise<void>;
  aoCancelar: () => void;
  rotulo?: string;
  rotuloBotao?: string;
  /** Id do elemento de erro no DOM quando o erro é exibido abaixo (ex.: `ErroNaLinha`). */
  idErro?: string;
}

/**
 * PIN para desligar uma camada, dentro da linha (sem modal). O texto digitado mora aqui: digitar não
 * re-renderiza a linha nem o placar. A guarda contra Enter duplo é `useRef` síncrono (`useTravaDeEnvio`).
 */
export function PinInline({
  id,
  conferindo,
  aoConfirmar,
  aoCancelar,
  rotulo = "PIN para desligar",
  rotuloBotao = "Desligar",
  idErro,
}: PinInlineProps) {
  const [pin, setPin] = useState("");
  const [erro, setErro] = useState(false);
  const campo = useRef<HTMLInputElement>(null);
  const emVooRef = useRef(false);
  const travar = useTravaDeEnvio();

  function enviar(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault();
    if (emVooRef.current) return;
    if (!pin) {
      campo.current?.focus();
      return;
    }
    setErro(false);
    travar((liberar) => {
      emVooRef.current = true;
      aoConfirmar(pin)
        .catch(() => {
          setPin("");
          setErro(true);
          campo.current?.focus();
        })
        .finally(() => {
          emVooRef.current = false;
          liberar();
        });
    });
  }

  function aoTeclar(evento: KeyboardEvent<HTMLFormElement>) {
    if (evento.nativeEvent.isComposing || evento.keyCode === 229 || evento.defaultPrevented) return;
    if (evento.key !== "Escape") return;
    evento.preventDefault();
    evento.stopPropagation();
    if (conferindo || emVooRef.current) return;
    aoCancelar();
  }

  return (
    <form
      onSubmit={enviar}
      onKeyDown={aoTeclar}
      className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-bg-elevated p-2.5"
    >
      <label htmlFor={id} className="text-xs text-fg-muted">
        {rotulo}
      </label>
      <Input
        ref={campo}
        id={id}
        type="password"
        inputMode="numeric"
        autoComplete="off"
        autoFocus
        value={pin}
        aria-invalid={erro ? "true" : undefined}
        aria-describedby={erro && idErro ? idErro : undefined}
        onChange={(e) => {
          setPin(e.target.value);
          if (erro) setErro(false);
        }}
        className="w-full sm:w-36"
      />
      <button type="submit" aria-disabled={conferindo || undefined} aria-busy={conferindo || undefined} className={BOTAO_SECUNDARIO}>
        {conferindo ? "Conferindo…" : rotuloBotao}
      </button>
      <button
        type="button"
        aria-disabled={conferindo || undefined}
        onClick={() => {
          if (!conferindo && !emVooRef.current) aoCancelar();
        }}
        className={BOTAO_SECUNDARIO}
      >
        Cancelar
      </button>
    </form>
  );
}
