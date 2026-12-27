import { memo, useCallback, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type Ref } from "react";
import { Link } from "react-router-dom";
import { CircleAlert } from "lucide-react";
import { CurrencyCell } from "@/components/currency-cell/CurrencyCell";
import { buttonVariants } from "@/components/ui/button";
import { usePrivacidade } from "@/hooks/usePrivacidade";
import { normalizarSiglaMes } from "@/hooks/useRenda";
import { valorExibido } from "@/lib/contas";
import { formatCentavos, MESES_LABEL, ORDEM_MESES } from "@/lib/format";
import { converterMesParaNumero } from "@/components/periodo/gradeMeses";
import { slugCategoria } from "@/lib/orcamento";
import type { ItemVencimento, LinhaOrcamento, ListaPorVencimento } from "@/lib/orcamento";
import { cn } from "@/lib/utils";
import type { ContaSaida } from "@/types/domain";
import { DetalheCategoria } from "./DetalheCategoria";
import { MetaRapidaInline } from "./MetaRapidaInline";
import { juntarNomes } from "./juntarNomes";
import { COLUNAS, COLUNAS_PRINCIPAL, ESTADO } from "./layoutTabela";

const SEM_CONTAS: ContaSaida[] = [];

export interface ListaVencimentosHandle {
  /** Leva o foco à linha da categoria e abre o detalhe dela («pedem você» do topo). */
  abrir: (categoria: string) => void;
}

function Disponivel({ linha }: { linha: LinhaOrcamento }) {
  if (linha.orcadoCentavos == null) {
    return (
      <span aria-hidden="true" className="justify-self-end rounded-pill border border-border px-3 py-1 text-sm text-fg-muted">
        sem meta
      </span>
    );
  }
  const saldo = linha.orcadoCentavos - linha.realizadoCentavos;
  return (
    <span
      className={cn(
        "justify-self-end rounded-pill border px-3 py-1 text-sm",
        saldo < 0 ? "border-negative text-fg" : saldo === 0 ? "border-border text-fg-muted" : "border-positive text-fg",
      )}
    >
      <CurrencyCell centavos={saldo} />
    </span>
  );
}

interface PropsLinha {
  item: ItemVencimento;
  /** Mês da lista em número (1–12): vencimento em outro mês mostra o mês junto do dia. */
  mesNumero: number;
  semValor: boolean;
  aberta: boolean;
  editando: boolean;
  tabulavel: boolean;
  /** Só as contas da categoria, e só com o detalhe aberto: fechado, nada muda a linha. */
  contas: ContaSaida[];
  hoje: Date;
  ano?: string;
  mes: string;
  onAlternar: (categoria: string) => void;
  onFocar: (categoria: string) => void;
  onIniciarEdicaoRapida: (categoria: string) => void;
  onFecharEdicaoRapida: (categoria: string, devolverFoco: boolean) => void;
  onAvancarSemMeta: (categoria: string) => void;
}

const Linha = memo(
  function Linha({
    item,
    mesNumero,
    semValor,
    aberta,
    editando,
    tabulavel,
    contas,
    hoje,
    ano,
    mes,
    onAlternar,
    onFocar,
    onIniciarEdicaoRapida,
    onFecharEdicaoRapida,
    onAvancarSemMeta,
  }: PropsLinha) {
    // A linha é `memo`: sem assinar, a meta («de R$ …») ficava à mostra ao ligar a privacidade.
    usePrivacidade();
    const { linha, vencimento } = item;
    const slug = slugCategoria(linha.categoria);
    const estado = ESTADO[linha.status];
    const Icone = estado.icone;
    const [, mm, dd] = vencimento ? vencimento.split("-").map(Number) : [];
    const outroMes = mm != null && mm !== mesNumero ? MESES_LABEL[ORDEM_MESES[mm - 1]]?.slice(0, 3).toLowerCase() : null;

    return (
      <li id={`orc-linha-${slug}`} className="flex flex-col">
        {editando ? (
          <MetaRapidaInline
            key={linha.categoria}
            item={item}
            mesNumero={mesNumero}
            semValor={semValor}
            ano={ano}
            mes={mes}
            onFechar={onFecharEdicaoRapida}
            onAvancarSemMeta={onAvancarSemMeta}
          />
        ) : (
          <div
            data-linha-categoria={linha.categoria}
            style={COLUNAS}
            className={cn(
              "flex min-h-14 flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-card border-l-2 px-2 py-2 text-left @lg:grid @lg:items-center @lg:gap-4",
              // Escolha C de 29/10: o filete âmbar marca a conta sem valor; nas outras fica invisível para o texto não pular.
              semValor ? "border-warning" : "border-transparent",
              aberta && "bg-surface",
            )}
          >
            <button
              type="button"
              data-categoria={linha.categoria}
              aria-expanded={aberta}
              aria-controls={aberta ? `orc-detalhe-${slug}` : undefined}
              tabIndex={tabulavel ? 0 : -1}
              style={COLUNAS_PRINCIPAL}
              className="flex min-h-14 min-w-0 flex-1 flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-card text-left outline-none hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-focus @lg:col-span-3 @lg:grid @lg:items-center @lg:gap-4"
              onFocus={() => onFocar(linha.categoria)}
              onClick={() => onAlternar(linha.categoria)}
            >
              <span className="flex shrink-0 flex-col items-center leading-none">
                {dd != null ? (
                  <span className="text-2xl font-semibold tabular-nums text-fg">{dd}</span>
                ) : (
                  <span aria-hidden="true" className="text-2xl text-fg-muted">
                    –
                  </span>
                )}
                {outroMes && <span className="text-xs text-fg-muted">{outroMes}</span>}
              </span>
              <span className="flex min-w-0 flex-1 basis-40 flex-col gap-1">
                <span className="truncate font-medium text-fg">{linha.categoria}</span>
                <span className="flex flex-wrap items-center gap-1 text-sm text-fg-muted">
                  <Icone className={cn("size-4", estado.cor)} aria-hidden />
                  {estado.rotulo}
                  {semValor && (
                    <span className="text-warning">
                      <span aria-hidden="true"> · </span>sem valor
                    </span>
                  )}
                </span>
              </span>
              {semValor && linha.realizadoCentavos === 0 ? (
                <span aria-hidden="true" className="justify-self-end text-fg-muted">
                  —
                </span>
              ) : (
                <CurrencyCell centavos={linha.realizadoCentavos} className="justify-self-end text-fg" />
              )}
            </button>
            <button
              type="button"
              data-editar-meta={linha.categoria}
              tabIndex={tabulavel ? 0 : -1}
              title="Clique para editar meta rápida"
              aria-label={
                linha.orcadoCentavos == null
                  ? `Criar meta de ${linha.categoria}`
                  : `Editar meta de ${linha.categoria}: ${formatCentavos(linha.orcadoCentavos)}`
              }
              className="inline-flex min-h-11 items-center justify-self-end cursor-pointer rounded-badge px-2 py-1 text-sm text-fg-muted outline-none hover:bg-surface-hover hover:text-fg hover:underline underline-offset-4 focus-visible:ring-2 focus-visible:ring-focus"
              onFocus={() => onFocar(linha.categoria)}
              onClick={() => onIniciarEdicaoRapida(linha.categoria)}
            >
              {linha.orcadoCentavos == null ? (
                "criar meta"
              ) : (
                <>
                  de <span className="tabular-nums">{formatCentavos(linha.orcadoCentavos)}</span>
                </>
              )}
            </button>
            <Disponivel linha={linha} />
          </div>
        )}
        {aberta && (
          <div id={`orc-detalhe-${slug}`} className="pt-2 pb-4 motion-safe:animate-in motion-safe:fade-in motion-safe:duration-150">
            <DetalheCategoria linha={linha} contas={contas} hoje={hoje} ano={ano} mes={mes} />
          </div>
        )}
      </li>
    );
  },
  (a, b) =>
    a.aberta === b.aberta &&
    a.editando === b.editando &&
    a.tabulavel === b.tabulavel &&
    a.semValor === b.semValor &&
    a.mesNumero === b.mesNumero &&
    a.contas === b.contas &&
    a.hoje === b.hoje &&
    a.ano === b.ano &&
    a.mes === b.mes &&
    a.onAlternar === b.onAlternar &&
    a.onFocar === b.onFocar &&
    a.onIniciarEdicaoRapida === b.onIniciarEdicaoRapida &&
    a.onFecharEdicaoRapida === b.onFecharEdicaoRapida &&
    a.onAvancarSemMeta === b.onAvancarSemMeta &&
    a.item.vencimento === b.item.vencimento &&
    a.item.linha.categoria === b.item.linha.categoria &&
    a.item.linha.orcadoCentavos === b.item.linha.orcadoCentavos &&
    a.item.linha.realizadoCentavos === b.item.linha.realizadoCentavos &&
    a.item.linha.status === b.item.linha.status,
);

function Divisor({ texto }: { texto: string }) {
  return (
    <li role="presentation" className="flex items-center gap-3 py-2 text-sm text-fg-muted">
      <span className="h-px flex-1 bg-border" aria-hidden />
      <span>{texto}</span>
      <span className="h-px flex-1 bg-border" aria-hidden />
    </li>
  );
}

function Grupo({ titulo }: { titulo: string }) {
  return (
    <li role="presentation" className="pt-4 pb-1 text-sm font-medium text-fg-muted">
      {titulo}
    </li>
  );
}

/**
 * N2 da aba (plano-redesenho-orcamentos.md §3.1/3.2): uma linha por categoria, pela data de
 * vencimento, com «hoje» entre o que venceu e o que vem. A lista é uma parada só de Tab
 * (roving tabindex): ↑ ↓ trocam de linha, Enter abre o detalhe embaixo dela, Esc fecha e
 * devolve o foco. Só um detalhe aberto por vez. Conta sem valor ficou fora da conta do
 * topo: o aviso no fim leva ao Extrato. `mes` é a chave de três letras (OUT).
 */
export function ListaVencimentos({
  ref,
  lista,
  contas,
  hoje,
  ano,
  mes,
}: {
  ref?: Ref<ListaVencimentosHandle>;
  lista: ListaPorVencimento;
  contas: ContaSaida[];
  hoje: Date;
  ano?: string;
  mes: string;
}) {
  usePrivacidade();
  const listaRef = useRef<HTMLUListElement>(null);
  const [aberta, setAberta] = useState<string | null>(null);
  const [ativa, setAtiva] = useState<string | null>(null);
  const [editandoRapido, setEditandoRapido] = useState<string | null>(null);
  const [soSemMeta, setSoSemMeta] = useState(false);
  const focoRetornoRef = useRef<string | null>(null);
  const siglaMes = normalizarSiglaMes(mes);
  const nomeMes = siglaMes ? MESES_LABEL[siglaMes].toLowerCase() : mes;
  const mesNumero = siglaMes ? ORDEM_MESES.indexOf(siglaMes) + 1 : converterMesParaNumero(mes);

  const { totalSemMeta, antes, depois, semData, semConta, ordem } = useMemo(() => {
    const baseOrdem = [...lista.antes, ...lista.depois, ...lista.semData, ...lista.semConta];
    const semMeta = (item: ItemVencimento) => item.linha.orcadoCentavos == null;
    const total = baseOrdem.filter(semMeta).length;
    const a = soSemMeta ? lista.antes.filter(semMeta) : lista.antes;
    const d = soSemMeta ? lista.depois.filter(semMeta) : lista.depois;
    const sd = soSemMeta ? lista.semData.filter(semMeta) : lista.semData;
    const sc = soSemMeta ? lista.semConta.filter(semMeta) : lista.semConta;
    return { totalSemMeta: total, antes: a, depois: d, semData: sd, semConta: sc, ordem: [...a, ...d, ...sd, ...sc] };
  }, [lista, soSemMeta]);
  const ordemRef = useRef(ordem);
  ordemRef.current = ordem;
  const tabulavel = ordem.some((i) => i.linha.categoria === ativa) ? ativa : (ordem[0]?.linha.categoria ?? null);

  const { contasPorCategoria, semValor, semValorLista } = useMemo(() => {
    const mapa = new Map<string, ContaSaida[]>();
    const conjunto = new Set<string>();
    for (const c of contas) {
      const categoria = c.categoria || "Outros";
      let grupo = mapa.get(categoria);
      if (!grupo) {
        grupo = [];
        mapa.set(categoria, grupo);
      }
      grupo.push(c);
      if (valorExibido(c, hoje) == null) conjunto.add(categoria);
    }
    return { contasPorCategoria: mapa, semValor: conjunto, semValorLista: Array.from(conjunto) };
  }, [contas, hoje]);

  const focarLinha = useCallback((categoria: string) => {
    listaRef.current?.querySelector<HTMLElement>(`button[data-categoria="${CSS.escape(categoria)}"]`)?.focus();
  }, []);

  useLayoutEffect(() => {
    const pendente = focoRetornoRef.current;
    if (!pendente || editandoRapido === pendente) return;
    focoRetornoRef.current = null;
    focarLinha(pendente);
  }, [editandoRapido, focarLinha]);

  const ordemAnteriorRef = useRef<string[]>([]);
  useLayoutEffect(() => {
    const ordemAtual = ordem.map((i) => i.linha.categoria);
    const anterior = ordemAnteriorRef.current;
    ordemAnteriorRef.current = ordemAtual;

    const abertaSumiu = aberta != null && !ordemAtual.includes(aberta);
    const ativaSumiu = ativa != null && !ordemAtual.includes(ativa);
    const editandoSumiu = editandoRapido != null && !ordemAtual.includes(editandoRapido);
    if (abertaSumiu) setAberta(null);
    if (editandoSumiu) setEditandoRapido(null);
    const perdida = abertaSumiu ? aberta : ativaSumiu ? ativa : null;
    if (!perdida) return;
    if (ativaSumiu) setAtiva(null);
    if (document.activeElement !== document.body) return;
    const idxAntigo = anterior.indexOf(perdida);
    if (idxAntigo === -1 || ordemAtual.length === 0) return;
    const vizinha = ordemAtual[Math.min(idxAntigo, ordemAtual.length - 1)];
    if (vizinha) focarLinha(vizinha);
  }, [ordem, aberta, ativa, editandoRapido, focarLinha]);
  const onAlternar = useCallback((categoria: string) => {
    setEditandoRapido(null);
    setAberta((atual) => (atual === categoria ? null : categoria));
  }, []);
  const onFocar = useCallback((categoria: string) => setAtiva(categoria), []);
  const onIniciarEdicaoRapida = useCallback((categoria: string) => {
    setAberta((atual) => (atual === categoria ? null : atual));
    setAtiva(categoria);
    setEditandoRapido(categoria);
  }, []);
  const onFecharEdicaoRapida = useCallback((categoria: string, devolverFoco: boolean) => {
    if (devolverFoco) focoRetornoRef.current = categoria;
    setEditandoRapido((atual) => (atual === categoria ? null : atual));
  }, []);
  const onAvancarSemMeta = useCallback((categoriaAtual: string) => {
    const idx = ordemRef.current.findIndex((i) => i.linha.categoria === categoriaAtual);
    const proxima = idx >= 0 ? ordemRef.current.slice(idx + 1).find((i) => i.linha.orcadoCentavos == null) : undefined;
    if (proxima) {
      setAtiva(proxima.linha.categoria);
      setEditandoRapido(proxima.linha.categoria);
    } else {
      focoRetornoRef.current = categoriaAtual;
      setEditandoRapido((atual) => (atual === categoriaAtual ? null : atual));
    }
  }, []);

  useImperativeHandle(
    ref,
    () => ({
      abrir(categoria) {
        setEditandoRapido(null);
        setAberta(categoria);
        setAtiva(categoria);
        const linha = document.getElementById(`orc-linha-${slugCategoria(categoria)}`);
        const semMovimento = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
        linha?.scrollIntoView({ block: "center", behavior: semMovimento ? "auto" : "smooth" });
        focarLinha(categoria);
      },
    }),
    [focarLinha],
  );

  function aoTeclar(evento: KeyboardEvent<HTMLUListElement>) {
    const alvo = evento.target as HTMLElement;
    const categoria = alvo.closest("li[id^='orc-linha-']")?.querySelector("button[data-categoria]")?.getAttribute("data-categoria");
    if (!categoria) return;
    // Esc do campo da meta desiste do valor (`preventDefault` lá); aqui fecha o detalhe.
    if (
      evento.key === "Escape" &&
      !evento.defaultPrevented &&
      !evento.nativeEvent.isComposing &&
      evento.keyCode !== 229 &&
      aberta === categoria
    ) {
      evento.preventDefault();
      setAberta(null);
      focarLinha(categoria);
      return;
    }
    if (alvo.getAttribute("data-categoria") == null && alvo.getAttribute("data-editar-meta") == null) return;
    if (evento.key !== "ArrowDown" && evento.key !== "ArrowUp") return;
    evento.preventDefault();
    const indice = ordem.findIndex((i) => i.linha.categoria === categoria);
    const proxima = ordem[indice + (evento.key === "ArrowDown" ? 1 : -1)];
    if (proxima) focarLinha(proxima.linha.categoria);
  }

  function linhas(itens: ItemVencimento[]) {
    return itens.map((item) => {
      const categoria = item.linha.categoria;
      const estaAberta = aberta === categoria;
      return (
        <Linha
          key={categoria}
          item={item}
          mesNumero={mesNumero}
          semValor={semValor.has(categoria)}
          aberta={estaAberta}
          editando={editandoRapido === categoria}
          tabulavel={tabulavel === categoria}
          contas={estaAberta ? (contasPorCategoria.get(categoria) ?? SEM_CONTAS) : SEM_CONTAS}
          hoje={hoje}
          ano={ano}
          mes={mes}
          onAlternar={onAlternar}
          onFocar={onFocar}
          onIniciarEdicaoRapida={onIniciarEdicaoRapida}
          onFecharEdicaoRapida={onFecharEdicaoRapida}
          onAvancarSemMeta={onAvancarSemMeta}
        />
      );
    });
  }

  return (
    <section aria-label="Categorias do mês" className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-1">
        <p className="text-xs text-fg-muted">Metas fixas mensais · valem para os próximos meses até remover</p>
        {(totalSemMeta > 0 || soSemMeta) && (
          <button
            type="button"
            aria-pressed={soSemMeta}
            className={cn(
              "rounded-pill border px-3 py-1 text-xs outline-none focus-visible:ring-2 focus-visible:ring-focus",
              soSemMeta ? "border-cta bg-surface text-fg" : "border-border text-fg-muted hover:bg-surface-hover hover:text-fg",
            )}
            onClick={() => setSoSemMeta((atual) => !atual)}
          >
            Só sem meta ({totalSemMeta})
          </button>
        )}
      </div>

      {soSemMeta && totalSemMeta === 0 ? (
        <div className="flex flex-wrap items-center gap-3 rounded-card border border-border px-4 py-4 text-sm text-fg-muted">
          <p>Todas as categorias já têm meta.</p>
          <button
            type="button"
            className="rounded-pill border border-border px-3 py-1 text-xs text-fg outline-none hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-focus"
            onClick={() => setSoSemMeta(false)}
          >
            Mostrar todas
          </button>
        </div>
      ) : (
        <ul ref={listaRef} className="@container flex flex-col" onKeyDown={aoTeclar}>
          {lista.divisor === "inicio" && <Divisor texto="o mês ainda não começou" />}
          {linhas(antes)}
          {lista.divisor === "hoje" && <Divisor texto={`hoje, ${hoje.getDate()} de ${nomeMes}`} />}
          {linhas(depois)}
          {lista.divisor === "fim" && <Divisor texto={`fim de ${nomeMes}`} />}
          {semData.length > 0 && <Grupo titulo="Sem data de vencimento" />}
          {linhas(semData)}
          {semConta.length > 0 && <Grupo titulo="Sem conta neste mês" />}
          {linhas(semConta)}
        </ul>
      )}

      {semValorLista.length > 0 && (
        <div className="flex flex-wrap items-center gap-3 text-sm text-fg">
          <CircleAlert className="size-4 text-warning" aria-hidden />
          <p>
            {juntarNomes(semValorLista)}{" "}
            {semValorLista.length === 1 ? "chegou sem valor e ficou fora da conta." : "chegaram sem valor e ficaram fora da conta."}
          </p>
          <Link to="/extrato" className={buttonVariants({ size: "sm", variant: "outline" })}>
            Abrir no Extrato
          </Link>
        </div>
      )}
    </section>
  );
}
