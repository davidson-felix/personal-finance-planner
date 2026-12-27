import { useRef, useState, type FormEvent } from "react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useBackupStatus } from "@/hooks/useBackup";
import { useApagarCopiasClaras, useCopiasClaras } from "@/hooks/useProtecao";
import { comoErroDeProtecao } from "@/lib/tauri";
import type { ApagarCopiasClarasResultadoDto, GrupoCopiasDto, ProtecaoErro } from "@/types/protecao";
import { ErroNaLinha, type AcoesDeErro } from "./LinhaCamada";
import { BOTAO_DANGER, BOTAO_PRIMARIO, BOTAO_SECUNDARIO, formatarTamanho, useAgendarTimeoutFoco } from "./SecaoConfig";

const ID_CAMPO_PIN = "copias-claras-pin";

export interface ModalApagarCopiasClarasProps {
  aberto: boolean;
  /** `status.bancoCifrado.backupRecenteDisponivel`: sem backup cifrado testado, apagar deixaria a pessoa sem backup. */
  backupRecente: boolean;
  /** Botão que abriu o diálogo: recebe o foco de volta ao fechar. */
  idDoGatilho: string;
  acoes: Pick<AcoesDeErro, "definirPin" | "irParaBackupCifrado">;
  aoFechar: () => void;
}

const copias = (quantidade: number) => `${quantidade} ${quantidade === 1 ? "cópia" : "cópias"}`;

function LinhaDoTipo({ rotulo, grupo }: { rotulo: string; grupo?: GrupoCopiasDto }) {
  if (!grupo || grupo.quantidade === 0) return null;
  return (
    <li className="text-sm text-fg">
      {rotulo} · {copias(grupo.quantidade)} · {formatarTamanho(grupo.tamanhoBytes)}
    </li>
  );
}

/**
 * Apagar as cópias em claro de `backups/` (plano de cópias em claro, item 4). Mostra só contagens e tamanhos, nunca
 * caminho. Sem backup cifrado recente não existe botão de apagar, só o que resolve. O Rust refaz toda checagem na
 * hora de apagar; erro fica no diálogo até ser fechado (nunca em toast).
 */
export function ModalApagarCopiasClaras({ aberto, backupRecente, idDoGatilho, acoes, aoFechar }: ModalApagarCopiasClarasProps) {
  const lista = useCopiasClaras(aberto);
  const apagarCopias = useApagarCopiasClaras();
  // A cópia extra (OneDrive, pendrive) fica fora do apagamento; a tela só avisa, sem mostrar o caminho.
  const temPastaExtra = Boolean(useBackupStatus().data?.extra);
  const [pin, setPin] = useState("");
  const [erro, setErro] = useState<ProtecaoErro | null>(null);
  const [apagando, setApagando] = useState(false);
  const [feito, setFeito] = useState<ApagarCopiasClarasResultadoDto | null>(null);
  // Síncrono: o `isPending` só chega no render seguinte e não pega Enter duplo.
  const emVoo = useRef(false);
  const campo = useRef<HTMLInputElement>(null);
  const agendarPosFechamento = useAgendarTimeoutFoco();

  function limpar() {
    setPin("");
    setErro(null);
    setApagando(false);
    setFeito(null);
  }

  function fechar() {
    // Com o Rust apagando, fechar esconderia o resultado.
    if (emVoo.current) return;
    limpar();
    aoFechar();
    agendarPosFechamento(() => document.getElementById(idDoGatilho)?.focus());
  }

  // O botão que resolve fecha o diálogo e leva o foco ao lugar certo da seção.
  function resolverCom(acao: () => void) {
    if (emVoo.current) return;
    limpar();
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
    setApagando(true);
    apagarCopias
      .mutateAsync({ pin })
      .then((resultado) => setFeito(resultado))
      .catch((falha: unknown) => {
        setPin("");
        setErro(comoErroDeProtecao(falha));
        campo.current?.focus();
      })
      .finally(() => {
        emVoo.current = false;
        setApagando(false);
      });
  }

  const acoesDoErro: AcoesDeErro = {
    definirPin: () => resolverCom(acoes.definirPin),
    irParaBackupCifrado: () => resolverCom(acoes.irParaBackupCifrado),
    verificarPastas: () => {},
  };

  const avisoPastaExtra = temPastaExtra && (
    <p className="text-xs text-fg-muted">Sua pasta de cópia extra não é limpa por aqui. Apague as cópias antigas dela à mão.</p>
  );
  const total = lista.data?.totalArquivos ?? 0;
  const podeApagar = backupRecente && total > 0;

  return (
    <Dialog open={aberto} onOpenChange={(abrir) => !abrir && fechar()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Apagar cópias em claro</DialogTitle>
          <DialogDescription>Remove os backups sem cifra da pasta de backups. Os backups cifrados ficam.</DialogDescription>
        </DialogHeader>
        {feito ? (
          <div className="space-y-3">
            <p className="text-sm text-fg">
              {copias(feito.apagados)} {feito.apagados === 1 ? "apagada" : "apagadas"} · {formatarTamanho(feito.bytesLiberados)} liberados.
            </p>
            {feito.falhas > 0 && (
              <p className="text-sm text-warning">
                {copias(feito.falhas)} não {feito.falhas === 1 ? "saiu" : "saíram"} por inteiro. Feche outros programas e tente de novo.
              </p>
            )}
            <div className="flex justify-end">
              <button type="button" autoFocus onClick={fechar} className={BOTAO_PRIMARIO}>
                Fechar
              </button>
            </div>
          </div>
        ) : lista.isError ? (
          <div className="space-y-3">
            <ErroNaLinha erro={lista.error} acoes={acoesDoErro} aoFechar={fechar} />
            <div className="flex justify-end">
              <button type="button" onClick={fechar} className={BOTAO_SECUNDARIO}>
                Fechar
              </button>
            </div>
          </div>
        ) : !lista.data || lista.isFetching ? (
          <p role="status" aria-live="polite" className="text-sm text-fg-muted">
            Contando as cópias…
          </p>
        ) : total === 0 ? (
          <div className="space-y-3">
            <p className="text-sm text-fg">Nenhuma cópia em claro.</p>
            {avisoPastaExtra}
            <div className="flex justify-end">
              <button type="button" onClick={fechar} className={BOTAO_SECUNDARIO}>
                Fechar
              </button>
            </div>
          </div>
        ) : (
          <>
            <ul className="space-y-1">
              <LinhaDoTipo rotulo="Backups diários" grupo={lista.data.diarios} />
              <LinhaDoTipo rotulo="Antes de migrar" grupo={lista.data.preMigracao} />
              <LinhaDoTipo rotulo="Antes de restaurar" grupo={lista.data.preRestauracao} />
            </ul>
            <p className="text-sm font-medium text-fg">
              Total: {copias(lista.data.totalArquivos)} · {formatarTamanho(lista.data.totalBytes)}
            </p>
            <p className="text-xs text-fg-muted">
              Apagar tira o arquivo da pasta, mas o Windows ainda pode recuperá-lo do disco. A proteção do disco cobre isso.
            </p>
            {avisoPastaExtra}
            {podeApagar ? (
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
                    aria-describedby={erro ? "copias-claras-erro" : undefined}
                    value={pin}
                    onChange={(e) => setPin(e.target.value)}
                  />
                </div>
                {erro && (
                  <div id="copias-claras-erro">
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
                    {apagando ? "Apagando…" : ""}
                  </span>
                  <button type="button" aria-disabled={apagando || undefined} onClick={fechar} className={BOTAO_SECUNDARIO}>
                    Cancelar
                  </button>
                  <button
                    type="submit"
                    aria-disabled={apagando || undefined}
                    aria-busy={apagando || undefined}
                    className={BOTAO_DANGER}
                  >
                    Apagar {copias(total)}
                  </button>
                </div>
              </form>
            ) : (
              <div className="space-y-3">
                <p className="text-sm text-fg">Teste um backup cifrado antes. Sem ele, apagar deixaria você sem backup.</p>
                <div className="flex flex-wrap items-center justify-end gap-3">
                  <button type="button" onClick={acoesDoErro.irParaBackupCifrado} className={BOTAO_PRIMARIO}>
                    Ir para Backup cifrado
                  </button>
                  <button type="button" onClick={fechar} className={BOTAO_SECUNDARIO}>
                    Fechar
                  </button>
                </div>
              </div>
            )}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
