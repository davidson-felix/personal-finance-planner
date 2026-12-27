import { useEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "cn";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useBackupsCifrados, useExportarBackupCifrado, useTestarBackupCifrado } from "@/hooks/useProtecao";
import { useSegurancaRead } from "@/hooks/useSeguranca";
import { comoErroDeProtecao } from "@/lib/tauri";
import type { BackupCifradoDto, ProtecaoErro } from "@/types/protecao";
import { BOTAO_PRIMARIO, BOTAO_SECUNDARIO, formatarTamanho, useAgendarTimeoutFoco } from "./SecaoConfig";
import { avisarErro, avisarGravado } from "@/lib/feedback";
import { gerarFrase } from "@/lib/geradorFrase";
import { copiarSegredo } from "@/lib/areaDeTransferencia";
import { useLimpezaAreaTransferencia } from "@/hooks/useLimpezaAreaTransferencia";
import { ajudaDeFraseLigada, definirAjudaDeFrase } from "@/lib/ajudaDeFrase";

export type ModoBackupCifrado = "exportar" | "testar";

export interface ModalBackupCifradoProps {
  modo: ModoBackupCifrado | null;
  /** Botão que abriu o diálogo: recebe o foco de volta ao fechar. */
  idDoGatilho: string;
  aoFechar: () => void;
}

const MINIMO = 12;
const MAXIMO = 256;
const MSG_CURTA = "A frase precisa ter 12 caracteres ou mais. Guarde-a no Bitwarden.";
const MSG_LONGA = "A frase pode ter até 256 caracteres.";
const MSG_DIFERENTES = "As frases não conferem.";
/** Códigos que dizem respeito à frase digitada: o erro vai para o campo, não para o rodapé. */
const ERROS_DA_FRASE: ReadonlySet<ProtecaoErro["codigo"]> = new Set(["FRASE_SENHA_CURTA", "BACKUP_CORROMPIDO", "ARGUMENTO_INVALIDO"]);
const SELECT_CAMPO =
  "h-8 w-full rounded-lg border border-field-border bg-input/30 px-2 text-sm text-fg outline-none focus-visible:border-focus focus-visible:ring-3 focus-visible:ring-focus/50";

/** Conta caracteres como o Rust (`chars().count()`), não unidades UTF-16. */
const tamanho = (texto: string) => [...texto].length;

function problemaDaFrase(texto: string): string | null {
  if (tamanho(texto) < MINIMO) return MSG_CURTA;
  if (tamanho(texto) > MAXIMO) return MSG_LONGA;
  return null;
}

interface CampoFraseProps {
  id: string;
  rotulo: string;
  valor: string;
  visivel: boolean;
  erro: string | null;
  regra?: string;
  autoFocus?: boolean;
  aoMudar: (valor: string) => void;
  campoRef?: React.Ref<HTMLInputElement>;
  acao?: ReactNode;
}

function CampoFrase({ id, rotulo, valor, visivel, erro, regra, autoFocus, aoMudar, campoRef, acao }: CampoFraseProps) {
  const descritores = [regra && `${id}-regra`, erro && `${id}-erro`].filter(Boolean).join(" ");
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between gap-2">
        <Label htmlFor={id}>{rotulo}</Label>
        {acao}
      </div>
      <Input
        ref={campoRef}
        id={id}
        type={visivel ? "text" : "password"}
        autoComplete="off"
        spellCheck={false}
        autoFocus={autoFocus}
        value={valor}
        onChange={(e) => aoMudar(e.target.value)}
        aria-invalid={erro ? true : undefined}
        aria-describedby={descritores || undefined}
      />
      {regra && (
        <p id={`${id}-regra`} className="text-xs text-fg-muted">
          {regra}
        </p>
      )}
      {erro && (
        <p id={`${id}-erro`} role="alert" className="text-xs text-negative">
          {erro}
        </p>
      )}
    </div>
  );
}

function BotaoMostrar({
  visivel,
  aoTrocar,
  rotuloAria,
  controles,
}: {
  visivel: boolean;
  aoTrocar: () => void;
  rotuloAria?: string;
  controles: string;
}) {
  return (
    <button
      type="button"
      aria-pressed={visivel}
      aria-label={rotuloAria}
      aria-controls={controles}
      onClick={aoTrocar}
      className={cn(BOTAO_SECUNDARIO, "w-fit")}
    >
      Mostrar
    </button>
  );
}

interface EtapaProps {
  emVoo: React.MutableRefObject<boolean>;
  aoMudarEmVoo: (valor: boolean) => void;
  aoFechar: () => void;
}

function Exportar({ emVoo, aoMudarEmVoo, aoTestar }: EtapaProps & { aoTestar: (nome: string) => void }) {
  const exportar = useExportarBackupCifrado();
  const { data: seguranca } = useSegurancaRead();
  const pedePin = Boolean(seguranca?.ativo && seguranca?.exportarPedePin);
  const [pinPedidoPeloRust, setPinPedidoPeloRust] = useState(false);
  const devePedirPin = pedePin || pinPedidoPeloRust;
  const [frase, setFrase] = useState("");
  const [repetida, setRepetida] = useState("");
  const [pin, setPin] = useState("");
  const [pinVisivel, setPinVisivel] = useState(false);
  const fraseRef = useRef<HTMLInputElement>(null);
  const repetidaRef = useRef<HTMLInputElement>(null);
  const pinRef = useRef<HTMLInputElement>(null);
  const agendarFocoPin = useAgendarTimeoutFoco();
  const [visivel, setVisivel] = useState(false);
  const [erros, setErros] = useState<{
    frase: string | null;
    repetida: string | null;
    pin: string | null;
    geral: string | null;
  }>({
    frase: null,
    repetida: null,
    pin: null,
    geral: null,
  });
  const [feito, setFeito] = useState<BackupCifradoDto | null>(null);
  const testarAgora = useRef<HTMLButtonElement>(null);
  const { ativo: limpezaAtiva } = useLimpezaAreaTransferencia();
  const pronto = problemaDaFrase(frase) === null && frase === repetida && (!devePedirPin || Boolean(pin));
  const [ajudaLigada, setAjudaLigada] = useState(() => ajudaDeFraseLigada());
  const copiandoRef = useRef(false);

  function aoGerarFrase() {
    if (emVoo.current) return;
    const novaFrase = gerarFrase();
    setFrase(novaFrase);
    setRepetida(novaFrase);
    setVisivel(true);
    setErros({ frase: null, repetida: null, pin: null, geral: null });
  }

  async function aoCopiarFrase() {
    if (copiandoRef.current || !frase) return;
    copiandoRef.current = true;
    try {
      const copiou = await copiarSegredo(frase);
      if (copiou) {
        avisarGravado(
          limpezaAtiva
            ? "Frase copiada. O app tenta limpar a área de transferência em 30 s. Cole no Bitwarden agora."
            : "Frase copiada. A área de transferência não será limpa.",
        );
      } else {
        avisarErro("Não foi possível copiar. Selecione a frase e copie à mão.");
      }
    } finally {
      copiandoRef.current = false;
    }
  }

  function aoAlternarAjuda(ligar: boolean) {
    if (emVoo.current) return;
    definirAjudaDeFrase(ligar);
    setAjudaLigada(ligar);
  }

  useEffect(() => {
    if (feito) testarAgora.current?.focus();
    else fraseRef.current?.focus();
  }, [feito]);

  function enviar() {
    if (emVoo.current) return;
    const daFrase = problemaDaFrase(frase);
    const daRepetida = daFrase === null && frase !== repetida ? MSG_DIFERENTES : null;
    const doPin = devePedirPin && !pin ? "Digite o PIN para exportar." : null;
    setErros({ frase: daFrase, repetida: daRepetida, pin: doPin, geral: null });
    if (daFrase) {
      fraseRef.current?.focus();
      return;
    }
    if (daRepetida) {
      repetidaRef.current?.focus();
      return;
    }
    if (doPin) {
      pinRef.current?.focus();
      return;
    }
    emVoo.current = true;
    aoMudarEmVoo(true);
    exportar
      .mutateAsync({ fraseSenha: frase, pin: devePedirPin ? pin : undefined })
      .then((resultado) => {
        setFrase("");
        setRepetida("");
        setPin("");
        setFeito(resultado);
      })
      .catch((falha: unknown) => {
        const erro = comoErroDeProtecao(falha);
        if (erro.codigo === "PIN_OBRIGATORIO" || erro.codigo === "PIN_INCORRETO") {
          setPinPedidoPeloRust(true);
          setErros({ frase: null, repetida: null, pin: erro.mensagem, geral: null });
          if (erro.codigo === "PIN_INCORRETO") {
            setPin("");
            pinRef.current?.focus();
          }
          agendarFocoPin(() => pinRef.current?.focus());
        } else if (ERROS_DA_FRASE.has(erro.codigo)) {
          setErros({ frase: erro.mensagem, repetida: null, pin: null, geral: null });
          fraseRef.current?.focus();
        } else {
          setErros({ frase: null, repetida: null, pin: null, geral: erro.mensagem });
        }
      })
      .finally(() => {
        if (!exportar.isPending) exportar.reset();
        emVoo.current = false;
        aoMudarEmVoo(false);
      });
  }

  if (feito) {
    return (
      <div className="space-y-3">
        <p className="text-sm text-fg">
          Exportado: <span className="font-mono">{feito.nome}</span> · {formatarTamanho(feito.tamanhoBytes)}
        </p>
        <p className="text-xs text-fg-muted">Teste a restauração agora. O teste vale por 7 dias.</p>
        <button ref={testarAgora} type="button" onClick={() => aoTestar(feito.nome)} className={BOTAO_PRIMARIO}>
          Testar agora
        </button>
      </div>
    );
  }

  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        enviar();
      }}
    >
      <CampoFrase
        campoRef={fraseRef}
        autoFocus
        id="backup-cifrado-frase"
        rotulo="Frase"
        valor={frase}
        visivel={visivel}
        erro={erros.frase}
        regra="12 caracteres ou mais. Guarde no Bitwarden."
        acao={
          <BotaoMostrar
            visivel={visivel}
            aoTrocar={() => setVisivel((v) => !v)}
            controles="backup-cifrado-frase backup-cifrado-repetir"
          />
        }
        aoMudar={(valor) => {
          setFrase(valor);
          setErros((e) => ({ ...e, frase: null, geral: null }));
        }}
      />
      <CampoFrase
        campoRef={repetidaRef}
        id="backup-cifrado-repetir"
        rotulo="Repetir a frase"
        valor={repetida}
        visivel={visivel}
        erro={erros.repetida}
        aoMudar={(valor) => {
          setRepetida(valor);
          setErros((e) => ({ ...e, repetida: null, geral: null }));
        }}
      />
      {devePedirPin && (
        <CampoFrase
          campoRef={pinRef}
          id="backup-cifrado-pin"
          rotulo="PIN"
          valor={pin}
          visivel={pinVisivel}
          erro={erros.pin}
          acao={
            <BotaoMostrar
              visivel={pinVisivel}
              aoTrocar={() => setPinVisivel((v) => !v)}
              rotuloAria="Mostrar PIN"
              controles="backup-cifrado-pin"
            />
          }
          aoMudar={(valor) => {
            setPin(valor);
            setErros((e) => ({ ...e, pin: null, geral: null }));
          }}
        />
      )}
      {ajudaLigada ? (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-surface p-2.5">
          <button
            type="button"
            aria-disabled={exportar.isPending || undefined}
            onClick={aoGerarFrase}
            className={cn(BOTAO_SECUNDARIO, "w-fit")}
          >
            Gerar frase
          </button>
          <button
            type="button"
            disabled={!frase}
            onClick={aoCopiarFrase}
            className={cn(BOTAO_SECUNDARIO, "w-fit")}
          >
            Copiar frase
          </button>
          <button
            type="button"
            aria-disabled={exportar.isPending || undefined}
            onClick={() => aoAlternarAjuda(false)}
            className="inline-flex min-h-6 items-center text-xs text-fg-muted underline-offset-4 hover:text-fg hover:underline transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
          >
            Desligar ajuda da frase
          </button>
        </div>
      ) : (
        <div>
          <button
            type="button"
            aria-disabled={exportar.isPending || undefined}
            onClick={() => aoAlternarAjuda(true)}
            className="inline-flex min-h-6 items-center text-xs text-fg-muted underline-offset-4 hover:text-fg hover:underline transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
          >
            Ligar ajuda da frase
          </button>
        </div>
      )}
      {erros.geral && (
        <p role="alert" className="text-xs text-negative">
          {erros.geral}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-end gap-3">
        <span role="status" aria-live="polite" className="text-xs text-fg-muted">
          {exportar.isPending ? "Exportando…" : ""}
        </span>
        <button
          type="submit"
          aria-disabled={exportar.isPending || undefined}
          aria-busy={exportar.isPending || undefined}
          className={cn(pronto ? BOTAO_PRIMARIO : BOTAO_SECUNDARIO, exportar.isPending && "opacity-60")}
        >
          Exportar
        </button>
      </div>
    </form>
  );
}

function Testar({
  emVoo,
  aoMudarEmVoo,
  aoFechar,
  nomeInicial,
  aoExportar,
}: EtapaProps & { nomeInicial: string | null; aoExportar: () => void }) {
  const lista = useBackupsCifrados(true);
  const testar = useTestarBackupCifrado();
  const fraseRef = useRef<HTMLInputElement>(null);
  const [nome, setNome] = useState<string | null>(nomeInicial);
  const [frase, setFrase] = useState("");
  const [visivel, setVisivel] = useState(false);
  const [erroFrase, setErroFrase] = useState<string | null>(null);
  const [erroGeral, setErroGeral] = useState<string | null>(null);
  const backups = lista.data ?? [];
  const escolhido = nome ?? backups[0]?.nome ?? "";
  const formularioPronto = !lista.isPending && !lista.isError && backups.length > 0;

  useEffect(() => {
    if (formularioPronto) fraseRef.current?.focus();
  }, [formularioPronto]);

  function enviar() {
    if (emVoo.current || !escolhido) return;
    const problema = problemaDaFrase(frase);
    setErroFrase(problema);
    setErroGeral(null);
    if (problema) {
      fraseRef.current?.focus();
      return;
    }
    emVoo.current = true;
    aoMudarEmVoo(true);
    testar
      .mutateAsync({ nome: escolhido, fraseSenha: frase })
      .then(() => {
        avisarGravado("Restauração testada.");
        emVoo.current = false;
        aoFechar();
      })
      .catch((falha: unknown) => {
        const erro = comoErroDeProtecao(falha);
        if (ERROS_DA_FRASE.has(erro.codigo)) {
          setErroFrase(erro.mensagem);
          fraseRef.current?.focus();
        } else {
          setErroGeral(erro.mensagem);
        }
      })
      .finally(() => {
        if (!testar.isPending) testar.reset();
        emVoo.current = false;
        aoMudarEmVoo(false);
      });
  }

  if (lista.isPending) {
    return (
      <p role="status" aria-live="polite" className="text-sm text-fg-muted">
        Carregando…
      </p>
    );
  }
  if (lista.isError) return <p role="alert" className="text-sm text-negative">{lista.error.mensagem}</p>;
  if (backups.length === 0) {
    return (
      <div className="space-y-3">
        <p className="text-sm text-fg-muted">Nenhum backup cifrado ainda.</p>
        <button type="button" onClick={aoExportar} className={BOTAO_PRIMARIO}>
          Exportar backup…
        </button>
      </div>
    );
  }

  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        enviar();
      }}
    >
      <div className="space-y-1">
        <Label htmlFor="backup-cifrado-arquivo">Arquivo</Label>
        <select
          id="backup-cifrado-arquivo"
          value={escolhido}
          aria-disabled={testar.isPending || undefined}
          onChange={(e) => {
            if (emVoo.current) return;
            setNome(e.target.value);
          }}
          className={cn(SELECT_CAMPO, "font-mono")}
        >
          {backups.map((backup) => (
            <option key={backup.nome} value={backup.nome}>
              {backup.nome} · {formatarTamanho(backup.tamanhoBytes)}
            </option>
          ))}
        </select>
      </div>
      <CampoFrase
        campoRef={fraseRef}
        autoFocus
        id="backup-cifrado-frase"
        rotulo="Frase"
        valor={frase}
        visivel={visivel}
        erro={erroFrase}
        regra="A mesma frase usada ao exportar."
        acao={
          <BotaoMostrar
            visivel={visivel}
            aoTrocar={() => setVisivel((v) => !v)}
            controles="backup-cifrado-frase"
          />
        }
        aoMudar={(valor) => {
          setFrase(valor);
          setErroFrase(null);
          setErroGeral(null);
        }}
      />
      {erroGeral && (
        <p role="alert" className="text-xs text-negative">
          {erroGeral}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-end gap-3">
        <span role="status" aria-live="polite" className="text-xs text-fg-muted">
          {testar.isPending ? "Testando…" : ""}
        </span>
        <button
          type="submit"
          aria-disabled={testar.isPending || undefined}
          aria-busy={testar.isPending || undefined}
          className={cn(problemaDaFrase(frase) === null ? BOTAO_PRIMARIO : BOTAO_SECUNDARIO, testar.isPending && "opacity-60")}
        >
          Testar restauração
        </button>
      </div>
    </form>
  );
}

/** Diálogo do backup cifrado (P8 §5.2): exportar com frase repetida e testar a restauração de um arquivo da pasta. */
export function ModalBackupCifrado({ modo, idDoGatilho, aoFechar }: ModalBackupCifradoProps) {
  const emVoo = useRef(false);
  const agendarFoco = useAgendarTimeoutFoco();
  const [, setEmVoo] = useState(false);
  const [etapa, setEtapa] = useState<{ modo: ModoBackupCifrado; nome: string | null }>({ modo: modo ?? "exportar", nome: null });
  // Cada abertura começa na etapa pedida; ajustado na renderização para não piscar a etapa anterior.
  const [modoVisto, setModoVisto] = useState(modo);
  if (modo !== modoVisto) {
    setModoVisto(modo);
    if (modo) setEtapa({ modo, nome: null });
  }
  const aberto = modo !== null;

  function fechar() {
    // Esc e o X não fecham com o Rust trabalhando: o resultado ficaria sem ninguém para mostrar.
    if (emVoo.current) return;
    aoFechar();
    agendarFoco(() => document.getElementById(idDoGatilho)?.focus());
  }

  const titulo = etapa.modo === "exportar" ? "Exportar backup cifrado" : "Testar restauração";
  const descricao =
    etapa.modo === "exportar"
      ? "Gera um arquivo .planbak na pasta de backups cifrados. Sem a frase, ninguém abre o arquivo."
      : "Abre o arquivo numa cópia separada e confere o banco. O banco em uso não muda.";

  return (
    <Dialog open={aberto} onOpenChange={(abrir) => !abrir && fechar()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{titulo}</DialogTitle>
          <DialogDescription>{descricao}</DialogDescription>
        </DialogHeader>
        {aberto && etapa.modo === "exportar" && (
          <Exportar
            key="exportar"
            emVoo={emVoo}
            aoMudarEmVoo={setEmVoo}
            aoFechar={fechar}
            aoTestar={(nome) => setEtapa({ modo: "testar", nome })}
          />
        )}
        {aberto && etapa.modo === "testar" && (
          <Testar
            key={`testar-${etapa.nome ?? ""}`}
            emVoo={emVoo}
            aoMudarEmVoo={setEmVoo}
            aoFechar={fechar}
            nomeInicial={etapa.nome}
            aoExportar={() => setEtapa({ modo: "exportar", nome: null })}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
