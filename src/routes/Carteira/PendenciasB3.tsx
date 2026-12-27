import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { oferecerDesfazer } from "@/lib/desfazerProtecao";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useAberturaB3, useDesvincularB3, useVincularB3 } from "@/hooks/usePortfolioB3";
import { formatCentavos, formatVencimento, parseCentavosInput, parseMicrosInput } from "@/lib/format";
import { totalPendencias } from "@/lib/b3";
import { avisarErro, avisarGravado } from "@/lib/feedback";
import type { PendenciaIncompleto, PendenciaSemVinculo, RendaFixaAberta, StatusB3, TipoAtivo } from "@/types/domain";
import { NovoAtivoDialog } from "./NovoAtivoDialog";
import { usePrivacidade } from "@/hooks/usePrivacidade";

// Inferência inicial de tipo para novo ativo B3 sem forçar "acao" cegamente (Armadilha 195).
function inferirTipoInicialB3(classeB3: string, produtoB3?: string): TipoAtivo {
  const classe = classeB3.trim().toLowerCase();
  const produto = (produtoB3 ?? "").trim().toLowerCase();

  if (classe === "tesouro" || classe.includes("tesouro") || produto.includes("tesouro")) {
    return "tesouro_direto";
  }
  if (
    classe === "fii" ||
    classe.includes("fii") ||
    classe.includes("imobili") ||
    produto.includes("fii") ||
    produto.includes("fundo imobili")
  ) {
    return "fii";
  }
  if (classe === "bdr" || classe.includes("bdr") || produto.includes("bdr")) {
    return "bdr";
  }
  if (classe === "etf" || classe.includes("etf") || produto.includes("etf")) {
    return "etf_global";
  }
  if (classe === "cripto" || classe.includes("cripto")) {
    return "cripto";
  }
  const tickerMatch = produto.match(/\b([A-Z]{4}11)\b/i);
  if (tickerMatch) {
    return "fii";
  }
  return "acao";
}

function ItemSemVinculo({
  item,
  onNovoAtivo,
  onConcluir,
  onDesfazer,
}: {
  item: PendenciaSemVinculo;
  onNovoAtivo: (item: PendenciaSemVinculo) => void;
  onConcluir: () => void;
  onDesfazer: (chave: string) => Promise<void>;
}) {
  const [escolhaManual, setEscolhaManual] = useState<string | null>(null);
  const padrao = item.sugestoes[0]?.id ?? "__novo__";
  const manualValida =
    escolhaManual !== null &&
    (escolhaManual === "__novo__" ||
      escolhaManual === "__ignorar__" ||
      item.sugestoes.some((s) => s.id === escolhaManual));
  const escolha = manualValida ? escolhaManual : padrao;
  const vincular = useVincularB3();
  const emVoo = useRef(false);

  function handleLigar() {
    if (emVoo.current || vincular.isPending) return;
    if (escolha === "__novo__") {
      onNovoAtivo(item);
      return;
    }
    emVoo.current = true;
    const eraIgnorar = escolha === "__ignorar__";
    const ativoId = eraIgnorar ? null : escolha;
    vincular.mutate(
      { ativoChave: item.ativoChave, ativoId },
      {
        onSettled: () => {
          emVoo.current = false;
        },
        onSuccess: () => {
          const mensagem = eraIgnorar ? "Pendência oculta." : "Ligado";
          oferecerDesfazer(mensagem, () => onDesfazer(item.ativoChave));
          onConcluir();
        },
        onError: () => {
          avisarErro("Não foi possível ligar. Confira a conexão e tente de novo.");
        },
      },
    );
  }

  return (
    <li className="flex flex-wrap items-center justify-between gap-3 py-2.5">
      <p className="text-sm text-fg">
        Achei {item.produtoB3} na B3.
      </p>
      <div className="flex items-center gap-2">
        <label htmlFor={`select-${item.ativoChave}`} className="text-sm text-fg-muted">
          É qual destes?
        </label>
        <select
          id={`select-${item.ativoChave}`}
          aria-label="É qual destes?"
          value={escolha}
          onChange={(e) => setEscolhaManual(e.target.value)}
          className="h-8 rounded-lg border border-field-border bg-surface px-2.5 text-sm text-fg outline-none focus:border-cta focus-visible:ring-2 focus-visible:ring-cta/60 min-h-6"
        >
          {item.sugestoes.map((s) => (
            <option key={s.id} value={s.id}>
              {s.ticker}
            </option>
          ))}
          <option value="__novo__">Cadastrar novo</option>
          <option value="__ignorar__">Não mostrar na Carteira</option>
        </select>
        <Button
          variant="outline"
          size="sm"
          onClick={handleLigar}
          aria-disabled={vincular.isPending || undefined}
          aria-busy={vincular.isPending || undefined}
        >
          {vincular.isPending
            ? escolha === "__ignorar__"
              ? "Ocultando…"
              : "Ligando…"
            : escolha === "__novo__"
              ? "Cadastrar"
              : escolha === "__ignorar__"
                ? "Ocultar"
                : "Ligar"}
        </Button>
      </div>
    </li>
  );
}

type RascunhoSaldo = { quantidade: string; valorPago: string };

function ItemIncompleto({
  item,
  rascunho,
  onRascunho,
  onConcluir,
}: {
  item: PendenciaIncompleto;
  rascunho: RascunhoSaldo;
  onRascunho: (rascunho: RascunhoSaldo) => void;
  onConcluir: () => void;
}) {
  usePrivacidade();
  const { quantidade, valorPago } = rascunho;
  const [confirmando, setConfirmando] = useState(false);
  const [tentouSalvar, setTentouSalvar] = useState(false);
  const abertura = useAberturaB3();
  const botaoSalvarRef = useRef<HTMLButtonElement | null>(null);
  const qtdRef = useRef<HTMLInputElement | null>(null);
  const valorRef = useRef<HTMLInputElement | null>(null);
  const confirmandoAnterior = useRef(false);

  useEffect(() => {
    if (confirmandoAnterior.current && !confirmando) {
      botaoSalvarRef.current?.focus();
    }
    confirmandoAnterior.current = confirmando;
  }, [confirmando]);
  const emVoo = useRef(false);

  const desdeFormatado = formatVencimento(item.desde) ?? item.desde;

  const qtdMicros = parseMicrosInput(quantidade);
  const valorCentavos = parseCentavosInput(valorPago);
  const qtdValida = qtdMicros !== null && !isNaN(qtdMicros) && qtdMicros > 0;
  const valorValido = valorCentavos !== null && !isNaN(valorCentavos) && valorCentavos > 0;
  const valido = qtdValida && valorValido;
  const mostrarErro = tentouSalvar && !valido;
  const erroId = `erro-${item.ativoChave}`;

  const precoMedioCentavos = valido && qtdMicros ? Math.round((valorCentavos * 1_000_000) / qtdMicros) : 0;
  const precoMedioTexto = formatCentavos(precoMedioCentavos);
  const quantidadeTexto = quantidade.trim();

  function salvarSaldo() {
    if (emVoo.current || abertura.isPending) return;
    if (!valido) {
      setTentouSalvar(true);
      (!qtdValida ? qtdRef : valorRef).current?.focus();
      return;
    }
    setConfirmando(true);
  }

  function tratarEnter(e: ReactKeyboardEvent<HTMLInputElement>) {
    if (e.key !== "Enter") return;
    if (e.nativeEvent.isComposing || e.keyCode === 229 || e.repeat) return;
    e.preventDefault();
    salvarSaldo();
  }

  function confirmar() {
    if (emVoo.current || abertura.isPending) return;
    if (!valido) {
      setTentouSalvar(true);
      return;
    }
    emVoo.current = true;
    abertura
      .mutateAsync({
        ativoChave: item.ativoChave,
        data: item.desde,
        quantidadeMicros: qtdMicros!,
        valorCentavos: valorCentavos!,
      })
      .then(() => {
        onRascunho({ quantidade: "", valorPago: "" });
        avisarGravado("Saldo de abertura salvo.");
        onConcluir();
      })
      .catch(() => avisarErro("Não foi possível salvar o saldo. Tente de novo."))
      .finally(() => {
        emVoo.current = false;
        setConfirmando(false);
      });
  }

  return (
    <li className="flex flex-col gap-2 py-2.5">
      <p className="text-sm text-fg">
        A B3 mostra saídas de {item.ticker} sem as entradas. Quanto você tinha em {desdeFormatado} e quanto pagou?
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex items-center gap-1.5">
          <label htmlFor={`qtd-${item.ativoChave}`} className="text-sm text-fg-muted">
            Quantidade
          </label>
          <input
            ref={qtdRef}
            id={`qtd-${item.ativoChave}`}
            aria-label="Quantidade"
            type="text"
            value={quantidade}
            onChange={(e) => onRascunho({ ...rascunho, quantidade: e.target.value })}
            onKeyDown={tratarEnter}
            aria-invalid={mostrarErro && !qtdValida ? "true" : undefined}
            aria-describedby={mostrarErro ? erroId : undefined}
            className="h-8 w-24 rounded-lg border border-field-border bg-surface px-2.5 text-sm text-fg outline-none focus:border-cta focus-visible:ring-2 focus-visible:ring-cta/60 min-h-6"
          />
        </div>
        <div className="flex items-center gap-1.5">
          <label htmlFor={`val-${item.ativoChave}`} className="text-sm text-fg-muted">
            Valor pago
          </label>
          <input
            ref={valorRef}
            id={`val-${item.ativoChave}`}
            aria-label="Valor pago"
            type="text"
            value={valorPago}
            onChange={(e) => onRascunho({ ...rascunho, valorPago: e.target.value })}
            onKeyDown={tratarEnter}
            aria-invalid={mostrarErro && !valorValido ? "true" : undefined}
            aria-describedby={mostrarErro ? erroId : undefined}
            className="h-8 w-28 rounded-lg border border-field-border bg-surface px-2.5 text-sm text-fg outline-none focus:border-cta focus-visible:ring-2 focus-visible:ring-cta/60 min-h-6"
          />
        </div>
        <Button
          variant="outline"
          size="sm"
          ref={botaoSalvarRef}
          onClick={salvarSaldo}
          aria-disabled={abertura.isPending || undefined}
          aria-busy={abertura.isPending || undefined}
        >
          Salvar saldo
        </Button>
      </div>

      {mostrarErro && (
        <p id={erroId} role="alert" className="text-xs text-negative">
          Informe a quantidade e o valor pago, maiores que zero.
        </p>
      )}

      {confirmando && (
        <Dialog
          open={confirmando}
          onOpenChange={(a) => {
            if (!a && !emVoo.current && !abertura.isPending) setConfirmando(false);
          }}
        >
          <DialogContent role="alertdialog">
            <DialogHeader>
              <DialogTitle>Salvar saldo de abertura</DialogTitle>
              <DialogDescription>
                Saldo de abertura: {quantidadeTexto} por {formatCentavos(valorCentavos!)} em {desdeFormatado} (preço médio {precoMedioTexto}).
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button
                variant="outline"
                autoFocus
                onClick={() => {
                  if (!emVoo.current && !abertura.isPending) setConfirmando(false);
                }}
                aria-disabled={abertura.isPending || undefined}
              >
                Cancelar
              </Button>
              <Button
                onClick={confirmar}
                aria-disabled={abertura.isPending || undefined}
                aria-busy={abertura.isPending || undefined}
              >
                {abertura.isPending ? "Salvando…" : "Confirmar"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </li>
  );
}

function ItemRendaFixa({ item }: { item: RendaFixaAberta }) {
  usePrivacidade();
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
      <span className="text-fg">{item.produtoB3}</span>
      <span className="font-mono tabular-nums text-fg-muted">{formatCentavos(item.custoCentavos)}</span>
    </li>
  );
}

export function PendenciasB3({
  status,
  onSemPendencias,
}: {
  status: StatusB3;
  onSemPendencias?: () => void;
}) {
  const [rascunhos, setRascunhos] = useState<Record<string, { quantidade: string; valorPago: string }>>({});
  const [expandido, setExpandido] = useState(false);
  const [novoAtivoItem, setNovoAtivoItem] = useState<PendenciaSemVinculo | null>(null);
  const [focoPendente, setFocoPendente] = useState<{ chave: string; indice: number } | null>(null);
  const sectionRef = useRef<HTMLElement | null>(null);
  const listaRef = useRef<HTMLUListElement | null>(null);
  const desvincular = useDesvincularB3();
  const desfazendoRef = useRef(false);

  // Desfazer espera o resultado e guarda reentrada no pai, pois ItemSemVinculo desmonta ao concluir.
  const desfazerVinculo = useCallback(
    async (chave: string) => {
      if (desfazendoRef.current) return;
      desfazendoRef.current = true;
      try {
        await desvincular.mutateAsync(chave);
        avisarGravado("Vínculo desfeito.");
      } catch {
        avisarErro("Não foi possível desfazer. Tente ligar de novo.");
      } finally {
        desfazendoRef.current = false;
      }
    },
    [desvincular],
  );

  const todosItens = useMemo(
    () => [
      ...status.semVinculo.map((item) => ({
        tipo: "semVinculo" as const,
        chave: `sv-${item.ativoChave}`,
        item,
      })),
      ...status.incompletos.map((item) => ({
        tipo: "incompleto" as const,
        chave: `inc-${item.ativoChave}`,
        item,
      })),
      ...status.rendaFixaAberta.map((item) => ({
        tipo: "rendaFixa" as const,
        chave: `rf-${item.ativoChave}`,
        item,
      })),
    ],
    [status],
  );

  useEffect(() => {
    if (!focoPendente) return;
    if (todosItens.some((entry) => entry.chave === focoPendente.chave)) return;
    const indiceAlvo = focoPendente.indice;
    const rafId = window.requestAnimationFrame(() => {
      setFocoPendente(null);
      const lista = listaRef.current;
      if (!lista) {
        onSemPendencias?.();
        return;
      }
      const lis = Array.from(lista.children);
      let proximoFoco: HTMLElement | null = null;
      for (let i = indiceAlvo; i < lis.length; i++) {
        const candidato = lis[i].querySelector<HTMLElement>(
          'button:not([disabled]), select:not([disabled]), input:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])',
        );
        if (candidato) {
          proximoFoco = candidato;
          break;
        }
      }
      if (proximoFoco) {
        proximoFoco.focus();
      } else {
        sectionRef.current?.focus();
      }
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [focoPendente, todosItens, onSemPendencias]);

  if (totalPendencias(status) === 0) return null;

  const visiveis = expandido ? todosItens : todosItens.slice(0, 3);
  const restantes = todosItens.length - 3;

  return (
    <section
      ref={sectionRef}
      tabIndex={-1}
      aria-label="Pendências da B3"
      className="w-full focus:outline-none"
    >
      <ul ref={listaRef} id="pendencias-b3-lista" className="mt-2 divide-y divide-border/40 border-t border-border/40 pt-1">
        {visiveis.map((entry, indice) => {
          if (entry.tipo === "semVinculo") {
            return (
              <ItemSemVinculo
                key={entry.chave}
                item={entry.item}
                onNovoAtivo={(item) => setNovoAtivoItem(item)}
                onConcluir={() => setFocoPendente({ chave: entry.chave, indice })}
                onDesfazer={desfazerVinculo}
              />
            );
          }
          if (entry.tipo === "incompleto") {
            return (
              <ItemIncompleto
                key={entry.chave}
                item={entry.item}
                rascunho={rascunhos[entry.item.ativoChave] ?? { quantidade: "", valorPago: "" }}
                onRascunho={(novo) => {
                  setRascunhos((prev) => {
                    if (!novo.quantidade && !novo.valorPago) {
                      const { [entry.item.ativoChave]: _, ...resto } = prev;
                      return resto;
                    }
                    return { ...prev, [entry.item.ativoChave]: novo };
                  });
                }}
                onConcluir={() => setFocoPendente({ chave: entry.chave, indice })}
              />
            );
          }
          return <ItemRendaFixa key={entry.chave} item={entry.item} />;
        })}
      </ul>

      {todosItens.length > 3 && (
        <div className="pt-2">
          <Button variant="ghost" size="sm" onClick={() => setExpandido((atual) => !atual)}>
            {expandido ? "Ver menos" : `Ver mais ${restantes}`}
          </Button>
        </div>
      )}

      {novoAtivoItem && (
        <NovoAtivoDialog
          open
          onOpenChange={(open) => !open && setNovoAtivoItem(null)}
          tipoInicial={inferirTipoInicialB3(novoAtivoItem.classeB3, novoAtivoItem.produtoB3)}
        />
      )}
    </section>
  );
}
