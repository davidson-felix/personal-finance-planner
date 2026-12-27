import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type MutableRefObject } from "react";
import { Command as CommandPrimitive } from "cmdk";
import { useNavigate } from "react-router-dom";
import {
  Calculator,
  FileDown,
  FolderOpen,
  LayoutGrid,
  Lock,
  PiggyBank,
  Plus,
  Receipt,
  Save,
  SearchIcon,
  Settings,
  Wallet,
  type LucideIcon,
} from "lucide-react";
import { avisarErro, avisarGravado } from "@/lib/feedback";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandItem,
  CommandList,
  CommandSeparator,
  CommandShortcut,
} from "@/components/ui/command";
import { useAvulsoCriar } from "@/hooks/useAvulsos";
import { usePastaAbrirMes } from "@/hooks/useArquivos";
import { useBackupEmAndamento, useBackupExecutar, useBackupStatus } from "@/hooks/useBackup";
import { useRelatorioExportarMes } from "@/hooks/useRelatorio";
import { useTravaDeEnvio } from "@/hooks/useAcaoInline";
import { usePinParaExportar } from "@/hooks/usePinParaExportar";
import { useScanMonth, useScanPeriodoAtual } from "@/hooks/useScan";
import { useSegurancaRead } from "@/hooks/useSeguranca";
import { formatCentavos, MESES_LABEL, parseLancamentoRapido } from "@/lib/format";
import { normalizarTexto } from "@/lib/normalizar";
import { marcarBloqueado } from "@/lib/trava";
import { valorExibido } from "@/lib/contas";
import { mensagemDeErro } from "@/lib/erros";
import { usePrivacidade } from "@/hooks/usePrivacidade";
import type { ContaSaida } from "@/types/domain";

const MAX_CONTAS_LISTADAS = 8;

const DESTINOS_NAVEGAR: readonly {
  id: string;
  label: string;
  value: string;
  rota: string;
  icone: LucideIcon;
}[] = [
  { id: "visao-geral", label: "Visão Geral", value: "Ir para Visão Geral", rota: "/", icone: LayoutGrid },
  { id: "extrato", label: "Extrato", value: "Ir para Extrato", rota: "/extrato", icone: Receipt },
  { id: "orcamentos", label: "Orçamentos", value: "Ir para Orçamentos", rota: "/orcamentos", icone: PiggyBank },
  { id: "carteira", label: "Carteira", value: "Ir para Carteira", rota: "/carteira", icone: Wallet },
  { id: "calculadoras", label: "Calculadoras", value: "Ir para Calculadoras", rota: "/calculadoras", icone: Calculator },
  { id: "configuracoes", label: "Configurações", value: "Ir para Configurações", rota: "/configuracoes", icone: Settings },
];

/** Pontua correspondência por prefixo (insensível a acento): 2 = começa com o termo; 1 = início de palavra; 0 = sem match. */
function pontuarPrefixo(texto: string, termoNorm: string): number {
  if (!termoNorm) return 1;
  const norm = normalizarTexto(texto);
  if (norm.startsWith(termoNorm)) return 2;
  if (norm.split(/\s+/).some((palavra) => palavra.startsWith(termoNorm))) return 1;
  return 0;
}

function pontuarConta(conta: ContaSaida, termoNorm: string): number {
  const pNome = pontuarPrefixo(conta.entidadeNome, termoNorm);
  if (pNome > 0) return pNome + 1;
  const pCat = pontuarPrefixo(conta.categoria, termoNorm);
  return pCat > 0 ? 1 : 0;
}

/** Destaca em `text-esmeralda-fg` o prefixo correspondente ao termo digitado. */
function RotuloDestacado({ texto, termo }: { texto: string; termo: string }) {
  const q = termo.trim();
  if (!q) return <span>{texto}</span>;
  const qNorm = normalizarTexto(q);
  if (!qNorm) return <span>{texto}</span>;

  if (normalizarTexto(texto).startsWith(qNorm)) {
    return (
      <span>
        <span className="font-semibold text-esmeralda-fg">{texto.slice(0, q.length)}</span>
        {texto.slice(q.length)}
      </span>
    );
  }

  const regexPalavra = /\S+/g;
  let match: RegExpExecArray | null;
  while ((match = regexPalavra.exec(texto)) !== null) {
    if (normalizarTexto(match[0]).startsWith(qNorm)) {
      const inicio = match.index;
      const fim = inicio + q.length;
      return (
        <span>
          {texto.slice(0, inicio)}
          <span className="font-semibold text-esmeralda-fg">{texto.slice(inicio, fim)}</span>
          {texto.slice(fim)}
        </span>
      );
    }
  }

  return <span>{texto}</span>;
}

function AnuncioBusca({
  termoBusca,
  temLancamento,
  textoLancamento,
  qtdTotal,
  carregandoContas,
  erroContas,
}: {
  termoBusca: string;
  temLancamento: boolean;
  textoLancamento: string | null;
  qtdTotal: number;
  carregandoContas: boolean;
  erroContas: boolean;
}) {
  let mensagem = "";
  if (termoBusca && !temLancamento && carregandoContas) {
    mensagem = "Carregando contas…";
  } else if (temLancamento && textoLancamento) {
    mensagem = textoLancamento;
  } else if (termoBusca && !erroContas) {
    mensagem =
      qtdTotal === 0
        ? "Nenhum resultado."
        : `${qtdTotal} ${qtdTotal === 1 ? "resultado disponível" : "resultados disponíveis"}.`;
  }

  return (
    <div role="status" aria-live="polite" className="sr-only">
      {mensagem}
    </div>
  );
}

export function CommandBarModal({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { executarComPin, dialogoPin } = usePinParaExportar();
  const gatilhoOriginalRef = useRef<HTMLElement | null>(null);
  const indoParaPinRef = useRef(false);
  const focoPinTimerRef = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (focoPinTimerRef.current !== null) {
        window.clearTimeout(focoPinTimerRef.current);
        focoPinTimerRef.current = null;
      }
    },
    [],
  );

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        {open && (
          <CommandBarModalAberto
            onOpenChange={onOpenChange}
            executarComPin={executarComPin}
            gatilhoOriginalRef={gatilhoOriginalRef}
            indoParaPinRef={indoParaPinRef}
            focoPinTimerRef={focoPinTimerRef}
          />
        )}
      </Dialog>
      {dialogoPin}
    </>
  );
}

function CommandBarModalAberto({
  onOpenChange,
  executarComPin,
  gatilhoOriginalRef,
  indoParaPinRef,
  focoPinTimerRef,
}: {
  onOpenChange: (open: boolean) => void;
  executarComPin: ReturnType<typeof usePinParaExportar>["executarComPin"];
  gatilhoOriginalRef: MutableRefObject<HTMLElement | null>;
  indoParaPinRef: MutableRefObject<boolean>;
  focoPinTimerRef: MutableRefObject<number | null>;
}) {
  usePrivacidade();
  const navigate = useNavigate();
  const [inputValue, setInputValue] = useState("");
  const [selectedItem, setSelectedItem] = useState("");
  // Captura o elemento focado uma única vez na montagem (transição false -> true),
  // antes de o Dialog mover o foco, sem mutar refs no corpo do render nem manter
  // ouvinte permanente de focusin no document.
  const [gatilhoDaAbertura] = useState<HTMLElement | null>(() => {
    const ativo = document.activeElement;
    return ativo instanceof HTMLElement && ativo !== document.body && !ativo.closest('[role="dialog"]')
      ? ativo
      : null;
  });

  useEffect(() => {
    indoParaPinRef.current = false;
    gatilhoOriginalRef.current = gatilhoDaAbertura;
  }, [gatilhoDaAbertura, gatilhoOriginalRef, indoParaPinRef]);

  const periodo = useScanPeriodoAtual();
  const contasQuery = useScanMonth(periodo.ano, periodo.mes, { enabled: true });
  const backupStatus = useBackupStatus();
  const seguranca = useSegurancaRead();

  const avulsoCriar = useAvulsoCriar();
  const lancando = useRef(false);
  const backupExecutar = useBackupExecutar();
  const backupEmAndamento = useBackupEmAndamento();
  const pastaAbrirMes = usePastaAbrirMes();
  const relatorioExportar = useRelatorioExportarMes();
  const travarAbrirPasta = useTravaDeEnvio();
  const travarExportarRelatorio = useTravaDeEnvio();
  const travarBackup = useTravaDeEnvio();

  const lancamento = useMemo(() => parseLancamentoRapido(inputValue), [inputValue]);
  const termoBusca = normalizarTexto(inputValue);
  const temPeriodo = periodo.ano !== undefined && periodo.mes !== undefined;
  const temLancamento = Boolean(lancamento && temPeriodo);

  const contasFiltradas = useMemo(() => {
    if (!termoBusca || lancamento) return [];
    const contas = contasQuery.data ?? [];
    return contas
      .map((conta) => ({ conta, score: pontuarConta(conta, termoBusca) }))
      .filter((entry) => entry.score > 0)
      .sort((a, b) => b.score - a.score)
      .map((entry) => entry.conta)
      .slice(0, MAX_CONTAS_LISTADAS);
  }, [contasQuery.data, termoBusca, lancamento]);

  const navegarFiltrados = useMemo(() => {
    if (temLancamento) return [];
    if (!termoBusca) return [...DESTINOS_NAVEGAR];
    return DESTINOS_NAVEGAR.map((item) => ({ item, score: pontuarPrefixo(item.label, termoBusca) }))
      .filter((entry) => entry.score > 0)
      .sort((a, b) => b.score - a.score)
      .map((entry) => entry.item);
  }, [temLancamento, termoBusca]);

  const podeFazerBackup =
    !backupStatus.isError &&
    backupStatus.data != null &&
    typeof backupStatus.data === "object" &&
    !Array.isArray(backupStatus.data);

  const mesLabel = periodo.mes ? (MESES_LABEL[periodo.mes] ?? periodo.mes) : null;

  const fecharEReset = useCallback(
    (next: boolean) => {
      onOpenChange(next);
      if (!next) {
        setInputValue("");
        setSelectedItem("");
      }
    },
    [onOpenChange],
  );

  function ir(rota: string) {
    navigate(rota);
    fecharEReset(false);
  }

  function confirmarLancamento() {
    // Enter repetido com a gravação em voo lançaria o mesmo avulso duas vezes. Ref, não
    // `isPending`: o status da mutation só chega ao render no tick seguinte.
    if (!lancamento || !periodo.ano || !periodo.mes || lancando.current) return;
    lancando.current = true;
    avulsoCriar.mutate(
      {
        valorCentavos: lancamento.valorCentavos,
        categoria: lancamento.categoria,
        ano: periodo.ano,
        mes: periodo.mes,
      },
      {
        onSuccess: (resultado) => {
          if (resultado.ok) {
            avisarGravado(`Lançamento de ${formatCentavos(lancamento.valorCentavos)} adicionado.`);
            fecharEReset(false);
          } else {
            avisarErro(resultado.erro ?? "Não foi possível lançar o avulso.");
          }
        },
        onError: (erro) => avisarErro(`Não foi possível lançar o avulso: ${mensagemDeErro(erro)}`),
        onSettled: () => {
          lancando.current = false;
        },
      },
    );
  }

  const { mutateAsync: executarBackupAsync } = backupExecutar;
  const fazerBackupAgora = useCallback(() => {
    if (backupEmAndamento) return;
    travarBackup((liberar) => {
      fecharEReset(false);
      executarBackupAsync(undefined)
        .then(() => avisarGravado("Backup concluído."))
        .catch((erro) => avisarErro(`Não foi possível fazer backup: ${mensagemDeErro(erro)}`))
        .finally(liberar);
    });
  }, [backupEmAndamento, travarBackup, fecharEReset, executarBackupAsync]);

  const travarAgora = useCallback(() => {
    marcarBloqueado();
    fecharEReset(false);
    navigate("/bloqueio", { replace: true });
  }, [fecharEReset, navigate]);

  const { mutateAsync: abrirPastaMesAsync } = pastaAbrirMes;
  const abrirPastaDoMes = useCallback(() => {
    if (!periodo.ano || !periodo.mes) return;
    const ano = periodo.ano;
    const mes = periodo.mes;
    travarAbrirPasta((liberar) => {
      abrirPastaMesAsync({ ano, mes })
        .then((resultado) => {
          if (resultado.ok) {
            fecharEReset(false);
          } else {
            avisarErro(resultado.erro ?? "Não foi possível abrir a pasta do mês.");
          }
        })
        .catch((erro: unknown) => {
          avisarErro(`Não foi possível abrir a pasta do mês: ${mensagemDeErro(erro)}`);
        })
        .finally(liberar);
    });
  }, [periodo.ano, periodo.mes, travarAbrirPasta, abrirPastaMesAsync, fecharEReset]);

  const segurancaAtivo = Boolean(seguranca.data?.ativo);
  const segurancaExportarPedePin = Boolean(seguranca.data?.exportarPedePin);
  const { mutateAsync: exportarRelatorioAsync, reset: resetarRelatorio } = relatorioExportar;
  const exportarRelatorioDoMes = useCallback(() => {
    if (!periodo.ano || !periodo.mes) return;
    const ano = periodo.ano;
    const mes = periodo.mes;
    const pedePin = segurancaAtivo && segurancaExportarPedePin;
    const gatilho = gatilhoOriginalRef.current ?? gatilhoDaAbertura;
    travarExportarRelatorio((liberar) => {
      if (pedePin) {
        indoParaPinRef.current = true;
      }
      fecharEReset(false);
      executarComPin((pin) => exportarRelatorioAsync({ ano, mes, formato: "txt", pin }))
        .then((resultado) => {
          if (!resultado) return;
          if (resultado.ok) avisarGravado("Relatório exportado.");
          else if (!resultado.cancelado) avisarErro(resultado.erro ?? "Não foi possível exportar o relatório.");
        })
        .catch((erro: unknown) => avisarErro(`Não foi possível exportar o relatório: ${mensagemDeErro(erro)}`))
        .finally(() => {
          indoParaPinRef.current = false;
          resetarRelatorio();
          liberar();
          if (pedePin && gatilho?.isConnected) {
            if (focoPinTimerRef.current !== null) {
              window.clearTimeout(focoPinTimerRef.current);
            }
            focoPinTimerRef.current = window.setTimeout(() => {
              focoPinTimerRef.current = null;
              if (gatilho.isConnected) gatilho.focus();
            }, 0);
          }
        });
    });
  }, [
    periodo.ano,
    periodo.mes,
    segurancaAtivo,
    segurancaExportarPedePin,
    gatilhoOriginalRef,
    gatilhoDaAbertura,
    indoParaPinRef,
    focoPinTimerRef,
    travarExportarRelatorio,
    fecharEReset,
    executarComPin,
    exportarRelatorioAsync,
    resetarRelatorio,
  ]);

  const acoesDisponiveis = useMemo(() => {
    const lista: {
      id: string;
      label: string;
      labelExibido: string;
      shortcut?: string;
      disabled: boolean;
      onSelect: () => void;
      icone: LucideIcon;
    }[] = [];

    if (podeFazerBackup) {
      lista.push({
        id: "backup",
        label: "Fazer backup agora",
        labelExibido: "Fazer backup agora",
        disabled: backupEmAndamento,
        onSelect: fazerBackupAgora,
        icone: Save,
      });
    }
    if (segurancaAtivo) {
      lista.push({
        id: "travar",
        label: "Travar agora",
        labelExibido: "Travar agora",
        disabled: false,
        onSelect: travarAgora,
        icone: Lock,
      });
    }
    if (temPeriodo) {
      lista.push({
        id: "pasta",
        label: "Abrir pasta do mês",
        labelExibido: pastaAbrirMes.isPending ? "Abrindo pasta…" : "Abrir pasta do mês",
        disabled: pastaAbrirMes.isPending,
        onSelect: abrirPastaDoMes,
        icone: FolderOpen,
      });
      lista.push({
        id: "relatorio",
        label: "Exportar relatório do mês",
        labelExibido: relatorioExportar.isPending ? "Exportando relatório…" : "Exportar relatório do mês",
        disabled: relatorioExportar.isPending,
        onSelect: exportarRelatorioDoMes,
        icone: FileDown,
      });
    }
    return lista;
  }, [
    podeFazerBackup,
    backupEmAndamento,
    fazerBackupAgora,
    segurancaAtivo,
    travarAgora,
    temPeriodo,
    pastaAbrirMes.isPending,
    abrirPastaDoMes,
    relatorioExportar.isPending,
    exportarRelatorioDoMes,
  ]);

  const acoesFiltradas = useMemo(() => {
    if (temLancamento) return [];
    if (!termoBusca) return acoesDisponiveis;
    return acoesDisponiveis
      .map((acao) => ({ acao, score: pontuarPrefixo(acao.label, termoBusca) }))
      .filter((entry) => entry.score > 0)
      .sort((a, b) => b.score - a.score)
      .map((entry) => entry.acao);
  }, [acoesDisponiveis, temLancamento, termoBusca]);

  // Ghost autocomplete por prefixo (prioridade: quem começa com as letras digitadas)
  const { melhorPrefixo, ghostRemainder } = useMemo(() => {
    if (!inputValue || inputValue.startsWith(" ") || !termoBusca || temLancamento) {
      return { melhorPrefixo: null as string | null, ghostRemainder: "" };
    }
    const candidatos = [
      ...contasFiltradas.map((c) => c.entidadeNome),
      ...navegarFiltrados.map((n) => n.label),
      ...acoesFiltradas.map((a) => a.label),
    ];
    const inputNorm = normalizarTexto(inputValue);
    const encontrado = candidatos.find(
      (label) =>
        normalizarTexto(label).startsWith(inputNorm) &&
        inputValue.length < label.length,
    );
    if (!encontrado) return { melhorPrefixo: null as string | null, ghostRemainder: "" };
    return {
      melhorPrefixo: encontrado,
      ghostRemainder: encontrado.slice(inputValue.length),
    };
  }, [inputValue, termoBusca, temLancamento, contasFiltradas, navegarFiltrados, acoesFiltradas]);

  const valoresVisiveis = useMemo(() => {
    if (lancamento && temPeriodo) return ["lancamento-rapido"];
    return [
      ...contasFiltradas.map((c) => `conta-${c.id}`),
      ...navegarFiltrados.map((n) => n.value),
      ...acoesFiltradas.map((a) => a.label),
    ];
  }, [lancamento, temPeriodo, contasFiltradas, navegarFiltrados, acoesFiltradas]);

  const valorSelecionado = valoresVisiveis.includes(selectedItem)
    ? selectedItem
    : (valoresVisiveis[0] ?? "");

  function alterarBusca(valor: string) {
    setInputValue(valor);
    setSelectedItem("");
  }

  function aoTeclarNoInput(event: KeyboardEvent<HTMLInputElement>) {
    if (
      event.key === "Tab" &&
      !event.shiftKey &&
      !event.altKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.nativeEvent.isComposing &&
      ghostRemainder &&
      melhorPrefixo
    ) {
      event.preventDefault();
      alterarBusca(melhorPrefixo);
    }
  }

  const carregandoContas = contasQuery.isLoading || periodo.isLoading;
  const erroContas = contasQuery.isError || Boolean(periodo.erro);
  const mostrarCarregandoContas = Boolean(termoBusca) && !temLancamento && carregandoContas;
  const mostrarErroContas = Boolean(termoBusca) && !temLancamento && erroContas;
  const totalSugestoes =
    (temLancamento ? 1 : 0) +
    contasFiltradas.length +
    navegarFiltrados.length +
    acoesFiltradas.length;
  const suprimirVazio =
    totalSugestoes > 0 || mostrarCarregandoContas || mostrarErroContas;
  const textoLancamento = temLancamento ? "Lançamento rápido disponível." : null;
  const mostrarAcoes = acoesFiltradas.length > 0;

  return (
    <DialogContent
      showCloseButton={false}
      finalFocus={() => (indoParaPinRef.current ? false : true)}
      className="max-w-container-busca sm:max-w-container-busca overflow-hidden border border-hairline-strong bg-bg-window p-0"
    >
          <DialogHeader className="sr-only">
            <DialogTitle>Central de Comandos</DialogTitle>
            <DialogDescription>Busque uma conta, lance um avulso ou execute uma ação.</DialogDescription>
          </DialogHeader>
          <Command
            label="Central de Comandos"
            vimBindings={false}
            shouldFilter={false}
            value={valorSelecionado}
            onValueChange={setSelectedItem}
            className="bg-bg-window [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-fg-subtle"
          >
            <div
              data-slot="command-input-wrapper"
              className="flex h-13 items-center gap-2.5 border-b border-hairline px-4"
            >
              <SearchIcon aria-hidden="true" className="size-4 shrink-0 text-fg-muted" />
              <div className="relative flex h-full flex-1 items-center">
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 flex items-center overflow-hidden whitespace-pre text-destaque"
                >
                  <span className="text-transparent">{inputValue}</span>
                  <span className="text-fg-subtle">{ghostRemainder}</span>
                </div>
                <CommandPrimitive.Input
                  data-slot="command-input"
                  placeholder="Buscar conta, lançar avulso (ex.: 120 mercado) ou executar uma ação…"
                  value={inputValue}
                  onValueChange={alterarBusca}
                  onKeyDown={aoTeclarNoInput}
                  className="relative z-10 h-full w-full bg-transparent text-destaque text-fg outline-none placeholder:text-fg-muted disabled:cursor-not-allowed disabled:opacity-50"
                />
              </div>
              <kbd className="shrink-0 rounded border border-hairline-strong bg-bg-elev px-1.5 py-0.5 font-mono text-selo text-fg-muted">
                ESC
              </kbd>
            </div>

        <AnuncioBusca
          termoBusca={termoBusca}
          temLancamento={temLancamento}
          textoLancamento={textoLancamento}
          qtdTotal={totalSugestoes}
          carregandoContas={carregandoContas}
          erroContas={erroContas}
        />

        <CommandList label="Comandos e contas">
          {!suprimirVazio && <CommandEmpty>Nenhum resultado.</CommandEmpty>}

          {mostrarCarregandoContas && (
            <p className="py-6 text-center text-sm text-fg-muted">Carregando contas…</p>
          )}

          {mostrarErroContas && (
            <p role="alert" className="py-6 text-center text-sm text-negative">
              Não foi possível carregar as contas do mês.
            </p>
          )}

          {lancamento && temPeriodo && (
            <CommandGroup heading="Lançamento rápido" forceMount>
              <CommandItem
                value="lancamento-rapido"
                forceMount
                disabled={avulsoCriar.isPending}
                onSelect={confirmarLancamento}
              >
                <Plus />
                {avulsoCriar.isPending ? (
                  "Lançando…"
                ) : (
                  <>
                    Lançar {formatCentavos(lancamento.valorCentavos)}
                    {lancamento.categoria ? ` · ${lancamento.categoria}` : ""}
                  </>
                )}
                {mesLabel && <CommandShortcut>{mesLabel}</CommandShortcut>}
              </CommandItem>
            </CommandGroup>
          )}

          {contasFiltradas.length > 0 && (
            <CommandGroup heading={mesLabel ? `Contas de ${mesLabel}` : "Contas"} forceMount>
              {contasFiltradas.map((conta) => (
                <CommandItem key={conta.id} value={`conta-${conta.id}`} forceMount onSelect={() => ir("/extrato")}>
                  <Receipt />
                  <RotuloDestacado texto={conta.entidadeNome} termo={inputValue} />
                  <CommandShortcut>
                    {formatCentavos(valorExibido(conta) ?? conta.previstoCentavos ?? 0)}
                  </CommandShortcut>
                </CommandItem>
              ))}
            </CommandGroup>
          )}

          {navegarFiltrados.length > 0 && (
            <>
              {contasFiltradas.length > 0 && <CommandSeparator />}
              <CommandGroup heading="Navegar">
                {navegarFiltrados.map((destino) => {
                  const Icone = destino.icone;
                  return (
                    <CommandItem key={destino.id} value={destino.value} onSelect={() => ir(destino.rota)}>
                      <Icone />
                      <RotuloDestacado texto={destino.label} termo={inputValue} />
                    </CommandItem>
                  );
                })}
              </CommandGroup>
            </>
          )}

          {mostrarAcoes && (
            <>
              {(contasFiltradas.length > 0 || navegarFiltrados.length > 0) && <CommandSeparator />}
              <CommandGroup heading="Ações">
                {acoesFiltradas.map((acao) => {
                  const Icone = acao.icone;
                  return (
                    <CommandItem
                      key={acao.id}
                      value={acao.label}
                      disabled={acao.disabled}
                      onSelect={acao.onSelect}
                    >
                      <Icone />
                      {acao.labelExibido === acao.label ? (
                        <RotuloDestacado texto={acao.label} termo={inputValue} />
                      ) : (
                        acao.labelExibido
                      )}
                      {acao.shortcut && <CommandShortcut>{acao.shortcut}</CommandShortcut>}
                    </CommandItem>
                  );
                })}
              </CommandGroup>
            </>
          )}
        </CommandList>

        <div className="flex items-center justify-between border-t border-hairline px-3.5 py-2 text-rotulo text-fg-muted">
          <span>↑↓ navegar · Tab completa prefixo · Enter abre</span>
          <span className="tabular-nums">
            {totalSugestoes} {totalSugestoes === 1 ? "sugestão" : "sugestões"}
          </span>
        </div>
          </Command>
    </DialogContent>
  );
}
