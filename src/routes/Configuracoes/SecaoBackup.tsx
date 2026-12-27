import { useId, useRef, useState } from "react";
import { ChevronRight } from "lucide-react";
import { cn } from "cn";
import { useTravaDeEnvio, useVoltarFoco } from "@/hooks/useAcaoInline";
import { useAgora } from "@/hooks/useAgora";
import {
  useBackupEmAndamento,
  useBackupEscolherDestino,
  useBackupExecutar,
  useBackups,
  useBackupStatus,
  useRestaurarBackup,
  useRestaurarEmAndamento,
} from "@/hooks/useBackup";
import { usePinParaExportar } from "@/hooks/usePinParaExportar";
import { useProtecaoStatus } from "@/hooks/useProtecao";
import { useSegurancaRead } from "@/hooks/useSeguranca";
import { mensagemDeErro } from "@/lib/erros";
import { avisarErro, avisarGravado } from "@/lib/feedback";
import { dia, validadeDoTeste } from "@/lib/protecao";
import type { BackupItem, TipoBackup } from "@/types/configuracoes";
import { ModalBackupCifrado, type ModoBackupCifrado } from "./ModalBackupCifrado";
import {
  aoTeclarInline,
  BOTAO_DANGER,
  BOTAO_SECUNDARIO,
  CLASSE_SELECT_CONTAINER,
  CLASSE_SWITCH_CONTAINER,
  FalhaLeitura,
  formatarTamanho,
  InfoConfig,
  LinhaConfig,
} from "./SecaoConfig";

/** Uma instância só: `toLocaleString` montava um Intl.DateTimeFormat novo a cada render. */
export const FORMATO_DATA_HORA = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short" });

function rotuloTipoBackup(tipo: TipoBackup): string {
  switch (tipo) {
    case "diario":
      return "Diário";
    case "pre-migracao":
      return "Pré-migração";
    case "pre-restauracao":
      return "Pré-restauração";
    default:
      return tipo;
  }
}

function formatarData(dataIso: string): string {
  try {
    const d = new Date(dataIso);
    if (!isNaN(d.getTime())) return FORMATO_DATA_HORA.format(d);
  } catch {
    // fallback
  }
  return dataIso;
}

/**
 * `emAndamento` (useIsMutating) trava os dois botões (faixa e seção) juntos, mas
 * só chega no tick seguinte; a trava síncrona segura o clique duplo no mesmo botão.
 */
export function useFazerBackup(aoConcluir?: () => void) {
  const executar = useBackupExecutar();
  const emAndamento = useBackupEmAndamento();
  const travar = useTravaDeEnvio();

  function fazer() {
    if (emAndamento) return;
    travar((liberar) => {
      executar
        .mutateAsync()
        .then(() => {
          avisarGravado("Backup concluído.");
          aoConcluir?.();
        })
        .catch((erro: unknown) => avisarErro(`Não foi possível fazer backup: ${mensagemDeErro(erro)}`))
        .finally(liberar);
    });
  }

  return { fazer, pendente: emAndamento };
}

function ItemBackup({ item }: { item: BackupItem }) {
  const idGatilhoRestaurar = useId();
  const { data: seguranca } = useSegurancaRead();
  const { executarComPin, dialogoPin } = usePinParaExportar({ idDoGatilho: idGatilhoRestaurar });
  const [confirmando, setConfirmando] = useState(false);
  const botaoRestaurar = useVoltarFoco(confirmando);
  const restaurar = useRestaurarBackup();
  const restaurandoGlobal = useRestaurarEmAndamento();
  const emVooRef = useRef(false);

  function cancelar() {
    if (emVooRef.current || restaurar.isPending) return;
    setConfirmando(false);
  }

  function abrirConfirmacao() {
    if (restaurandoGlobal) return;
    setConfirmando(true);
  }

  function executarRestauracao() {
    if (restaurandoGlobal || emVooRef.current) return;
    emVooRef.current = true;
    executarComPin(
      (pin) => restaurar.mutateAsync(pin !== undefined ? { nome: item.nome, pin } : { nome: item.nome }),
      { forcar: Boolean(seguranca?.ativo), titulo: "Digite o PIN para restaurar", rotuloConfirmar: "Restaurar" },
    )
      .then((resultado) => {
        if (resultado === null) return;
        setConfirmando(false);
        avisarGravado("Restauração solicitada. Reiniciando o app…");
      })
      .catch((erro: unknown) => {
        avisarErro(`Não foi possível restaurar o backup: ${mensagemDeErro(erro)}`);
      })
      .finally(() => {
        restaurar.reset();
        emVooRef.current = false;
      });
  }

  const dataFormatada = formatarData(item.data);

  return (
    <>
      <LinhaConfig
        rotulo={
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-xs text-fg">{dataFormatada}</span>
            <span className="rounded bg-surface-hover px-1.5 py-0.5 text-selo text-fg-muted">
              {rotuloTipoBackup(item.tipo)}
            </span>
            {!item.valido && (
              <span className="rounded bg-negative/10 px-1.5 py-0.5 text-selo font-medium text-negative">
                Inválido
              </span>
            )}
          </div>
        }
        detalhe={
          <span className="font-mono text-xs text-fg-muted wrap-anywhere">
            {formatarTamanho(item.tamanho)} · {item.nome}
          </span>
        }
      >
        {confirmando ? (
          <div
            role="group"
            aria-label={`Confirmar restauração de ${item.nome}`}
            onKeyDown={aoTeclarInline(cancelar)}
            className="flex flex-wrap items-center gap-2"
          >
            <span className="text-xs text-negative">
              O app reinicia. O estado atual fica guardado em Backups/pre-restauracao.
            </span>
            <button
              type="button"
              onClick={executarRestauracao}
              aria-disabled={restaurar.isPending || undefined}
              aria-busy={restaurar.isPending || undefined}
              id={idGatilhoRestaurar}
              className={BOTAO_DANGER}
            >
              {restaurar.isPending ? "Restaurando…" : "Restaurar agora"}
            </button>
            <button
              type="button"
              autoFocus
              onClick={cancelar}
              aria-disabled={restaurar.isPending || undefined}
              className={BOTAO_SECUNDARIO}
            >
              Cancelar
            </button>
          </div>
        ) : (
          <button
            ref={botaoRestaurar}
            type="button"
            onClick={abrirConfirmacao}
            onKeyDown={(e) => {
              if (e.defaultPrevented || e.repeat) return;
              if (e.key === "Enter" && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                e.preventDefault();
                abrirConfirmacao();
              }
            }}
            disabled={!item.valido}
            aria-disabled={!item.valido || restaurandoGlobal || undefined}
            className={BOTAO_SECUNDARIO}
          >
            Restaurar este backup
          </button>
        )}
      </LinhaConfig>
      {dialogoPin}
    </>
  );
}

function ListaBackups({ backups }: { backups: BackupItem[] }) {
  const [abertos, setAbertos] = useState(false);
  const idAnteriores = useId();
  const [recente, ...anteriores] = backups;
  if (!recente) return null;

  const qtd = anteriores.length;
  return (
    <>
      <ItemBackup item={recente} />
      {qtd > 0 && (
        <div>
          <button
            type="button"
            aria-expanded={abertos}
            aria-controls={abertos ? idAnteriores : undefined}
            onClick={() => setAbertos((v) => !v)}
            className="flex min-h-10 w-full items-center gap-1.5 px-4 text-left text-xs text-fg-muted transition-colors outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-cta/60 focus-visible:ring-inset"
          >
            <ChevronRight
              aria-hidden="true"
              className={cn("size-3 shrink-0 transition-transform duration-150 motion-reduce:transition-none", abertos && "rotate-90")}
            />
            {abertos ? "Ocultar backups anteriores" : `Ver ${qtd} ${qtd === 1 ? "backup anterior" : "backups anteriores"}`}
          </button>
          {abertos && (
            <div id={idAnteriores} className="border-t border-border">
              {anteriores.map((item) => (
                <ItemBackup key={item.nome} item={item} />
              ))}
            </div>
          )}
        </div>
      )}
    </>
  );
}

interface BlocoBackupAvancadoProps {
  restaurarAberto: boolean;
  onAlternarRestaurar: () => void;
  onFecharRestaurar: () => void;
  backups: BackupItem[] | undefined;
  backupsPendente: boolean;
  backupsErro: boolean;
  refetchBackups: () => Promise<unknown>;
  modoBackupCifrado: ModoBackupCifrado | null;
  onExportarPlanbak: () => void;
}

function BlocoBackupAvancado({
  restaurarAberto,
  onAlternarRestaurar,
  onFecharRestaurar,
  backups,
  backupsPendente,
  backupsErro,
  refetchBackups,
  modoBackupCifrado,
  onExportarPlanbak,
}: BlocoBackupAvancadoProps) {
  const idPainelRestaurar = useId();
  const botaoRestaurar = useVoltarFoco(restaurarAberto);
  const restaurandoGlobal = useRestaurarEmAndamento();

  return (
    <>
      {/* 5. Backup cifrado (.planbak) */}
      <LinhaConfig
        rotulo="Backup cifrado (.planbak)"
        detalhe="Arquivo protegido por frase, para guardar fora do PC."
      >
        <button
          id="backup-btn-exportar-planbak"
          type="button"
          aria-disabled={modoBackupCifrado !== null || undefined}
          onClick={() => {
            if (modoBackupCifrado !== null) return;
            onExportarPlanbak();
          }}
          className={BOTAO_SECUNDARIO}
        >
          Exportar
        </button>
      </LinhaConfig>

      {/* 6. Restaurar um backup */}
      <div
        className={cn(
          "row flex flex-wrap items-center gap-4 py-3 border-t border-border first:border-t-0",
          CLASSE_SWITCH_CONTAINER,
          CLASSE_SELECT_CONTAINER,
        )}
      >
        <div className="rt min-w-0 flex-1">
          <div className="rl flex flex-wrap items-center gap-2 font-bold text-fg">Restaurar um backup</div>
          <div className="rd mt-0.5 text-[0.86rem] text-fg-muted">Troca os dados atuais por uma cópia antiga.</div>
        </div>
        <div className="rc flex max-w-full shrink-0 items-center gap-2">
          <button
            ref={botaoRestaurar}
            id="backup-btn-restaurar"
            type="button"
            aria-expanded={restaurarAberto}
            aria-controls={restaurarAberto ? idPainelRestaurar : undefined}
            onClick={onAlternarRestaurar}
            className={BOTAO_DANGER}
          >
            Restaurar…
          </button>
        </div>
        {restaurarAberto && (
          <div
            id={idPainelRestaurar}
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
              e.stopPropagation();
              if (restaurandoGlobal) return;
              e.preventDefault();
              onFecharRestaurar();
            }}
            className="basis-full border-t border-border pt-2"
          >
            {backupsPendente ? (
              <span role="status" className="text-xs text-fg-muted">Carregando backups…</span>
            ) : backupsErro ? (
              <FalhaLeitura aoTentarDeNovo={() => void refetchBackups()} />
            ) : backups && backups.length > 0 ? (
              <ListaBackups backups={backups} />
            ) : (
              <span className="text-xs text-fg-muted">Nenhum backup encontrado.</span>
            )}
          </div>
        )}
      </div>
    </>
  );
}

interface SecaoBackupProps {
  parte: "basico" | "avancado";
}

function SecaoBackupAvancado() {
  const [restaurarAberto, setRestaurarAberto] = useState(false);
  const {
    data: backups,
    isPending: backupsPendente,
    isError: backupsErro,
    refetch: refetchBackups,
  } = useBackups(restaurarAberto);
  const [modoBackupCifrado, setModoBackupCifrado] = useState<ModoBackupCifrado | null>(null);

  return (
    <div className="flex flex-col">
      <BlocoBackupAvancado
        restaurarAberto={restaurarAberto}
        onAlternarRestaurar={() => setRestaurarAberto((v) => !v)}
        onFecharRestaurar={() => setRestaurarAberto(false)}
        backups={backups}
        backupsPendente={backupsPendente}
        backupsErro={backupsErro}
        refetchBackups={refetchBackups}
        modoBackupCifrado={modoBackupCifrado}
        onExportarPlanbak={() => setModoBackupCifrado("exportar")}
      />
      <ModalBackupCifrado
        modo={modoBackupCifrado}
        idDoGatilho="backup-btn-exportar-planbak"
        aoFechar={() => setModoBackupCifrado(null)}
      />
    </div>
  );
}

export function SecaoBackup({ parte }: SecaoBackupProps) {
  if (parte === "avancado") {
    return <SecaoBackupAvancado />;
  }
  return <SecaoBackupBasico />;
}

function SecaoBackupBasico() {
  const { data: status, isPending, isError, refetch } = useBackupStatus();
  const { data: protecao } = useProtecaoStatus();
  const agora = useAgora(60_000);
  const escolherDestino = useBackupEscolherDestino();
  const travarDestino = useTravaDeEnvio();
  const { fazer: fazerBackup, pendente: backupPendente } = useFazerBackup();

  const [modoBackupCifrado, setModoBackupCifrado] = useState<ModoBackupCifrado | null>(null);
  const [avisoPasta, setAvisoPasta] = useState<string | null>(null);

  function escolherPasta() {
    const extraAnterior = status?.extra ?? null;
    travarDestino((liberar) => {
      setAvisoPasta(null);
      escolherDestino
        .mutateAsync()
        .then((novo) => {
          if (novo.extra && novo.extra !== extraAnterior) {
            avisarGravado("Pasta de cópia extra atualizada.");
          } else {
            setAvisoPasta(
              extraAnterior
                ? "Pasta de cópia extra mantida sem alterações."
                : "Nenhuma pasta selecionada.",
            );
          }
        })
        .catch((erro: unknown) => avisarErro(`Não foi possível escolher a pasta de backup: ${mensagemDeErro(erro)}`))
        .finally(() => {
          escolherDestino.reset();
          liberar();
        });
    });
  }

  const ultimoTesteEm = protecao?.backupCifrado?.ultimoTesteEm ?? null;
  const validade = validadeDoTeste(ultimoTesteEm, agora);
  const testadoHoje = Boolean(ultimoTesteEm && dia(ultimoTesteEm) === dia(agora.toISOString()));

  const diasRestantesValidade =
    validade && !validade.vencido
      ? Number(validade.texto.replace("vale ", "").replace(" d", ""))
      : 0;
  const descTeste = !validade
    ? "Backup nunca testado"
    : validade.vencido
      ? validade.texto
      : testadoHoje
        ? "Testado hoje. Vale por 7 dias."
        : `O último teste vence em ${diasRestantesValidade} ${diasRestantesValidade === 1 ? "dia" : "dias"}.`;

  const linhasBasicas = (
    <>
      {/* 1. Último backup */}
      <LinhaConfig
        rotulo="Último backup"
        detalhe="O app faz um por dia sozinho."
        falhouLeitura={isError}
        aoTentarDeNovo={() => void refetch()}
      >
        <InfoConfig>
          {isPending
            ? "Carregando…"
            : isError
              ? "—"
              : status?.ultimoBackup
                ? formatarData(status.ultimoBackup)
                : "Nenhum backup feito ainda"}
        </InfoConfig>
      </LinhaConfig>

      {/* 2. Backup manual */}
      <LinhaConfig
        rotulo="Backup manual"
        detalhe="Cópia datada do banco na pasta escolhida."
      >
        <button
          id="backup-btn-fazer-backup"
          type="button"
          onClick={() => {
            if (backupPendente) return;
            fazerBackup();
          }}
          aria-disabled={backupPendente || undefined}
          aria-busy={backupPendente || undefined}
          className={BOTAO_SECUNDARIO}
        >
          {backupPendente ? "Fazendo backup…" : "Fazer backup agora"}
        </button>
      </LinhaConfig>

      {/* 3. Teste de restauração */}
      <LinhaConfig
        rotulo="Teste de restauração"
        detalhe={descTeste}
      >
        <button
          id="backup-btn-testar-restauracao"
          type="button"
          aria-disabled={modoBackupCifrado !== null || undefined}
          onClick={() => {
            if (modoBackupCifrado !== null) return;
            setModoBackupCifrado("testar");
          }}
          className={BOTAO_SECUNDARIO}
        >
          Testar restauração
        </button>
      </LinhaConfig>

      {/* 4. Cópia extra */}
      <LinhaConfig
        rotulo="Cópia extra"
        detalhe={
          <>
            <span>Uma segunda cópia em OneDrive ou pendrive.</span>
            <span
              role="status"
              aria-live="polite"
              className={cn("block text-xs text-fg-muted", avisoPasta ? "mt-1" : "sr-only")}
            >
              {avisoPasta ?? ""}
            </span>
          </>
        }
      >
        {status?.extra && (
          <span className="max-w-48 truncate font-mono text-xs text-fg-muted" title={status.extra}>
            {status.extra}
          </span>
        )}
        <button
          id="backup-btn-escolher-pasta"
          type="button"
          onClick={() => {
            if (escolherDestino.isPending) return;
            escolherPasta();
          }}
          aria-disabled={escolherDestino.isPending || undefined}
          aria-busy={escolherDestino.isPending || undefined}
          className={BOTAO_SECUNDARIO}
        >
          {escolherDestino.isPending ? "Abrindo…" : "Escolher pasta…"}
        </button>
      </LinhaConfig>
    </>
  );

  const alertas = (
    <>
      {status?.backupErro && (
        <div role="alert" className="mb-2 rounded-lg border border-negative/30 bg-negative/10 px-3 py-2 text-xs text-negative">
          <p className="font-medium">Falha no backup automático</p>
          <p className="mt-0.5 text-fg-muted">{status.backupErro}</p>
          <p className="mt-1 text-fg-muted">
            Como resolver: libere espaço em disco ou faça um backup manual pelo botão "Fazer backup agora".
          </p>
        </div>
      )}
      {status?.extraErro && (
        <div role="alert" className="mb-2 rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-xs text-warning">
          <p className="font-medium">Falha na cópia extra</p>
          <p className="mt-0.5 text-fg-muted">{status.extraErro}</p>
          <p className="mt-1 text-fg-muted">
            Como resolver: conecte o pendrive ou verifique se a pasta de destino está acessível.
          </p>
        </div>
      )}
    </>
  );

  return (
    <div className="flex flex-col">
      {alertas}
      {linhasBasicas}
      <ModalBackupCifrado
        modo={modoBackupCifrado}
        idDoGatilho="backup-btn-testar-restauracao"
        aoFechar={() => setModoBackupCifrado(null)}
      />
    </div>
  );
}
