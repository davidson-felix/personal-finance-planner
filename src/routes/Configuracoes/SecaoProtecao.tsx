import { useRef, useState } from "react";
import { cn } from "cn";
import { Switch } from "@/components/ui/switch";
import { avisarErro, avisarGravado } from "@/lib/feedback";
import {
  useAbrirConfigDisco,
  useAlternarCamada,
  useCopiasClaras,
  useDecifrarBanco,
  useDefinirInatividade,
  useDefinirPrivacidade,
  useProtecaoStatus,
  useVerificarPastas,
} from "@/hooks/useProtecao";
import { useSegurancaRead } from "@/hooks/useSeguranca";
import { useTravaDeEnvio } from "@/hooks/useAcaoInline";
import { useEstavel } from "@/hooks/useEstavel";
import { oferecerDesfazer } from "@/lib/desfazerProtecao";
import { dia, diaHora, nomeDaNuvem } from "@/lib/protecao";
import { comoErroDeProtecao } from "@/lib/tauri";
import type { CamadaProtecaoId, InatividadeConfigDto, MinutosInatividade, ProtecaoStatusDto } from "@/types/protecao";
import { SECAO_BLOQUEIO } from "./ancoras";
import { ModalApagarCopiasClaras } from "./ModalApagarCopiasClaras";
import { ModalCifrarBanco } from "./ModalCifrarBanco";
import { ModalResumoIA } from "./ModalResumoIA";
import { idInterruptor, LinhaCamada, type AcoesDeErro } from "./LinhaCamada";
import {
  avisarPreferencia,
  BOTAO_DANGER,
  BOTAO_SECUNDARIO,
  CLASSE_SELECT,
  CLASSE_SELECT_CONTAINER,
  CLASSE_SWITCH_CONTAINER,
  FalhaLeitura,
  focarSecao,
  LinhaConfig,
} from "./SecaoConfig";
import { SecaoBloqueio } from "./SecaoBloqueio";

const MINUTOS: readonly MinutosInatividade[] = [1, 5, 15];
const ID_APAGAR_COPIAS = "protecao-copias-claras-apagar";

/** Preferência da camada «Esconder valores»: grava na hora e sem PIN, porque não abre porta nenhuma. */
function AbrirSempreEscondido({
  ligado,
  pendente,
  aoTrocar,
}: {
  ligado: boolean;
  pendente: boolean;
  aoTrocar: (proximo: boolean) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-3">
      <label htmlFor="protecao-sw-sempre-oculto" className="cursor-pointer text-xs text-fg-muted select-none">
        Abrir sempre escondido
      </label>
      <Switch id="protecao-sw-sempre-oculto" checked={ligado} pendente={pendente} onCheckedChange={aoTrocar} />
    </div>
  );
}

function estadoDaPasta(status: ProtecaoStatusDto): { texto: string; alerta: boolean } {
  const { ativo, alertaSincronizacao, ultimaVerificacao } = status.pastasSeguras;
  if (!ativo) return { texto: "Desligada", alerta: false };
  if (alertaSincronizacao !== null) return { texto: `Atenção: ${nomeDaNuvem(alertaSincronizacao)}`, alerta: true };
  return { texto: ultimaVerificacao ? `Verificado ${diaHora(ultimaVerificacao)}` : "Não verificado", alerta: false };
}

function estadoDaCaptura(status: ProtecaoStatusDto): string {
  if (status.capturaBloqueada.naoAplicada) return "Não aplicada";
  return status.capturaBloqueada.ativo ? "Ligada" : "Desligada";
}

function estadoDoBancoCifrado(status: ProtecaoStatusDto, reiniciando: boolean): string {
  const { ativo, ativadoEm, migracaoPendente } = status.bancoCifrado;
  if (reiniciando) return "Reiniciando…";
  if (migracaoPendente) return "Pendente: aplica ao reiniciar";
  if (!ativo) return "Desligada";
  return ativadoEm ? `Ligada desde ${dia(ativadoEm)}` : "Ligada";
}

function LinhaCopiasSemCifra({
  total,
  carregando,
  falhouLeitura,
  aoTentarDeNovo,
  aoApagar,
}: {
  total: number | null;
  carregando?: boolean;
  falhouLeitura?: boolean;
  aoTentarDeNovo?: () => void;
  aoApagar: () => void;
}) {
  const botaoSemContagem = total === null;
  const rotulo = botaoSemContagem ? "Apagar cópias" : `Apagar ${total} cópias`;

  return (
    <div
      className={cn(
        "row flex flex-wrap items-center gap-4 py-3 border-t border-border first:border-t-0",
        CLASSE_SWITCH_CONTAINER,
        CLASSE_SELECT_CONTAINER,
      )}
    >
      <div className="rt min-w-0 flex-1">
        <div className="rl flex flex-wrap items-center gap-2 font-bold text-fg">Cópias sem cifra</div>
        {falhouLeitura ? (
          <FalhaLeitura aoTentarDeNovo={aoTentarDeNovo} className="mt-0.5" />
        ) : (
          <div className="rd mt-0.5 text-[0.86rem] text-fg-muted">
            Backups antigos que ficaram sem proteção.
          </div>
        )}
      </div>
      <div className="rc flex max-w-full shrink-0 items-center gap-2">
        <button
          id={ID_APAGAR_COPIAS}
          type="button"
          disabled={botaoSemContagem || total === 0}
          aria-busy={carregando || undefined}
          onClick={aoApagar}
          className={BOTAO_DANGER}
        >
          {rotulo}
        </button>
      </div>
    </div>
  );
}

export interface SecaoProtecaoProps {
  parte: "basico" | "avancado";
  /** Leva à aba Backup. */
  aoIrParaBackup?: () => void;
}

export function SecaoProtecao({ parte, aoIrParaBackup }: SecaoProtecaoProps) {
  const { data: status, isPending, isError, refetch } = useProtecaoStatus();
  const { data: seguranca } = useSegurancaRead();
  const copiasClarasQuery = useCopiasClaras(parte === "avancado");
  const abrirConfigDisco = useAbrirConfigDisco();
  const travarDisco = useTravaDeEnvio();
  const alternarMutacao = useAlternarCamada();
  const inatividadeMutacao = useDefinirInatividade();
  const privacidadeMutacao = useDefinirPrivacidade();
  // Síncrono: o `isPending` só chega no render seguinte e não pega clique duplo.
  const gravandoPrivacidade = useRef(false);
  const gravandoMinutos = useRef(false);
  const decifrarMutacao = useDecifrarBanco();
  const verificarMutacao = useVerificarPastas();
  const verificandoPastas = useRef(false);
  const [emVerificacao, setEmVerificacao] = useState(false);
  // Id do botão que abriu a prévia do resumo (o foco volta para ele); `null` = diálogo fechado.
  const [gatilhoResumo, setGatilhoResumo] = useState<string | null>(null);
  const [cifrandoBanco, setCifrandoBanco] = useState(false);
  const [apagandoCopias, setApagandoCopias] = useState(false);
  // Decifrar aceito pelo Rust = o app reinicia; a resposta pode nunca chegar, então o rótulo não espera por ela.
  const [reiniciandoBanco, setReiniciandoBanco] = useState(false);
  const temPin = Boolean(seguranca?.ativo);

  const alternar = useEstavel(async (camada: CamadaProtecaoId, rotulo: string, ativar: boolean, pin?: string) => {
    const sempreOcultoAntes = camada === "modoPrivacidade" && Boolean(status?.modoPrivacidade.sempreAbrirOculto);
    await alternarMutacao.mutateAsync({ camada, ativar, pin });
    if (ativar) {
      avisarPreferencia(rotulo, true);
      return;
    }
    // Desfazer é ligar de novo e nunca pede PIN (P6 §4.2); ligar sem Desfazer, para não abrir porta por 5 s.
    oferecerDesfazer(`${rotulo}: desligado.`, () => {
      alternarMutacao
        .mutateAsync({ camada, ativar: true })
        .then(async () => {
          if (sempreOcultoAntes) {
            await privacidadeMutacao.mutateAsync({ sempreAbrirOculto: true });
          }
          avisarPreferencia(rotulo, true);
        })
        .catch((falha: unknown) => avisarErro(comoErroDeProtecao(falha).mensagem));
    });
  });

  // Desligar apaga o arquivo e não tem Desfazer: religar mostra a prévia de novo, com a carteira de agora.
  const desligarResumo = useEstavel(async (pin?: string) => {
    await alternarMutacao.mutateAsync({ camada: "resumoIA", ativar: false, pin });
    avisarGravado("Resumo para IA: desligado. Arquivo apagado.");
  });

  // Ligar só abre o diálogo (o Rust cifra lá dentro). Desligar decifra com o PIN da linha e reinicia o app.
  const alternarBanco = useEstavel(async (ativar: boolean, pin?: string) => {
    if (ativar) {
      setCifrandoBanco(true);
      return;
    }
    setReiniciandoBanco(true);
    try {
      await decifrarMutacao.mutateAsync({ pin: pin ?? "" });
    } catch (falha) {
      setReiniciandoBanco(false);
      throw falha;
    }
  });

  const trocarSempreOculto = useEstavel((proximo: boolean) => {
    if (gravandoPrivacidade.current) return;
    gravandoPrivacidade.current = true;
    privacidadeMutacao
      .mutateAsync({ sempreAbrirOculto: proximo })
      .catch((falha: unknown) => avisarErro(comoErroDeProtecao(falha).mensagem))
      .finally(() => {
        gravandoPrivacidade.current = false;
      });
  });

  // Minutos e bandeja gravam juntos (um comando); o Desfazer volta os dois ao que eram.
  const definirInatividade = useEstavel((proximo: InatividadeConfigDto, confirmacao: string) => {
    if (!status) return Promise.resolve();
    const { minutos, travarNaBandeja } = status.bloqueioInatividade;
    const avisar = (falha: unknown) => avisarErro(comoErroDeProtecao(falha).mensagem);
    return inatividadeMutacao
      .mutateAsync(proximo)
      .then(() =>
        oferecerDesfazer(confirmacao, () => {
          if (gravandoMinutos.current) return;
          gravandoMinutos.current = true;
          inatividadeMutacao
            .mutateAsync({ minutos, travarNaBandeja })
            .catch(avisar)
            .finally(() => {
              gravandoMinutos.current = false;
            });
        }),
      )
      .catch(avisar)
      .finally(() => {
        gravandoMinutos.current = false;
      });
  });

  const escolherMinutos = useEstavel((proximo: MinutosInatividade) => {
    if (!status || gravandoMinutos.current || proximo === status.bloqueioInatividade.minutos) return;
    gravandoMinutos.current = true;
    definirInatividade(
      { minutos: proximo, travarNaBandeja: status.bloqueioInatividade.travarNaBandeja },
      `Travar após ${proximo} min.`,
    );
  });

  // Guarda síncrona no clique: `aria-disabled` mantém o foco, mas não barra o segundo clique.
  const verificarPastas = useEstavel(() => {
    if (verificandoPastas.current) return;
    verificandoPastas.current = true;
    setEmVerificacao(true);
    verificarMutacao
      .mutateAsync()
      .then((novo) => {
        if (novo.pastasSeguras.alertaSincronizacao === null) avisarGravado("Nenhuma pasta na nuvem.");
      })
      .catch((falha: unknown) => avisarErro(comoErroDeProtecao(falha).mensagem))
      .finally(() => {
        verificandoPastas.current = false;
        setEmVerificacao(false);
      });
  });

  const abrirDisco = useEstavel(() => {
    travarDisco((liberar) => {
      abrirConfigDisco
        .mutateAsync()
        .catch((falha: unknown) => avisarErro(comoErroDeProtecao(falha).mensagem))
        .finally(liberar);
    });
  });

  const acoes: AcoesDeErro = {
    definirPin: () => focarSecao(SECAO_BLOQUEIO),
    irParaBackupCifrado: aoIrParaBackup ?? (() => {}),
    verificarPastas,
  };

  if (isPending) {
    return (
      <p role="status" className="py-3 text-xs text-fg-muted">
        Carregando…
      </p>
    );
  }
  if (isError || !status) {
    return <FalhaLeitura aoTentarDeNovo={() => void refetch()} className="py-3" />;
  }

  if (parte === "basico") {
    const opcoesMinutos: readonly number[] = MINUTOS;
    const listaMinutos = opcoesMinutos.includes(status.bloqueioInatividade.minutos)
      ? opcoesMinutos
      : [status.bloqueioInatividade.minutos, ...opcoesMinutos].sort((a, b) => a - b);

    return (
      <div className="flex flex-col">
        {/* 1. Esconder valores */}
        <LinhaCamada
          camada="modoPrivacidade"
          rotulo="Esconder valores"
          descricao="Troca dinheiro por •••• na tela. Atalho Ctrl+Shift+P."
          ligada={status.modoPrivacidade.ativo}
          estado={status.modoPrivacidade.ativo ? "Ligada" : "Desligada"}
          acoes={acoes}
          aoAlternar={(ativar, pin) => alternar("modoPrivacidade", "Esconder valores", ativar, pin)}
        >
          <AbrirSempreEscondido
            ligado={status.modoPrivacidade.sempreAbrirOculto}
            pendente={privacidadeMutacao.isPending}
            aoTrocar={trocarSempreOculto}
          />
        </LinhaCamada>

        {/* 2. Pedir PIN ao abrir */}
        <SecaoBloqueio parte="basico" />

        {/* 3. Trancar quando eu sair */}
        <LinhaCamada
          camada="bloqueioInatividade"
          rotulo="Trancar quando eu sair"
          descricao="Tranca depois de alguns minutos parado."
          ligada={status.bloqueioInatividade.ativo}
          estado={status.bloqueioInatividade.ativo ? "Ligada" : "Desligada"}
          acoes={acoes}
          motivoInerte={
            temPin ? undefined : (
              <span className="flex flex-wrap items-center gap-2">
                Defina um PIN em Bloqueio.
                <button type="button" onClick={() => focarSecao(SECAO_BLOQUEIO)} className={BOTAO_SECUNDARIO}>
                  Definir PIN
                </button>
              </span>
            )
          }
          aoAlternar={(ativar, pin) => alternar("bloqueioInatividade", "Trancar quando eu sair", ativar, pin)}
        />

        {/* 4. Minutos até trancar */}
        <LinhaConfig
          rotulo="Minutos até trancar"
          detalhe="Vale quando «Trancar quando eu sair» está ligado."
          htmlFor="protecao-select-minutos"
        >
          <select
            id="protecao-select-minutos"
            aria-label="Minutos até trancar"
            value={status.bloqueioInatividade.minutos}
            disabled={!status.bloqueioInatividade.ativo}
            aria-busy={inatividadeMutacao.isPending || undefined}
            aria-disabled={inatividadeMutacao.isPending || undefined}
            onChange={(e) => escolherMinutos(Number(e.target.value) as MinutosInatividade)}
            className={CLASSE_SELECT}
          >
            {listaMinutos.map((m) => (
              <option key={m} value={m}>
                {m} min
              </option>
            ))}
          </select>
        </LinhaConfig>

        {/* 5. Bloquear prints da janela */}
        <LinhaCamada
          camada="capturaBloqueada"
          rotulo="Bloquear prints da janela"
          descricao="Seus prints de conferência também saem pretos."
          ligada={status.capturaBloqueada.ativo || status.capturaBloqueada.naoAplicada}
          estado={estadoDaCaptura(status)}
          alerta={status.capturaBloqueada.naoAplicada}
          acoes={acoes}
          aoAlternar={(ativar, pin) => alternar("capturaBloqueada", "Bloquear prints da janela", ativar, pin)}
        />
      </div>
    );
  }

  const copiasCount = copiasClarasQuery.isSuccess ? copiasClarasQuery.data?.totalArquivos ?? null : null;

  return (
    <div className="flex flex-col">
      {/* 1. Pedir PIN ao exportar */}
      <SecaoBloqueio parte="exportar" />

      {/* 2. Limpar o que copiei após 30 s */}
      <SecaoBloqueio parte="clipboard" />

      {/* 3. Banco cifrado */}
      <LinhaCamada
        camada="bancoCifrado"
        rotulo="Banco cifrado"
        descricao="A chave fica no Cofre do Windows."
        ligada={status.bancoCifrado.ativo}
        estado={estadoDoBancoCifrado(status, reiniciandoBanco)}
        acoes={acoes}
        motivoInerte={
          status.bancoCifrado.ativo || status.bancoCifrado.backupRecenteDisponivel ? undefined : (
            <span className="flex flex-wrap items-center gap-2">
              Teste um backup cifrado antes.
              <button type="button" onClick={acoes.irParaBackupCifrado} className={BOTAO_SECUNDARIO}>
                Ir para Backup cifrado
              </button>
            </span>
          )
        }
        aoAlternar={alternarBanco}
      />

      {/* 4. Avisar se os dados estão na nuvem */}
      <LinhaCamada
        camada="pastasSeguras"
        rotulo="Avisar se os dados estão na nuvem"
        descricao="OneDrive, Drive, Dropbox ou Syncthing. Não move nada."
        ligada={status.pastasSeguras.ativo}
        estado={estadoDaPasta(status).texto}
        alerta={estadoDaPasta(status).alerta}
        acoes={acoes}
        detalhe={
          status.pastasSeguras.pastasAfetadas.length > 0 ? (
            <ul className="flex flex-col gap-0.5">
              {status.pastasSeguras.pastasAfetadas.map((caminho) => (
                <li key={caminho} title={caminho} className="truncate font-mono text-xs text-fg-muted">
                  {caminho}
                </li>
              ))}
            </ul>
          ) : undefined
        }
        aoAlternar={(ativar, pin) => alternar("pastasSeguras", "Avisar se os dados estão na nuvem", ativar, pin)}
      >
        <button
          type="button"
          aria-disabled={emVerificacao}
          aria-busy={emVerificacao || undefined}
          onClick={verificarPastas}
          className={cn(BOTAO_SECUNDARIO, emVerificacao && "opacity-60")}
        >
          {emVerificacao ? "Verificando…" : "Verificar agora"}
        </button>
      </LinhaCamada>

      {/* 5. Disco protegido */}
      <LinhaConfig
        rotulo="Disco protegido"
        detalhe="Confirme que o disco usa BitLocker."
      >
        <button
          type="button"
          aria-disabled={abrirConfigDisco.isPending || undefined}
          aria-busy={abrirConfigDisco.isPending || undefined}
          onClick={abrirDisco}
          className={cn(BOTAO_SECUNDARIO, abrirConfigDisco.isPending && "opacity-60")}
        >
          Abrir no Windows
        </button>
      </LinhaConfig>

      {/* 6. Chave de recuperação */}
      <SecaoBloqueio parte="recuperacao" />

      {/* 7. Resumo para IA */}
      <LinhaConfig
        rotulo="Resumo para IA"
        detalhe="Só totais por classe e metas. Sem contas nem CPF."
      >
        <button
          id="protecao-btn-resumo-ia"
          type="button"
          onClick={() => setGatilhoResumo("protecao-btn-resumo-ia")}
          className={BOTAO_SECUNDARIO}
        >
          {status.resumoIA.ativo ? "Atualizar ou desligar…" : "Gerar"}
        </button>
      </LinhaConfig>

      {/* 8. Cópias sem cifra */}
      <LinhaCopiasSemCifra
        total={copiasCount}
        carregando={copiasClarasQuery.isPending}
        falhouLeitura={copiasClarasQuery.isError}
        aoTentarDeNovo={() => void copiasClarasQuery.refetch()}
        aoApagar={() => setApagandoCopias(true)}
      />

      {/* 9. Limitar tentativas de PIN */}
      <SecaoBloqueio parte="limite" />

      {/* Modais */}
      <ModalResumoIA
        aberto={gatilhoResumo !== null}
        jaLigada={status.resumoIA.ativo}
        idDoGatilho={gatilhoResumo ?? "protecao-btn-resumo-ia"}
        aoAbrirCarteira={() => {
          setGatilhoResumo(null);
          window.location.hash = "#/carteira";
        }}
        aoFechar={() => setGatilhoResumo(null)}
        aoDesligar={desligarResumo}
      />
      <ModalCifrarBanco
        aberto={cifrandoBanco}
        backupRecente={status.bancoCifrado.backupRecenteDisponivel}
        backupTestadoEm={status.backupCifrado.ultimoTesteEm}
        temPin={temPin}
        idDoGatilho={idInterruptor("bancoCifrado")}
        acoes={acoes}
        aoFechar={() => setCifrandoBanco(false)}
      />
      <ModalApagarCopiasClaras
        aberto={apagandoCopias}
        backupRecente={status.bancoCifrado.backupRecenteDisponivel}
        idDoGatilho={ID_APAGAR_COPIAS}
        acoes={acoes}
        aoFechar={() => setApagandoCopias(false)}
      />
    </div>
  );
}
