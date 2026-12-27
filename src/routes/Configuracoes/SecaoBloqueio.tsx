import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { useTravaDeEnvio, useVoltarFoco } from "@/hooks/useAcaoInline";
import {
  useOpcoesSeguranca,
  useRecuperacaoDesativar,
  useRecuperacaoGerar,
  useSegurancaDefinir,
  useSegurancaDesativar,
  useSegurancaRead,
} from "@/hooks/useSeguranca";
import { useLimpezaAreaTransferencia } from "@/hooks/useLimpezaAreaTransferencia";
import { marcarBloqueado, marcarDesbloqueado } from "@/lib/trava";
import { mensagemDeErro } from "@/lib/erros";
import { avisarErro, avisarGravado } from "@/lib/feedback";
import { ChaveDeRecuperacao } from "@/routes/Bloqueio/ChaveDeRecuperacao";
import { PinInline } from "./PinInline";
import { SECAO_BLOQUEIO } from "./ancoras";
import {
  aoTeclarInline,
  avisarFalhaPreferencia,
  avisarPreferencia,
  BOTAO_PRIMARIO,
  BOTAO_SECUNDARIO,
  CampoTexto,
  CartaoConfig,
  FalhaLeitura,
  focarSecao,
  focarSeNinguemMoveu,
  isolarCtrlZ,
  lembrarFoco,
  LinhaConfig,
} from "./SecaoConfig";

const TAMANHO_MINIMO_SENHA = 4;

function useAgendarFoco() {
  const rafRef = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    },
    [],
  );
  return useCallback((focar: () => void, origemExplicita?: Element | null) => {
    if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    const origem = origemExplicita === undefined ? lembrarFoco() : origemExplicita;
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = null;
      focarSeNinguemMoveu(origem, focar);
    });
  }, []);
}

export interface SecaoBloqueioProps {
  parte: "basico" | "exportar" | "clipboard" | "recuperacao" | "limite";
}

export function SecaoBloqueio({ parte }: SecaoBloqueioProps) {
  const { data: seguranca, isPending, isError, refetch } = useSegurancaRead();
  const [chaveExibida, setChaveExibida] = useState<string | null>(null);
  const agendarFoco = useAgendarFoco();

  function concluirChave() {
    const origem = lembrarFoco();
    setChaveExibida(null);
    agendarFoco(() => {
      const botao = document.getElementById("bloqueio-gerar-chave");
      if (botao) {
        botao.focus();
        return;
      }
      focarSecao(SECAO_BLOQUEIO);
    }, origem);
  }

  const dialogoChave = (
    <Dialog open={Boolean(chaveExibida)} modal={true} disablePointerDismissal={true}>
      <DialogContent
        showCloseButton={false}
        className="w-auto border border-border bg-surface p-6 shadow-xl sm:max-w-md"
      >
        <DialogTitle className="sr-only">Janela da chave de recuperação</DialogTitle>
        <DialogDescription className="sr-only">
          Exibição da chave de recuperação do PIN.
        </DialogDescription>
        {chaveExibida && (
          <ChaveDeRecuperacao
            chave={chaveExibida}
            aoConcluir={concluirChave}
          />
        )}
      </DialogContent>
    </Dialog>
  );

  if (parte === "basico") {
    if (isPending) {
      return (
        <div className="row flex flex-wrap items-center gap-4 py-3 border-t border-border first:border-t-0">
          <p role="status" className="text-xs text-fg-muted">Carregando…</p>
        </div>
      );
    }
    if (isError) {
      return (
        <div className="row flex flex-wrap items-center gap-4 py-3 border-t border-border first:border-t-0">
          <FalhaLeitura aoTentarDeNovo={() => void refetch()} />
        </div>
      );
    }
    return (
      <>
        {seguranca?.ativo ? (
          <BloqueioAtivo />
        ) : (
          <FormAtivarBloqueio aoChaveGerada={setChaveExibida} />
        )}
        {dialogoChave}
      </>
    );
  }

  const pinAtivo = Boolean(seguranca?.ativo);

  if (parte === "exportar") {
    if (isPending) return <LinhaConfig rotulo="Pedir PIN ao exportar" detalhe="Antes de gerar CSV ou backup."><span role="status" className="text-xs text-fg-muted">Carregando…</span></LinhaConfig>;
    if (isError) return <LinhaConfig rotulo="Pedir PIN ao exportar" detalhe="Antes de gerar CSV ou backup." falhouLeitura aoTentarDeNovo={() => void refetch()} />;
    return <LinhaExportarPedePin exportarPedePin={seguranca?.exportarPedePin ?? true} pinAtivo={pinAtivo} />;
  }

  if (parte === "clipboard") {
    return <LinhaLimpezaAreaTransferencia />;
  }

  if (parte === "recuperacao") {
    if (isPending) return <LinhaConfig rotulo="Chave de recuperação" detalhe="Sem ela, um PIN esquecido não tem volta."><span role="status" className="text-xs text-fg-muted">Carregando…</span></LinhaConfig>;
    if (isError) return <LinhaConfig rotulo="Chave de recuperação" detalhe="Sem ela, um PIN esquecido não tem volta." falhouLeitura aoTentarDeNovo={() => void refetch()} />;
    return (
      <>
        <LinhaRecuperacao
          recuperacaoAtiva={seguranca?.recuperacaoAtiva ?? false}
          pinAtivo={pinAtivo}
          aoExibirChave={setChaveExibida}
        />
        {dialogoChave}
      </>
    );
  }

  if (isPending) return <LinhaConfig rotulo="Limitar tentativas de PIN" detalhe="5 erros travam o PIN por 30 s, dobrando até 15 min. Nada é apagado."><span role="status" className="text-xs text-fg-muted">Carregando…</span></LinhaConfig>;
  if (isError) return <LinhaConfig rotulo="Limitar tentativas de PIN" detalhe="5 erros travam o PIN por 30 s, dobrando até 15 min. Nada é apagado." falhouLeitura aoTentarDeNovo={() => void refetch()} />;
  return <LinhaLimiteTentativas limiteAtivo={seguranca?.limiteAtivo ?? true} pinAtivo={pinAtivo} />;
}

export function LinhaLimpezaAreaTransferencia() {
  const { ativo, isPending, isError, refetch, mutacao } = useLimpezaAreaTransferencia();
  const travar = useTravaDeEnvio();
  const idSwitch = "bloqueio-limpar-area-transferencia";
  const rotulo = "Limpar o que copiei após 30 s";
  const detalhe = "Apaga a área de transferência depois de copiar um valor.";

  function aoTrocar(proximo: boolean) {
    travar((liberar) => {
      mutacao
        .mutateAsync(proximo)
        .then(() => avisarPreferencia(rotulo, proximo))
        .catch(avisarFalhaPreferencia)
        .finally(() => {
          mutacao.reset?.();
          liberar();
        });
    });
  }

  return (
    <LinhaConfig
      rotulo={rotulo}
      detalhe={detalhe}
      htmlFor={idSwitch}
      falhouLeitura={isError}
      aoTentarDeNovo={() => void refetch()}
    >
      <div className="flex max-w-full shrink-0 items-center gap-3">
        <span className="text-xs text-fg-muted">{ativo ? "Ligado" : "Desligado"}</span>
        <Switch
          id={idSwitch}
          aria-label={rotulo}
          checked={ativo}
          onCheckedChange={aoTrocar}
          carregando={isPending}
          pendente={mutacao.isPending}
          disabled={isError}
        />
      </div>
    </LinhaConfig>
  );
}

/**
 * Desativar pede a senha atual — o backend recusa sem ela.
 * `mutateAsync`: ao desativar, esta linha desmonta quando a leitura volta, e o
 * callback do `mutate` (toast, `marcarBloqueado`) se perderia junto.
 */
export function BloqueioAtivo() {
  const desativar = useSegurancaDesativar();
  const travar = useTravaDeEnvio();
  const campo = useRef<HTMLInputElement>(null);
  const emVooRef = useRef(false);
  const [senhaAtual, setSenhaAtual] = useState("");
  const [erro, setErro] = useState(false);
  const [enviando, setEnviando] = useState(false);
  const ocupado = enviando || desativar.isPending;

  function desativarBloqueio(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault();
    if (emVooRef.current || !senhaAtual) return;
    const origem = lembrarFoco();
    travar((liberar) => {
      emVooRef.current = true;
      setErro(false);
      setEnviando(true);
      desativar
        .mutateAsync(senhaAtual)
        .then(() => {
          marcarBloqueado();
          setSenhaAtual("");
          avisarGravado("Bloqueio desativado.");
          focarSeNinguemMoveu(origem, () => focarSecao(SECAO_BLOQUEIO));
        })
        .catch((falha: unknown) => {
          setSenhaAtual("");
          setErro(true);
          avisarErro(`Não foi possível desativar o bloqueio: ${mensagemDeErro(falha)}`);
          campo.current?.focus();
        })
        .finally(() => {
          emVooRef.current = false;
          setEnviando(false);
          desativar.reset();
          liberar();
        });
    });
  }

  return (
    <LinhaConfig
      rotulo="Pedir PIN ao abrir"
      detalhe="O app abre trancado até você digitar o PIN."
      htmlFor="bloqueio-senha-atual"
    >
      <form onSubmit={desativarBloqueio} className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-fg-muted">Bloqueio ativo</span>
        <Input
          ref={campo}
          id="bloqueio-senha-atual"
          type="password"
          autoComplete="current-password"
          placeholder="Senha atual"
          value={senhaAtual}
          aria-invalid={erro || undefined}
          onChange={(e) => {
            setSenhaAtual(e.target.value);
            if (erro) setErro(false);
          }}
          onKeyDown={(e) => {
            if (e.key !== "Escape") return;
            if (
              e.defaultPrevented ||
              e.repeat ||
              e.nativeEvent.isComposing ||
              e.keyCode === 229 ||
              e.ctrlKey ||
              e.altKey ||
              e.metaKey
            ) {
              return;
            }
            if (ocupado || emVooRef.current) return;
            if (senhaAtual || erro) {
              e.preventDefault();
              e.stopPropagation();
              setSenhaAtual("");
              setErro(false);
            }
          }}
          className="w-full sm:w-36"
        />
        <button
          type="submit"
          disabled={!senhaAtual}
          aria-disabled={ocupado || undefined}
          aria-busy={ocupado || undefined}
          className={BOTAO_SECUNDARIO}
        >
          {ocupado ? "Desativando…" : "Desativar"}
        </button>
      </form>
    </LinhaConfig>
  );
}

export function LinhaLimiteTentativas({
  limiteAtivo,
  pinAtivo = true,
}: {
  limiteAtivo: boolean;
  pinAtivo?: boolean;
}) {
  const opcoes = useOpcoesSeguranca();
  const travar = useTravaDeEnvio();
  const agendarFoco = useAgendarFoco();
  const emVooRef = useRef(false);
  const [pedindoPin, setPedindoPin] = useState(false);
  const [conferindo, setConferindo] = useState(false);
  const idSwitch = "bloqueio-limite-tentativas";
  const rotulo = "Limitar tentativas de PIN";

  function aoTrocar(proximo: boolean) {
    if (!pinAtivo || emVooRef.current || conferindo) return;
    if (!proximo) {
      setPedindoPin(true);
      return;
    }
    travar((liberar) => {
      opcoes
        .mutateAsync({ limiteAtivo: true })
        .then(() => avisarPreferencia(rotulo, true))
        .catch(avisarFalhaPreferencia)
        .finally(() => {
          opcoes.reset();
          liberar();
        });
    });
  }

  async function desativar(pin: string) {
    if (emVooRef.current) return;
    const origem = lembrarFoco();
    emVooRef.current = true;
    setConferindo(true);
    try {
      await opcoes.mutateAsync({ limiteAtivo: false, senhaAtual: pin });
      setPedindoPin(false);
      avisarPreferencia(rotulo, false);
      agendarFoco(() => document.getElementById(idSwitch)?.focus(), origem);
    } catch (falha) {
      avisarFalhaPreferencia(falha);
      throw falha;
    } finally {
      opcoes.reset();
      emVooRef.current = false;
      setConferindo(false);
    }
  }

  return (
    <LinhaConfig
      rotulo={rotulo}
      detalhe="5 erros travam o PIN por 30 s, dobrando até 15 min. Nada é apagado."
      htmlFor={idSwitch}
    >
      <div className="flex max-w-full shrink-0 items-center gap-3">
        <span className="text-xs text-fg-muted">{limiteAtivo ? "Ligado" : "Desligado"}</span>
        <Switch
          id={idSwitch}
          aria-label={rotulo}
          checked={limiteAtivo}
          onCheckedChange={aoTrocar}
          disabled={!pinAtivo}
          pendente={opcoes.isPending || conferindo}
        />
      </div>
      {!pinAtivo && <div className="basis-full text-xs text-fg-muted">Ative o PIN para configurar</div>}
      {pinAtivo && pedindoPin && (
        <div className="basis-full" onKeyDown={isolarCtrlZ}>
          <PinInline
            id="bloqueio-pin-limite"
            conferindo={conferindo}
            aoConfirmar={desativar}
            aoCancelar={() => {
              if (emVooRef.current || conferindo) return;
              const origem = lembrarFoco();
              setPedindoPin(false);
              agendarFoco(() => document.getElementById(idSwitch)?.focus(), origem);
            }}
          />
        </div>
      )}
    </LinhaConfig>
  );
}

export function LinhaExportarPedePin({
  exportarPedePin,
  pinAtivo = true,
}: {
  exportarPedePin: boolean;
  pinAtivo?: boolean;
}) {
  const opcoes = useOpcoesSeguranca();
  const travar = useTravaDeEnvio();
  const agendarFoco = useAgendarFoco();
  const emVooRef = useRef(false);
  const [pedindoPin, setPedindoPin] = useState(false);
  const [conferindo, setConferindo] = useState(false);
  const idSwitch = "bloqueio-exportar-pin";

  function aoTrocar(proximo: boolean) {
    if (!pinAtivo || emVooRef.current || conferindo) return;
    if (!proximo) {
      setPedindoPin(true);
      return;
    }
    travar((liberar) => {
      opcoes
        .mutateAsync({ exportarPedePin: true })
        .then(() => avisarPreferencia("Pedir PIN ao exportar", true))
        .catch(avisarFalhaPreferencia)
        .finally(() => {
          opcoes.reset();
          liberar();
        });
    });
  }

  async function desativar(pin: string) {
    if (emVooRef.current) return;
    const origem = lembrarFoco();
    emVooRef.current = true;
    setConferindo(true);
    try {
      await opcoes.mutateAsync({ exportarPedePin: false, senhaAtual: pin });
      setPedindoPin(false);
      avisarPreferencia("Pedir PIN ao exportar", false);
      agendarFoco(() => document.getElementById(idSwitch)?.focus(), origem);
    } catch (falha) {
      avisarFalhaPreferencia(falha);
      throw falha;
    } finally {
      opcoes.reset();
      emVooRef.current = false;
      setConferindo(false);
    }
  }

  return (
    <LinhaConfig
      rotulo="Pedir PIN ao exportar"
      detalhe="Antes de gerar CSV ou backup."
      htmlFor={idSwitch}
    >
      <div className="flex max-w-full shrink-0 items-center gap-3">
        <span className="text-xs text-fg-muted">{exportarPedePin ? "Ligado" : "Desligado"}</span>
        <Switch
          id={idSwitch}
          aria-label="Pedir PIN ao exportar"
          checked={exportarPedePin}
          onCheckedChange={aoTrocar}
          disabled={!pinAtivo}
          pendente={opcoes.isPending || conferindo}
        />
      </div>
      {!pinAtivo && <div className="basis-full text-xs text-fg-muted">Ative o PIN para configurar</div>}
      {pinAtivo && pedindoPin && (
        <div className="basis-full" onKeyDown={isolarCtrlZ}>
          <PinInline
            id="bloqueio-pin-exportar"
            conferindo={conferindo}
            aoConfirmar={desativar}
            aoCancelar={() => {
              if (emVooRef.current || conferindo) return;
              const origem = lembrarFoco();
              setPedindoPin(false);
              agendarFoco(() => document.getElementById(idSwitch)?.focus(), origem);
            }}
          />
        </div>
      )}
    </LinhaConfig>
  );
}

export function LinhaRecuperacao({
  recuperacaoAtiva,
  pinAtivo = true,
  aoExibirChave,
}: {
  recuperacaoAtiva: boolean;
  pinAtivo?: boolean;
  aoExibirChave: (chave: string) => void;
}) {
  const gerarRecuperacao = useRecuperacaoGerar();
  const desativarRecuperacao = useRecuperacaoDesativar();
  const agendarFoco = useAgendarFoco();
  const emVooRef = useRef(false);
  const ultimoGatilhoRef = useRef<string | null>(null);
  const [pedindoPinGerar, setPedindoPinGerar] = useState(false);
  const [confirmandoDesligar, setConfirmandoDesligar] = useState(false);
  const [pedindoPinDesligar, setPedindoPinDesligar] = useState(false);
  const [conferindo, setConferindo] = useState(false);

  async function confirmarGerar(pin: string) {
    if (emVooRef.current) return;
    emVooRef.current = true;
    setConferindo(true);
    try {
      const novaChave = await gerarRecuperacao.mutateAsync(pin);
      setPedindoPinGerar(false);
      aoExibirChave(novaChave);
    } catch (falha) {
      avisarErro(`Não foi possível gerar a chave: ${mensagemDeErro(falha)}`);
      throw falha;
    } finally {
      gerarRecuperacao.reset();
      emVooRef.current = false;
      setConferindo(false);
    }
  }

  async function confirmarDesligar(pin: string) {
    if (emVooRef.current) return;
    const origem = lembrarFoco();
    emVooRef.current = true;
    setConferindo(true);
    try {
      await desativarRecuperacao.mutateAsync(pin);
      setPedindoPinDesligar(false);
      setConfirmandoDesligar(false);
      avisarGravado("Recuperação do PIN desativada.");
      agendarFoco(() => {
        const botao = document.getElementById("bloqueio-gerar-chave");
        if (botao) botao.focus();
        else focarSecao(SECAO_BLOQUEIO);
      }, origem);
    } catch (falha) {
      avisarErro(`Não foi possível desativar a recuperação: ${mensagemDeErro(falha)}`);
      throw falha;
    } finally {
      desativarRecuperacao.reset();
      emVooRef.current = false;
      setConferindo(false);
    }
  }

  function fecharInline() {
    setPedindoPinGerar(false);
    setConfirmandoDesligar(false);
    setPedindoPinDesligar(false);
  }

  function cancelarTudo() {
    if (emVooRef.current || conferindo) return;
    const origem = lembrarFoco();
    fecharInline();
    if (ultimoGatilhoRef.current) {
      const id = ultimoGatilhoRef.current;
      agendarFoco(() => document.getElementById(id)?.focus(), origem);
    }
  }

  return (
    <LinhaConfig
      rotulo="Chave de recuperação"
      detalhe="Sem ela, um PIN esquecido não tem volta."
      emLinhaPropria={recuperacaoAtiva}
    >
      <div className="flex max-w-full shrink-0 flex-wrap items-center gap-2">
        <span className="text-xs text-fg-muted">
          {recuperacaoAtiva ? "Ligada" : "Desligada"}
        </span>
        <button
          id="bloqueio-gerar-chave"
          type="button"
          disabled={!pinAtivo}
          aria-expanded={pinAtivo && pedindoPinGerar}
          aria-disabled={conferindo || undefined}
          aria-busy={conferindo || undefined}
          onClick={() => {
            if (!pinAtivo || emVooRef.current || conferindo) return;
            fecharInline();
            ultimoGatilhoRef.current = "bloqueio-gerar-chave";
            setPedindoPinGerar(true);
          }}
          className={BOTAO_SECUNDARIO}
        >
          Gerar chave nova
        </button>
        {recuperacaoAtiva && (
          <button
            id="bloqueio-desligar-chave"
            type="button"
            disabled={!pinAtivo}
            aria-expanded={pinAtivo && (confirmandoDesligar || pedindoPinDesligar)}
            aria-disabled={conferindo || undefined}
            aria-busy={conferindo || undefined}
            onClick={() => {
              if (!pinAtivo || emVooRef.current || conferindo) return;
              fecharInline();
              ultimoGatilhoRef.current = "bloqueio-desligar-chave";
              setConfirmandoDesligar(true);
            }}
            className={BOTAO_SECUNDARIO}
          >
            Desligar recuperação
          </button>
        )}
      </div>

      {!pinAtivo && <div className="basis-full text-xs text-fg-muted">Ative o PIN para configurar</div>}

      {pinAtivo && pedindoPinGerar && (
        <div className="basis-full" onKeyDown={isolarCtrlZ}>
          <PinInline
            id="bloqueio-pin-gerar-chave"
            rotulo="PIN atual"
            rotuloBotao="Gerar"
            conferindo={conferindo}
            aoConfirmar={confirmarGerar}
            aoCancelar={cancelarTudo}
          />
        </div>
      )}

      {pinAtivo && confirmandoDesligar && (
        <div
          role="group"
          aria-label="Confirmar desligamento da recuperação"
          onKeyDown={aoTeclarInline(cancelarTudo)}
          className="flex basis-full flex-col gap-2 rounded-lg border border-warning/30 bg-surface p-3 text-xs"
        >
          <p className="text-warning">Sem a chave, um PIN esquecido não tem volta.</p>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => {
                setConfirmandoDesligar(false);
                setPedindoPinDesligar(true);
              }}
              className={BOTAO_SECUNDARIO}
            >
              Confirmar
            </button>
            <button autoFocus type="button" onClick={cancelarTudo} className={BOTAO_SECUNDARIO}>
              Cancelar
            </button>
          </div>
        </div>
      )}

      {pinAtivo && pedindoPinDesligar && (
        <div
          className="flex basis-full flex-col gap-2 rounded-lg border border-warning/30 bg-surface p-3"
          onKeyDown={isolarCtrlZ}
        >
          <p className="text-xs text-warning">Sem a chave, um PIN esquecido não tem volta.</p>
          <PinInline
            id="bloqueio-pin-desligar-recuperacao"
            rotulo="PIN para desligar"
            rotuloBotao="Desligar"
            conferindo={conferindo}
            aoConfirmar={confirmarDesligar}
            aoCancelar={cancelarTudo}
          />
        </div>
      )}
    </LinhaConfig>
  );
}

interface ErroValidacao {
  campo: "bloqueio-senha" | "bloqueio-confirmar";
  mensagem: string;
}

interface FormAtivarBloqueioProps {
  aoChaveGerada?: (chave: string) => void;
}

export function FormAtivarBloqueio({ aoChaveGerada }: FormAtivarBloqueioProps) {
  const definir = useSegurancaDefinir();
  const gerarRecuperacao = useRecuperacaoGerar();
  const emVooRef = useRef(false);
  const [enviando, setEnviando] = useState(false);
  const [aberto, setAberto] = useState(false);
  const [novaSenha, setNovaSenha] = useState("");
  const [confirmarSenha, setConfirmarSenha] = useState("");
  const [erro, setErro] = useState<ErroValidacao | null>(null);
  const botaoAbrir = useVoltarFoco(aberto);
  const ocupado = enviando || definir.isPending || gerarRecuperacao.isPending;

  const mudarSenha = useCallback((valor: string) => {
    setNovaSenha(valor);
    setErro(null);
  }, []);
  const mudarConfirmacao = useCallback((valor: string) => {
    setConfirmarSenha(valor);
    setErro(null);
  }, []);

  function fechar() {
    setNovaSenha("");
    setConfirmarSenha("");
    setErro(null);
    setAberto(false);
  }

  function cancelar() {
    if (emVooRef.current || ocupado) return;
    definir.reset();
    gerarRecuperacao.reset();
    fechar();
  }

  function recusar(validacao: ErroValidacao) {
    setErro(validacao);
    document.getElementById(validacao.campo)?.focus();
  }

  function ativar(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault();
    if (emVooRef.current) return;
    if (novaSenha.length < TAMANHO_MINIMO_SENHA) {
      recusar({ campo: "bloqueio-senha", mensagem: `A senha precisa ter pelo menos ${TAMANHO_MINIMO_SENHA} caracteres.` });
      return;
    }
    if (novaSenha !== confirmarSenha) {
      recusar({ campo: "bloqueio-confirmar", mensagem: "As senhas não coincidem." });
      return;
    }
    setErro(null);
    const origem = lembrarFoco();

    emVooRef.current = true;
    setEnviando(true);
    marcarDesbloqueado();
    definir
      .mutateAsync({ senhaNova: novaSenha })
      .then(async () => {
        avisarGravado("Bloqueio ativado.");
        focarSeNinguemMoveu(origem, () => focarSecao(SECAO_BLOQUEIO));
        try {
          const chave = await gerarRecuperacao.mutateAsync(novaSenha);
          aoChaveGerada?.(chave);
        } catch {
          avisarErro("Bloqueio ativado, mas a chave de recuperação não foi gerada. Gere uma em «Chave de recuperação».");
        }
      })
      .catch((falha: unknown) => avisarErro(`Não foi possível ativar o bloqueio: ${mensagemDeErro(falha)}`))
      .finally(() => {
        definir.reset();
        gerarRecuperacao.reset();
        emVooRef.current = false;
        setEnviando(false);
      });
  }

  if (!aberto) {
    return (
      <LinhaConfig rotulo="Pedir PIN ao abrir" detalhe="O app abre trancado até você digitar o PIN.">
        <button ref={botaoAbrir} type="button" onClick={() => setAberto(true)} className={BOTAO_SECUNDARIO}>
          Definir senha…
        </button>
      </LinhaConfig>
    );
  }

  return (
    <CartaoConfig>
      <form onSubmit={ativar} onKeyDown={aoTeclarInline(cancelar)} className="flex w-full flex-col gap-3">
        <CampoTexto
          id="bloqueio-senha"
          rotulo="Senha"
          valor={novaSenha}
          aoMudar={mudarSenha}
          invalido={erro?.campo === "bloqueio-senha"}
          descritoPor="bloqueio-erro"
          senha
          autoComplete="new-password"
          autoFocus
        />
        <CampoTexto
          id="bloqueio-confirmar"
          rotulo="Confirmar"
          valor={confirmarSenha}
          aoMudar={mudarConfirmacao}
          invalido={erro?.campo === "bloqueio-confirmar"}
          descritoPor="bloqueio-erro"
          senha
          autoComplete="new-password"
        />
        {erro && (
          <p id="bloqueio-erro" role="alert" className="text-xs text-negative">
            {erro.mensagem}
          </p>
        )}
        <div className="flex gap-2">
          <button
            type="submit"
            aria-disabled={ocupado || undefined}
            aria-busy={ocupado || undefined}
            className={BOTAO_PRIMARIO}
          >
            {ocupado ? "Ativando…" : "Ativar bloqueio"}
          </button>
          <button
            type="button"
            onClick={cancelar}
            aria-disabled={ocupado || undefined}
            className={BOTAO_SECUNDARIO}
          >
            Cancelar
          </button>
        </div>
      </form>
    </CartaoConfig>
  );
}
