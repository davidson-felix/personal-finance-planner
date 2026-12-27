import { useRef, useState, type ReactNode } from "react";
import { TriangleAlert } from "lucide-react";
import { cn } from "cn";
import { Switch } from "@/components/ui/switch";
import { useTravaDeEnvio } from "@/hooks/useAcaoInline";
import type { CamadaProtecaoId, ProtecaoErro } from "@/types/protecao";
import { PinInline } from "./PinInline";
import {
  BOTAO_SECUNDARIO,
  CLASSE_SELECT_CONTAINER,
  CLASSE_SWITCH_CONTAINER,
  isolarCtrlZ,
} from "./SecaoConfig";

export const idInterruptor = (camada: CamadaProtecaoId) => `protecao-sw-${camada}`;

/** Botão que resolve o erro na própria linha (P8 §6.3). */
export interface AcoesDeErro {
  definirPin: () => void;
  irParaBackupCifrado: () => void;
  verificarPastas: () => void;
}

const BOTAO_DO_ERRO: Partial<Record<ProtecaoErro["codigo"], { rotulo: string; acao: keyof AcoesDeErro }>> = {
  PIN_NAO_CONFIGURADO: { rotulo: "Definir PIN", acao: "definirPin" },
  SEM_BACKUP_RECENTE: { rotulo: "Ir para Backup cifrado", acao: "irParaBackupCifrado" },
  PASTA_SINCRONIZADA_ALERTA: { rotulo: "Verificar agora", acao: "verificarPastas" },
};

/**
 * Erro fica na linha até ser fechado (AGENTS: «erro fica até ser fechado»), não em toast de 4 s.
 * `OPERACAO_EM_ANDAMENTO` não é falha: aviso neutro, sem `role="alert"` nem cor de erro.
 */
export function ErroNaLinha({
  erro,
  acoes,
  aoFechar,
  id,
}: {
  erro: ProtecaoErro;
  acoes: AcoesDeErro;
  aoFechar: () => void;
  id?: string;
}) {
  const neutro = erro.codigo === "OPERACAO_EM_ANDAMENTO";
  const botao = BOTAO_DO_ERRO[erro.codigo];
  return (
    <div
      className={cn("flex flex-wrap items-center gap-x-3 gap-y-1 text-xs", neutro ? "text-fg-muted" : "text-negative")}
    >
      {!neutro && <TriangleAlert aria-hidden="true" className="size-3.5 shrink-0" />}
      <span id={id} role={neutro ? "status" : "alert"} className="min-w-0 flex-1 basis-56">
        {erro.mensagem}
      </span>
      {botao && (
        <button type="button" onClick={acoes[botao.acao]} className={BOTAO_SECUNDARIO}>
          {botao.rotulo}
        </button>
      )}
      <button type="button" onClick={aoFechar} className={BOTAO_SECUNDARIO}>
        Fechar
      </button>
    </div>
  );
}

export interface LinhaCamadaProps {
  camada: CamadaProtecaoId;
  rotulo: string;
  descricao: string;
  ligada: boolean;
  /** Palavra de estado ao lado do interruptor: nenhum estado vive só na cor. */
  estado: string;
  alerta?: boolean;
  /** Motivo visível de o interruptor estar inerte (nunca só `opacity`). */
  motivoInerte?: ReactNode;
  acoes: AcoesDeErro;
  /** Liga ou desliga; rejeita com `ProtecaoErro`. O PIN só vai ao desligar. */
  aoAlternar: (ativar: boolean, pin?: string) => Promise<void>;
  /** Opções finas: só aparecem com a camada ligada. */
  children?: ReactNode;
  /** Conteúdo extra abaixo do estado (ex.: caminhos afetados), sempre visível. */
  detalhe?: ReactNode;
}

export function LinhaCamada({
  camada,
  rotulo,
  descricao,
  ligada,
  estado,
  alerta = false,
  motivoInerte,
  acoes,
  aoAlternar,
  children,
  detalhe,
}: LinhaCamadaProps) {
  const [pedindoPin, setPedindoPin] = useState(false);
  const [conferindo, setConferindo] = useState(false);
  const [erro, setErro] = useState<ProtecaoErro | null>(null);
  const emVooRef = useRef(false);
  const travar = useTravaDeEnvio();
  const idSwitch = idInterruptor(camada);
  const idPin = `protecao-pin-${camada}`;
  const idErroPin = `${idPin}-erro`;

  function devolverFoco() {
    document.getElementById(idSwitch)?.focus();
  }

  async function executar(ativar: boolean, pin?: string) {
    emVooRef.current = true;
    setErro(null);
    setConferindo(true);
    try {
      await aoAlternar(ativar, pin);
      setPedindoPin(false);
      if (!ativar) devolverFoco();
    } catch (falha) {
      setErro(falha as ProtecaoErro);
      throw falha;
    } finally {
      emVooRef.current = false;
      setConferindo(false);
    }
  }

  function aoTrocar(proximo: boolean) {
    if (emVooRef.current || conferindo) return;
    if (!proximo) {
      setErro(null);
      setPedindoPin(true);
      return;
    }
    travar((liberar) => {
      executar(true)
        .catch(() => {})
        .finally(liberar);
    });
  }

  function cancelarPin() {
    if (emVooRef.current || conferindo) return;
    setPedindoPin(false);
    setErro(null);
    devolverFoco();
  }

  return (
    <div
      className={cn(
        "row flex flex-wrap items-center gap-4 py-3 border-t border-border first:border-t-0",
        CLASSE_SWITCH_CONTAINER,
        CLASSE_SELECT_CONTAINER,
      )}
    >
      <div className="rt min-w-0 flex-1">
        <label htmlFor={idSwitch} className="rl flex cursor-pointer select-none flex-wrap items-center gap-2 font-bold text-fg">
          {rotulo}
        </label>
        <div className="rd mt-0.5 text-[0.86rem] text-fg-muted">{descricao}</div>
      </div>
      <div className="rc flex max-w-full shrink-0 items-center gap-2">
        <span className={cn("flex items-center gap-1.5 text-xs", alerta ? "text-warning" : "text-fg-muted")}>
          {alerta && <TriangleAlert aria-hidden="true" className="size-3.5 shrink-0" />}
          {estado}
        </span>
        <Switch
          id={idSwitch}
          aria-label={rotulo}
          checked={ligada}
          onCheckedChange={aoTrocar}
          disabled={Boolean(motivoInerte)}
          pendente={conferindo}
        />
      </div>
      {motivoInerte && <div className="basis-full text-xs text-fg-muted">{motivoInerte}</div>}
      {detalhe && <div className="basis-full">{detalhe}</div>}
      {ligada && children && <div className="basis-full">{children}</div>}
      {pedindoPin && (
        <div className="basis-full" onKeyDown={isolarCtrlZ}>
          <PinInline
            id={idPin}
            idErro={erro ? idErroPin : undefined}
            conferindo={conferindo}
            aoConfirmar={(pin) => executar(false, pin)}
            aoCancelar={cancelarPin}
          />
        </div>
      )}
      {erro && (
        <div className="basis-full">
          <ErroNaLinha
            id={pedindoPin ? idErroPin : undefined}
            erro={erro}
            acoes={acoes}
            aoFechar={() => {
              setErro(null);
              if (pedindoPin) document.getElementById(idPin)?.focus();
              else devolverFoco();
            }}
          />
        </div>
      )}
    </div>
  );
}
