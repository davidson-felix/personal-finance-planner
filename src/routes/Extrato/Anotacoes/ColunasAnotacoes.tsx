import { memo, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { ArrowRight, ChevronLeft, Minus, Pencil, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { CurrencyCell } from "@/components/currency-cell/CurrencyCell";
import type { DocumentoAnotacoes, ItemAnotacao, ParcelaAnotacao, StatusAnotacao } from "@/types/domain";
import { cn } from "@/lib/utils";
import { colunasDasAnotacoes, destinosDe, type ChaveColuna, type ColunaAnotacoes } from "./colunasDasAnotacoes";

const VAZIO: Record<ChaveColuna, string> = {
  buscar: "Nada para buscar.",
  pagar: "Nada para pagar.",
  pago: "Nenhuma conta paga ainda.",
};

const ROTULO_COLUNA: Record<ChaveColuna, string> = { buscar: "Buscar", pagar: "Pagar", pago: "Pago" };

/** ↑/↓/Home/End entre os cartões, na ordem do DOM (a primeira ação de cada cartão leva o `data-foco-cartao`). */
function moverFocoEntreCartoes(evento: KeyboardEvent<HTMLElement>) {
  if (evento.altKey || evento.ctrlKey || evento.metaKey || evento.shiftKey) return;
  const alvos = Array.from(evento.currentTarget.querySelectorAll<HTMLElement>("[data-foco-cartao]"));
  const cartao = (evento.target as HTMLElement).closest("[data-cartao-anotacao]");
  const atual = alvos.findIndex((a) => a.closest("[data-cartao-anotacao]") === cartao);
  if (atual < 0) return;
  const destino =
    evento.key === "ArrowDown"
      ? atual + 1
      : evento.key === "ArrowUp"
        ? atual - 1
        : evento.key === "Home"
          ? 0
          : evento.key === "End"
            ? alvos.length - 1
            : null;
  if (destino == null) return;
  evento.preventDefault();
  alvos[Math.max(0, Math.min(destino, alvos.length - 1))]?.focus();
}

/** Enter segurado repete o clique e o foco já migrou para a próxima ação: cada Enter vale uma ação só. */
function semRepetir(evento: KeyboardEvent<HTMLElement>) {
  if (evento.repeat) evento.preventDefault();
}

type Mover = (item: ItemAnotacao, status: StatusAnotacao | null) => void;
type DefinirParcela = (item: ItemAnotacao, parcela: ParcelaAnotacao | null) => void;
type EditarItem = (item: ItemAnotacao, texto: string) => Promise<boolean>;

const RE_PARCELA_TEXTO = /\(\d+\s*\/\s*\d+\)/;
const RE_PARCELA_EXTRAIR = /\((\d+)\s*\/\s*(\d+)\)/;

function sincronizarParcelaNoTexto(texto: string, atualStr: string, totalStr: string): string {
  const aTrim = atualStr.trim();
  const tTrim = totalStr.trim();
  if (aTrim === "" && tTrim === "") {
    return texto.replace(/\s*\(\d+\s*\/\s*\d+\)\s*/g, " ").replace(/\s{2,}/g, " ").trim();
  }
  if (/^\d+$/.test(aTrim) && /^\d+$/.test(tTrim)) {
    const atual = Number(aTrim);
    const total = Number(tTrim);
    if (total >= 2 && total <= 99 && atual >= 0 && atual <= total) {
      const novo = `(${atual}/${total})`;
      if (RE_PARCELA_TEXTO.test(texto)) {
        return texto.replace(RE_PARCELA_TEXTO, novo);
      }
      const base = texto.trim();
      return base ? `${base} ${novo}` : novo;
    }
  }
  return texto;
}

function validarEdicao(texto: string, atualStr: string, totalStr: string): string | null {
  if (!texto.trim()) return "Digite o texto da conta.";
  const aTrim = atualStr.trim();
  const tTrim = totalStr.trim();
  if ((aTrim !== "") !== (tTrim !== "")) {
    return "Informe parcela atual e total, ou limpe os dois campos.";
  }
  if (aTrim !== "" && tTrim !== "") {
    if (!/^\d+$/.test(aTrim) || !/^\d+$/.test(tTrim)) {
      return "Parcela inválida (use apenas números).";
    }
    const atual = Number(aTrim);
    const total = Number(tTrim);
    if (total < 2 || total > 99 || atual < 0 || atual > total) {
      return "Parcela inválida (use de 0 até o total, entre 2 e 99).";
    }
  }
  const matchTexto = RE_PARCELA_EXTRAIR.exec(texto);
  if (matchTexto) {
    const atualTexto = Number(matchTexto[1]);
    const totalTexto = Number(matchTexto[2]);
    if (totalTexto < 2 || totalTexto > 99 || atualTexto < 0 || atualTexto > totalTexto) {
      return "Parcela inválida (use de 0 até o total, entre 2 e 99).";
    }
  }
  return null;
}

/** Nome, dia e valor: não mudam quando só o `aria-disabled` do cartão muda, então não renderizam de novo. */
const DadosDaConta = memo(function DadosDaConta({ item, coluna }: { item: ItemAnotacao; coluna: ChaveColuna }) {
  return (
    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
      <span className={coluna === "pago" ? "text-fg-muted font-normal" : item.destaque ? "font-semibold text-fg" : "text-fg font-medium"}>
        {item.nome}
      </span>
      {item.dia != null && (
        <span className={item.atrasado ? "text-xs text-negative" : "text-xs text-fg-muted"}>
          {item.atrasado ? "venceu dia" : "dia"} {item.dia}
        </span>
      )}
      {item.valorCentavos != null && (
        <CurrencyCell
          centavos={item.valorCentavos}
          className={cn("ml-auto text-sm font-mono", coluna === "pago" ? "text-fg-muted" : "text-fg")}
        />
      )}
    </div>
  );
});

const SeloParcela = memo(function SeloParcela({
  item,
  emVoo,
  onDefinirParcela,
}: {
  item: ItemAnotacao;
  emVoo: boolean;
  onDefinirParcela?: DefinirParcela;
}) {
  const parcela = item.parcela ?? null;
  if (!parcela) return null;
  const ehUltima = parcela.atual >= parcela.total;
  const podeAjustarParcela = Boolean(onDefinirParcela) && !item.ambiguo;
  const bloqueiaVoltar = emVoo || parcela.atual <= 0;
  const bloqueiaAvancar = emVoo || parcela.atual >= parcela.total;

  return (
    <div
      className={cn(
        "inline-flex w-fit items-center gap-0.5 rounded-full border px-1.5 py-0.5 text-xs font-medium",
        ehUltima ? "border-positive/40 bg-positive/10 text-positive" : "border-cta/40 bg-cta/10 text-cta",
      )}
    >
      {podeAjustarParcela && (
        <button
          type="button"
          aria-disabled={bloqueiaVoltar}
          title={`Voltar parcela de ${item.nome}`}
          aria-label={`Voltar parcela de ${item.nome}`}
          onKeyDown={semRepetir}
          onClick={() =>
            !bloqueiaVoltar && onDefinirParcela?.(item, { atual: parcela.atual - 1, total: parcela.total })
          }
          className="inline-flex min-h-6 min-w-6 items-center justify-center rounded-full hover:bg-bg/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta/60 aria-disabled:opacity-40"
        >
          <Minus className="size-3" aria-hidden="true" />
        </button>
      )}
      <span className="px-1 font-mono tabular-nums">
        {ehUltima ? `${parcela.atual}/${parcela.total} · última` : `${parcela.atual}/${parcela.total}`}
      </span>
      {podeAjustarParcela && (
        <button
          type="button"
          aria-disabled={bloqueiaAvancar}
          title={`Avançar parcela de ${item.nome}`}
          aria-label={`Avançar parcela de ${item.nome}`}
          onKeyDown={semRepetir}
          onClick={() =>
            !bloqueiaAvancar && onDefinirParcela?.(item, { atual: parcela.atual + 1, total: parcela.total })
          }
          className="inline-flex min-h-6 min-w-6 items-center justify-center rounded-full hover:bg-bg/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta/60 aria-disabled:opacity-40"
        >
          <Plus className="size-3" aria-hidden="true" />
        </button>
      )}
    </div>
  );
});

const SomaDaColuna = memo(function SomaDaColuna({ centavos }: { centavos: number }) {
  return <CurrencyCell centavos={centavos} className="text-sm font-mono text-fg-muted" />;
});

const CartaoConta = memo(function CartaoConta({
  item,
  coluna,
  chaveContexto,
  emVoo,
  removendo,
  onMover,
  onRemover,
  onDefinirParcela,
  onEditar,
}: {
  item: ItemAnotacao;
  coluna: ChaveColuna;
  chaveContexto: string;
  emVoo: boolean;
  removendo: boolean;
  onMover: Mover;
  onRemover: (item: ItemAnotacao) => void;
  onDefinirParcela?: DefinirParcela;
  onEditar?: EditarItem;
}) {
  const { avancar, voltar } = destinosDe(item);
  const parcial = item.status === "parcial";
  // A primeira ação do cartão é onde o ↑/↓ pousa.
  const focoEm = avancar ? "avancar" : voltar ? "voltar" : "remover";

  const [editando, setEditando] = useState(false);
  const [textoEditado, setTextoEditado] = useState("");
  const [parcelaAtualStr, setParcelaAtualStr] = useState("");
  const [parcelaTotalStr, setParcelaTotalStr] = useState("");
  const [erroEdicao, setErroEdicao] = useState<string | null>(null);
  const idErroEdicao = useId();
  const inputTextoRef = useRef<HTMLInputElement>(null);
  const botaoEditarRef = useRef<HTMLButtonElement>(null);
  const focarInputAoAbrirRef = useRef(false);
  const devolverFocoAoBotaoRef = useRef(false);
  const contextoAnteriorRef = useRef(chaveContexto);

  useEffect(() => {
    if (contextoAnteriorRef.current === chaveContexto) return;
    contextoAnteriorRef.current = chaveContexto;
    devolverFocoAoBotaoRef.current = false;
    focarInputAoAbrirRef.current = false;
    setEditando(false);
    setErroEdicao(null);
  }, [chaveContexto]);

  useEffect(() => {
    if (editando && focarInputAoAbrirRef.current) {
      focarInputAoAbrirRef.current = false;
      inputTextoRef.current?.focus();
    } else if (!editando && devolverFocoAoBotaoRef.current) {
      devolverFocoAoBotaoRef.current = false;
      botaoEditarRef.current?.focus();
    }
  }, [editando]);

  function abrirEdicao() {
    setTextoEditado(item.textoEditavel ?? item.nome);
    setParcelaAtualStr(item.parcela ? String(item.parcela.atual) : "");
    setParcelaTotalStr(item.parcela ? String(item.parcela.total) : "");
    setErroEdicao(null);
    focarInputAoAbrirRef.current = true;
    devolverFocoAoBotaoRef.current = false;
    setEditando(true);
  }

  function cancelarEdicao(devolverFoco: boolean) {
    devolverFocoAoBotaoRef.current = devolverFoco;
    setEditando(false);
    setErroEdicao(null);
  }

  async function confirmarEdicao() {
    if (emVoo || !onEditar) return;
    const erro = validarEdicao(textoEditado, parcelaAtualStr, parcelaTotalStr);
    if (erro) {
      setErroEdicao(erro);
      inputTextoRef.current?.focus();
      return;
    }
    const ok = await onEditar(item, textoEditado.trim());
    if (ok) {
      cancelarEdicao(true);
    }
  }

  function teclarEdicao(evento: KeyboardEvent<HTMLElement>) {
    if (evento.defaultPrevented || evento.nativeEvent.isComposing || evento.keyCode === 229) return;
    if (evento.key === "Escape") {
      evento.preventDefault();
      evento.stopPropagation();
      if (!emVoo) cancelarEdicao(true);
    }
  }

  function teclarCampoEdicao(evento: KeyboardEvent<HTMLInputElement>) {
    if (evento.defaultPrevented || evento.nativeEvent.isComposing || evento.keyCode === 229 || evento.repeat) return;
    if (evento.key === "Enter") {
      evento.preventDefault();
      void confirmarEdicao();
    }
  }

  return (
    <div
      data-cartao-anotacao=""
      data-linha-anotacao={item.linha}
      className={cn(
        "flex flex-col gap-2 rounded-[var(--radius-card)] border border-border bg-bg p-2.5",
        coluna === "pago" && "text-fg-muted opacity-75",
      )}
    >
      <DadosDaConta item={item} coluna={coluna} />
      <SeloParcela item={item} emVoo={emVoo} onDefinirParcela={onDefinirParcela} />

      {item.ambiguo && (
        <span
          className="inline-flex h-6 w-fit items-center rounded-full border border-warning/40 px-2.5 text-xs font-medium text-warning"
          title="Esta linha tem mais de um status escrito. Edite o texto no arquivo para separar."
        >
          Conferir
          <span className="sr-only">: a linha tem mais de um status</span>
        </span>
      )}

      <div className="flex items-center gap-1.5">
        {avancar && (
          <Button
            size="default"
            aria-disabled={emVoo}
            data-foco-cartao={focoEm === "avancar" ? "" : undefined}
            aria-label={`${item.nome}: ${coluna === "buscar" ? "mover para Pagar" : "marcar como pago"}`}
            onKeyDown={semRepetir}
            onClick={() => !emVoo && onMover(item, avancar.status)}
          >
            {coluna === "buscar" ? "Mover para Pagar" : "Marcar como pago"}
            <ArrowRight aria-hidden />
          </Button>
        )}
        {coluna === "pagar" && !item.ambiguo && (
          <Button
            variant="outline"
            size="default"
            aria-pressed={parcial}
            aria-disabled={emVoo}
            aria-label={`${item.nome}: parcial`}
            className={cn(parcial && "border-warning/40 text-warning")}
            onKeyDown={semRepetir}
            onClick={() => !emVoo && onMover(item, parcial ? "falta" : "parcial")}
          >
            Parcial
          </Button>
        )}
        <span className="ml-auto flex items-center gap-0.5">
          {voltar && (
            <Button
              variant="ghost"
              size="icon"
              aria-disabled={emVoo}
              data-foco-cartao={focoEm === "voltar" ? "" : undefined}
              className="text-fg-muted hover:text-fg"
              title={`Voltar para ${ROTULO_COLUNA[voltar.coluna]}`}
              aria-label={`${item.nome}: voltar para ${ROTULO_COLUNA[voltar.coluna]}`}
              onKeyDown={semRepetir}
              onClick={() => !emVoo && onMover(item, voltar.status)}
            >
              <ChevronLeft aria-hidden="true" />
            </Button>
          )}
          {onEditar && !item.ambiguo && (
            <Button
              ref={botaoEditarRef}
              variant="ghost"
              size="icon"
              aria-disabled={emVoo || removendo}
              aria-expanded={editando}
              className="text-fg-muted hover:text-fg"
              title={`Editar ${item.nome}`}
              aria-label={`Editar ${item.nome}`}
              onKeyDown={semRepetir}
              onClick={() => !emVoo && !removendo && (editando ? cancelarEdicao(false) : abrirEdicao())}
            >
              <Pencil aria-hidden="true" />
            </Button>
          )}
          <Button
            variant="ghost"
            size="icon"
            aria-disabled={emVoo || removendo}
            data-foco-cartao={focoEm === "remover" ? "" : undefined}
            className="text-fg-muted hover:text-fg"
            title={`Remover ${item.nome}`}
            aria-label={`Remover ${item.nome}`}
            onKeyDown={semRepetir}
            onClick={() => !emVoo && !removendo && onRemover(item)}
          >
            <Trash2 aria-hidden="true" />
          </Button>
        </span>
      </div>
      {editando && (
        <div
          className="flex flex-col gap-2 rounded-lg border border-border bg-bg-elevated p-2.5"
          onKeyDown={teclarEdicao}
        >
          <Input
            ref={inputTextoRef}
            aria-label="Texto da conta"
            value={textoEditado}
            aria-invalid={Boolean(erroEdicao) || undefined}
            aria-describedby={erroEdicao ? idErroEdicao : undefined}
            onChange={(e) => {
              const novoTexto = e.target.value;
              setTextoEditado(novoTexto);
              const match = RE_PARCELA_EXTRAIR.exec(novoTexto);
              if (match) {
                setParcelaAtualStr(match[1]);
                setParcelaTotalStr(match[2]);
              } else if (
                RE_PARCELA_EXTRAIR.test(textoEditado) ||
                (parcelaAtualStr.trim() !== "" && parcelaTotalStr.trim() !== "")
              ) {
                setParcelaAtualStr("");
                setParcelaTotalStr("");
              }
              if (erroEdicao) setErroEdicao(null);
            }}
            onKeyDown={teclarCampoEdicao}
          />
          <div className="flex flex-wrap items-center gap-1.5 text-xs text-fg-muted">
            <span>Parcela:</span>
            <Input
              type="number"
              min={0}
              max={99}
              inputMode="numeric"
              aria-label="Parcela atual"
              placeholder="X"
              className="w-16 text-center font-mono"
              value={parcelaAtualStr}
              onChange={(e) => {
                const novoAtual = e.target.value;
                setParcelaAtualStr(novoAtual);
                setTextoEditado((prev) => sincronizarParcelaNoTexto(prev, novoAtual, parcelaTotalStr));
                if (erroEdicao) setErroEdicao(null);
              }}
              onKeyDown={teclarCampoEdicao}
            />
            <span aria-hidden="true">/</span>
            <Input
              type="number"
              min={2}
              max={99}
              inputMode="numeric"
              aria-label="Total de parcelas"
              placeholder="Y"
              className="w-16 text-center font-mono"
              value={parcelaTotalStr}
              onChange={(e) => {
                const novoTotal = e.target.value;
                setParcelaTotalStr(novoTotal);
                setTextoEditado((prev) => sincronizarParcelaNoTexto(prev, parcelaAtualStr, novoTotal));
                if (erroEdicao) setErroEdicao(null);
              }}
              onKeyDown={teclarCampoEdicao}
            />
          </div>
          {erroEdicao && (
            <p id={idErroEdicao} role="alert" className="text-xs text-warning">
              {erroEdicao}
            </p>
          )}
          <div className="flex items-center gap-1.5">
            <Button
              variant="outline"
              size="xs"
              className="min-h-7"
              aria-disabled={emVoo || undefined}
              aria-busy={emVoo || undefined}
              onClick={() => void confirmarEdicao()}
            >
              {emVoo ? "Salvando…" : "Salvar"}
            </Button>
            <Button
              variant="ghost"
              size="xs"
              className="min-h-7"
              aria-disabled={emVoo || undefined}
              onClick={() => !emVoo && cancelarEdicao(true)}
            >
              Cancelar
            </Button>
          </div>
        </div>
      )}
    </div>
  );
});

function linhaEstaEmVoo(linhaEmVoo: number | ReadonlySet<number> | null, linha: number): boolean {
  if (linhaEmVoo == null) return false;
  return typeof linhaEmVoo === "number" ? linhaEmVoo === linha : linhaEmVoo.has(linha);
}

function Coluna({
  coluna,
  chaveContexto,
  linhaEmVoo,
  removendo,
  formNovaConta,
  onMover,
  onRemover,
  onDefinirParcela,
  onEditar,
}: {
  coluna: ColunaAnotacoes;
  chaveContexto: string;
  linhaEmVoo: number | ReadonlySet<number> | null;
  removendo: boolean;
  formNovaConta?: ReactNode;
  onMover: Mover;
  onRemover: (item: ItemAnotacao) => void;
  onDefinirParcela?: DefinirParcela;
  onEditar?: EditarItem;
}) {
  const idTitulo = `anotacoes-coluna-${coluna.chave}`;
  const total = coluna.itens.length;
  return (
    <section aria-label={coluna.rotulo} className="flex flex-col gap-2 rounded-[var(--radius-card)] border border-border bg-surface p-3">
      <div className="flex items-baseline justify-between gap-2 mb-1">
        <h3 id={idTitulo} className="font-semibold text-fg text-sm">
          {coluna.rotulo} · {total}
        </h3>
        {coluna.somaCentavos != null && coluna.somaCentavos > 0 && (
          <SomaDaColuna centavos={coluna.somaCentavos} />
        )}
      </div>
      {coluna.chave === "buscar" && formNovaConta}
      {total === 0 ? (
        <p className="py-3 text-center text-sm text-fg-muted">{VAZIO[coluna.chave]}</p>
      ) : (
        coluna.itens.map((item) => (
          <CartaoConta
            key={item.linha}
            item={item}
            coluna={coluna.chave}
            chaveContexto={chaveContexto}
            emVoo={linhaEstaEmVoo(linhaEmVoo, item.linha)}
            removendo={removendo}
            onMover={onMover}
            onRemover={onRemover}
            onDefinirParcela={onDefinirParcela}
            onEditar={onEditar}
          />
        ))
      )}
    </section>
  );
}

/** As contas do mês em três colunas: Buscar (sem marca), Pagar (FALTA ou PARCIAL) e Pago (OK). */
export const ColunasAnotacoes = memo(function ColunasAnotacoes({
  doc,
  linhaEmVoo,
  removendo = false,
  formNovaConta,
  onMover,
  onRemover,
  onDefinirParcela,
  onEditar,
}: {
  doc: DocumentoAnotacoes;
  /** Linha(s) com gravação em andamento: o cartão fica `aria-disabled`. */
  linhaEmVoo: number | ReadonlySet<number> | null;
  /** Remoção em andamento: desabilita ações de remover até concluir. */
  removendo?: boolean;
  formNovaConta?: ReactNode;
  onMover: Mover;
  onRemover: (item: ItemAnotacao) => void;
  onDefinirParcela?: DefinirParcela;
  onEditar?: EditarItem;
}) {
  const colunas = useMemo(() => colunasDasAnotacoes(doc), [doc]);
  const chaveContexto = doc.competencia ? `${doc.competencia.ano}-${doc.competencia.mes}` : "";
  return (
    <div className="grid grid-cols-[repeat(auto-fit,minmax(15rem,1fr))] items-start gap-2.5" onKeyDown={moverFocoEntreCartoes}>
      {[colunas.buscar, colunas.pagar, colunas.pago].map((c) => (
        <Coluna
          key={c.chave}
          coluna={c}
          chaveContexto={chaveContexto}
          linhaEmVoo={linhaEmVoo}
          removendo={removendo}
          formNovaConta={formNovaConta}
          onMover={onMover}
          onRemover={onRemover}
          onDefinirParcela={onDefinirParcela}
          onEditar={onEditar}
        />
      ))}
    </div>
  );
});
