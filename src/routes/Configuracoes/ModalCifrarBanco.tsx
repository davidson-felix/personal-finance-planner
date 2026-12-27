import { useRef, useState, type FormEvent } from "react";
import { Check, X } from "lucide-react";
import { cn } from "cn";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useCifrarBanco } from "@/hooks/useProtecao";
import { dia, VALIDADE_TESTE_DIAS } from "@/lib/protecao";
import { comoErroDeProtecao } from "@/lib/tauri";
import type { ProtecaoErro } from "@/types/protecao";
import { ErroNaLinha, type AcoesDeErro } from "./LinhaCamada";
import { BOTAO_PRIMARIO, BOTAO_SECUNDARIO, useAgendarTimeoutFoco } from "./SecaoConfig";

const ID_CAMPO_PIN = "banco-cifrado-pin";

export interface ModalCifrarBancoProps {
  aberto: boolean;
  /** `status.bancoCifrado.backupRecenteDisponivel`. */
  backupRecente: boolean;
  /** Dia do último teste de restauração, para a lista dizer «testado em dd/mm». */
  backupTestadoEm: string | null;
  temPin: boolean;
  /** Botão que abriu o diálogo: recebe o foco de volta ao fechar. */
  idDoGatilho: string;
  acoes: Pick<AcoesDeErro, "definirPin" | "irParaBackupCifrado">;
  aoFechar: () => void;
}

function PreRequisito({ cumprido, children }: { cumprido: boolean; children: string }) {
  const Icone = cumprido ? Check : X;
  return (
    <li className="flex items-center gap-2 text-sm text-fg">
      <Icone aria-hidden="true" className={cn("size-4 shrink-0", cumprido ? "text-positive" : "text-negative")} />
      <span>{children}</span>
      <span className="sr-only">{cumprido ? "(ok)" : "(falta)"}</span>
    </li>
  );
}

/**
 * Cifrar o banco (P8 §5.3). Falta pré-requisito: não existe botão de cifrar, só o que resolve. Com tudo pronto
 * o Rust cifra e reinicia o app; a resposta pode nunca chegar, então «Reiniciando…» não espera por ela.
 * Erro fica no diálogo até ser fechado (nunca em toast).
 */
export function ModalCifrarBanco({ aberto, backupRecente, backupTestadoEm, temPin, idDoGatilho, acoes, aoFechar }: ModalCifrarBancoProps) {
  const cifrar = useCifrarBanco();
  const [pin, setPin] = useState("");
  const [erro, setErro] = useState<ProtecaoErro | null>(null);
  const [reiniciando, setReiniciando] = useState(false);
  // Síncrono: o `isPending` só chega no render seguinte e não pega Enter duplo.
  const emVoo = useRef(false);
  const campo = useRef<HTMLInputElement>(null);
  const agendarPosFechamento = useAgendarTimeoutFoco();
  const pronto = backupRecente && temPin;

  function fechar() {
    // Com o Rust trabalhando o app reinicia sozinho; fechar agora esconderia o resultado.
    if (emVoo.current) return;
    setPin("");
    setErro(null);
    setReiniciando(false);
    aoFechar();
    agendarPosFechamento(() => document.getElementById(idDoGatilho)?.focus());
  }

  // O botão que resolve fecha o diálogo e leva o foco ao lugar certo da seção.
  function resolverCom(acao: () => void) {
    if (emVoo.current) return;
    setPin("");
    setErro(null);
    aoFechar();
    agendarPosFechamento(acao, false);
  }

  function enviar(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault();
    if (emVoo.current) return;
    if (!pin) {
      campo.current?.focus();
      return;
    }
    emVoo.current = true;
    setErro(null);
    setReiniciando(true);
    cifrar
      .mutateAsync({ pin })
      .catch((falha: unknown) => {
        emVoo.current = false;
        setReiniciando(false);
        setPin("");
        setErro(comoErroDeProtecao(falha));
        campo.current?.focus();
      })
      .finally(() => {
        emVoo.current = false;
      });
  }

  const acoesDoErro: AcoesDeErro = {
    definirPin: () => resolverCom(acoes.definirPin),
    irParaBackupCifrado: () => resolverCom(acoes.irParaBackupCifrado),
    verificarPastas: () => {},
  };

  return (
    <Dialog open={aberto} onOpenChange={(abrir) => !abrir && fechar()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Cifrar o banco</DialogTitle>
          <DialogDescription>
            O app fecha e abre de novo. Leva alguns segundos. O banco atual fica guardado na pasta de restauração.
          </DialogDescription>
        </DialogHeader>
        <ul className="space-y-1.5">
          <PreRequisito cumprido={backupRecente}>
            {backupRecente && backupTestadoEm
              ? `Backup cifrado testado em ${dia(backupTestadoEm)}`
              : `Backup cifrado testado nos últimos ${VALIDADE_TESTE_DIAS} dias`}
          </PreRequisito>
          <PreRequisito cumprido={temPin}>PIN configurado</PreRequisito>
        </ul>
        {pronto ? (
          <form onSubmit={enviar} className="space-y-3">
            <div className="space-y-1">
              <Label htmlFor={ID_CAMPO_PIN}>PIN</Label>
              <Input
                ref={campo}
                id={ID_CAMPO_PIN}
                type="password"
                inputMode="numeric"
                autoComplete="off"
                autoFocus
                aria-invalid={erro ? "true" : undefined}
                aria-describedby={erro ? "banco-cifrado-erro" : undefined}
                value={pin}
                onChange={(e) => setPin(e.target.value)}
              />
            </div>
            {erro && (
              <div id="banco-cifrado-erro">
                <ErroNaLinha
                  erro={erro}
                  acoes={acoesDoErro}
                  aoFechar={() => {
                    setErro(null);
                    campo.current?.focus();
                  }}
                />
              </div>
            )}
            <div className="flex flex-wrap items-center justify-end gap-3">
              <span role="status" aria-live="polite" className="text-xs text-fg-muted">
                {reiniciando ? "Reiniciando…" : ""}
              </span>
              <button type="button" aria-disabled={reiniciando || undefined} onClick={fechar} className={BOTAO_SECUNDARIO}>
                Cancelar
              </button>
              <button
                type="submit"
                aria-disabled={reiniciando || undefined}
                aria-busy={reiniciando || undefined}
                className={BOTAO_PRIMARIO}
              >
                Cifrar e reiniciar
              </button>
            </div>
          </form>
        ) : (
          <div className="flex flex-wrap items-center justify-end gap-3">
            {!backupRecente && (
              <button
                type="button"
                onClick={acoesDoErro.irParaBackupCifrado}
                className={!temPin ? BOTAO_SECUNDARIO : BOTAO_PRIMARIO}
              >
                Ir para Backup cifrado
              </button>
            )}
            {!temPin && (
              <button type="button" onClick={acoesDoErro.definirPin} className={BOTAO_PRIMARIO}>
                Definir PIN
              </button>
            )}
            <button type="button" onClick={fechar} className={BOTAO_SECUNDARIO}>
              Fechar
            </button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
