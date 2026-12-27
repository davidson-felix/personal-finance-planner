import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { ArrowBigUpDash } from "lucide-react";
import { mensagemDeErro } from "@/lib/erros";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export interface PedirPinDialogProps {
  aberto: boolean;
  erro?: string | null;
  aoConfirmar: (pin: string) => void | Promise<void>;
  aoCancelar: () => void;
  aoLimparErro?: () => void;
  idDoGatilho?: string;
  titulo?: string;
  rotuloConfirmar?: string;
  descricao?: string;
}

export function PedirPinDialog({
  aberto,
  erro,
  aoConfirmar,
  aoCancelar,
  aoLimparErro,
  idDoGatilho,
  titulo = "Digite o PIN para exportar",
  rotuloConfirmar = "Exportar",
  descricao = "Confirme seu PIN para autorizar a exportação.",
}: PedirPinDialogProps) {
  const [pin, setPin] = useState("");
  const [visivel, setVisivel] = useState(false);
  const [capsLigado, setCapsLigado] = useState(false);
  const [enviando, setEnviando] = useState(false);
  const [erroInterno, setErroInterno] = useState<string | null>(null);
  const emVoo = useRef(false);
  const campoRef = useRef<HTMLInputElement>(null);
  const abertoAnteriorRef = useRef(aberto);
  const abertoRef = useRef(aberto);

  const idCampo = useId();
  const idErro = useId();
  const idCaps = useId();

  const erroExibido = erro ?? erroInterno;

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    abertoRef.current = aberto;

    if (!aberto) {
      setPin("");
      setVisivel(false);
      setCapsLigado(false);
      setErroInterno(null);
      setEnviando(false);
      emVoo.current = false;
      if (abertoAnteriorRef.current && idDoGatilho) {
        timer = setTimeout(() => {
          document.getElementById(idDoGatilho)?.focus();
        }, 0);
      }
    } else {
      timer = setTimeout(() => {
        campoRef.current?.focus();
      }, 0);
    }

    abertoAnteriorRef.current = aberto;

    return () => {
      if (timer) clearTimeout(timer);
    };
  }, [aberto, idDoGatilho]);

  useEffect(() => {
    if (aberto && erro) {
      campoRef.current?.focus();
    }
  }, [aberto, erro]);

  function fechar() {
    if (emVoo.current) return;
    setPin("");
    setVisivel(false);
    setCapsLigado(false);
    setErroInterno(null);
    setEnviando(false);
    aoCancelar();
  }

  function mudarPin(valor: string) {
    if (emVoo.current) return;
    setPin(valor);
    if (erroInterno) setErroInterno(null);
    aoLimparErro?.();
  }

  function lerCapsLock(e: KeyboardEvent<HTMLInputElement>) {
    setCapsLigado(e.getModifierState("CapsLock"));
  }

  function enviar(e: FormEvent) {
    e.preventDefault();
    if (emVoo.current || !pin) return;
    emVoo.current = true;
    setErroInterno(null);
    aoLimparErro?.();
    try {
      const res = aoConfirmar(pin);
      if (res instanceof Promise) {
        setEnviando(true);
        res
          .catch((falha: unknown) => {
            if (!abertoRef.current) return;
            const msg = mensagemDeErro(falha);
            setErroInterno(msg);
            setPin("");
            campoRef.current?.focus();
          })
          .finally(() => {
            emVoo.current = false;
            setEnviando(false);
          });
      } else {
        emVoo.current = false;
      }
    } catch (falha: unknown) {
      if (abertoRef.current) {
        const msg = mensagemDeErro(falha);
        setErroInterno(msg);
        setPin("");
        campoRef.current?.focus();
      }
      emVoo.current = false;
      setEnviando(false);
    }
  }

  const descritoPor = [erroExibido && idErro, capsLigado && idCaps].filter(Boolean).join(" ") || undefined;

  return (
    <Dialog open={aberto} onOpenChange={(abrir) => !abrir && fechar()}>
      <DialogContent showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>{titulo}</DialogTitle>
          <DialogDescription className="sr-only">
            {descricao}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={enviar} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor={idCampo}>PIN</Label>
            <div className="flex items-center gap-2">
              <Input
                ref={campoRef}
                id={idCampo}
                type={visivel ? "text" : "password"}
                autoComplete="off"
                spellCheck={false}
                value={pin}
                onChange={(e) => mudarPin(e.target.value)}
                onKeyDown={lerCapsLock}
                onKeyUp={lerCapsLock}
                onBlur={() => setCapsLigado(false)}
                readOnly={enviando}
                aria-busy={enviando || undefined}
                aria-invalid={erroExibido ? true : undefined}
                aria-describedby={descritoPor}
                className="flex-1"
              />
              <Button
                type="button"
                variant="outline"
                size="default"
                aria-controls={idCampo}
                onClick={() => setVisivel((v) => !v)}
              >
                {visivel ? "Ocultar" : "Mostrar"}
              </Button>
            </div>
            {capsLigado && (
              <p id={idCaps} role="status" className="flex items-center gap-1.5 text-xs text-warning">
                <ArrowBigUpDash className="size-3.5" aria-hidden="true" />
                Caps Lock ligado.
              </p>
            )}
            {erroExibido && (
              <p id={idErro} role="alert" className="text-xs text-negative">
                {erroExibido}
              </p>
            )}
          </div>

          <div className="flex items-center justify-end gap-3 pt-2">
            <Button
              type="button"
              variant="outline"
              onClick={fechar}
              aria-disabled={enviando || undefined}
            >
              Cancelar
            </Button>
            <Button
              type="submit"
              disabled={!pin}
              aria-disabled={enviando || undefined}
              aria-busy={enviando || undefined}
            >
              {enviando ? "Verificando…" : rotuloConfirmar}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
