import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Check, LockKeyhole, Pencil, Trash2, TriangleAlert } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { CurrencyCell } from "@/components/currency-cell/CurrencyCell";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useContaRemoverArquivos, useFileOpen } from "@/hooks/useArquivos";
import { useAvulsoRemover } from "@/hooks/useAvulsos";
import { useDataSave } from "@/hooks/useContas";
import { usePrivacidade } from "@/hooks/usePrivacidade";
import {
  diasAteVencimento,
  ehAnulada,
  estaPaga,
  mostrarAvisoConfiancaBaixa,
  pagaPorComprovante,
  situacaoVencimento,
  temPdfComSenha,
  valorExibido,
  type SituacaoVencimento,
} from "@/lib/contas";
import { mensagemDeErro } from "@/lib/erros";
import { avisarErro, avisarGravado } from "@/lib/feedback";
import { oferecerDesfazer } from "@/lib/desfazerProtecao";
import { sufixoEncargo, valorDevido } from "@/lib/faixas";
import { formatCentavos, formatVencimento } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { ContaSaida } from "@/types/domain";
import { SECAO_SENHAS_PDF, type EstadoNavegacaoConfig } from "@/routes/Configuracoes/ancoras";
import { ArquivoMiniaturaBotao } from "./ArquivoMiniaturaBotao";
import { chaveCategoria, rotuloCategoria } from "./categoriasDoAno";
import { EditarContaDialog } from "./EditarContaDialog";

const ORDEM_SITUACAO: Record<SituacaoVencimento, number> = {
  vencida: 0,
  "em-breve": 1,
  "a-vencer": 2,
  paga: 3,
};

function ordemDaConta(conta: ContaSaida, hoje: Date): number {
  if (ehAnulada(conta)) return ORDEM_SITUACAO.paga;
  return ORDEM_SITUACAO[situacaoVencimento(conta.vencimento, estaPaga(conta), hoje)];
}

/** Situação primeiro (vencida no topo, paga no fim), depois vencimento; sem vencimento por último. */
function compararUrgencia(a: ContaSaida, b: ContaSaida, hoje: Date): number {
  const diff = ordemDaConta(a, hoje) - ordemDaConta(b, hoje);
  if (diff !== 0) return diff;
  if (a.vencimento == null && b.vencimento == null) return 0;
  if (a.vencimento == null) return 1;
  if (b.vencimento == null) return -1;
  return a.vencimento.localeCompare(b.vencimento);
}

interface ResumoCategoria {
  chave: string;
  /** `null` quando todas as abertas estão sem valor: «—», nunca R$ 0,00. */
  faltaPagar: number | null;
  pagas: number;
  total: number;
  vencidas: number;
  semValor: number;
  /** A conta mais urgente da categoria, para ordenar os cartões. */
  maisUrgente: ContaSaida;
}

function resumirPorCategoria(contas: ContaSaida[], hoje: Date): ResumoCategoria[] {
  const grupos = new Map<string, ContaSaida[]>();
  for (const conta of contas) {
    const chave = chaveCategoria(conta.categoria);
    const grupo = grupos.get(chave);
    if (grupo) grupo.push(conta);
    else grupos.set(chave, [conta]);
  }
  const resumos: ResumoCategoria[] = [];
  for (const [chave, grupo] of grupos) {
    let falta = 0;
    let abertasComValor = 0;
    let abertas = 0;
    let pagas = 0;
    let vencidas = 0;
    let semValor = 0;
    for (const conta of grupo) {
      const paga = estaPaga(conta);
      const anulada = ehAnulada(conta);
      const valor = valorExibido(conta, hoje);
      if (valor == null && !anulada) semValor += 1;
      if (paga) {
        pagas += 1;
        continue;
      }
      if (anulada) {
        continue;
      }
      abertas += 1;
      if (valor != null) {
        falta += valor;
        abertasComValor += 1;
      }
      if (situacaoVencimento(conta.vencimento, false, hoje) === "vencida") vencidas += 1;
    }
    const maisUrgente = [...grupo].sort((a, b) => compararUrgencia(a, b, hoje))[0];
    resumos.push({
      chave,
      faltaPagar: abertas > 0 && abertasComValor === 0 ? null : falta,
      pagas,
      total: grupo.filter((c) => !ehAnulada(c)).length,
      vencidas,
      semValor,
      maisUrgente,
    });
  }
  return resumos.sort(
    (a, b) =>
      compararUrgencia(a.maisUrgente, b.maisUrgente, hoje) ||
      rotuloCategoria(a.chave).localeCompare(rotuloCategoria(b.chave), "pt-BR"),
  );
}

/** Categoria aberta ao chegar no mês: a da conta aberta mais urgente; tudo pago = só cartões. */
function categoriaMaisUrgente(resumos: ResumoCategoria[]): string | null {
  const primeira = resumos[0];
  return primeira && !estaPaga(primeira.maisUrgente) && !ehAnulada(primeira.maisUrgente) ? primeira.chave : null;
}

function quandoVence(conta: ContaSaida, hoje: Date): string {
  if (ehAnulada(conta)) return "cancelada";
  if (estaPaga(conta)) {
    const data = formatVencimento(conta.dataPagamento ?? null);
    return data ? `paga em ${data}` : "paga";
  }
  if (!conta.vencimento) return "sem vencimento";
  const dias = diasAteVencimento(conta.vencimento, hoje);
  if (dias < -1) return `venceu há ${-dias} dias`;
  if (dias === -1) return "venceu ontem";
  if (dias === 0) return "vence hoje";
  if (dias === 1) return "vence amanhã";
  return `vence em ${dias} dias`;
}

type ChaveAlerta = "divergente" | "confianca" | "senha" | "sem-valor";

const FRASE_ALERTA: Record<ChaveAlerta, string> = {
  divergente: "Os arquivos trazem valores diferentes",
  confianca: "Leitura do valor com confiança baixa",
  senha: "PDF com senha",
  "sem-valor": "Sem valor: edite a conta para lançar",
};

/** Um estilo de alerta só: os quatro motivos viram ⚠ na linha e frase no detalhe. */
function alertasDa(conta: ContaSaida, hoje: Date): ChaveAlerta[] {
  const alertas: ChaveAlerta[] = [];
  if (conta.valoresDivergentes) alertas.push("divergente");
  if (mostrarAvisoConfiancaBaixa(conta, hoje)) alertas.push("confianca");
  if (temPdfComSenha(conta)) alertas.push("senha");
  else if (valorExibido(conta, hoje) == null) alertas.push("sem-valor");
  return alertas;
}

/** Leva à seção "Senhas de PDF" das Configurações (createHashRouter: nada de `<a href="#...">`). */
function AvisoPdfComSenha() {
  const navigate = useNavigate();
  const estado: EstadoNavegacaoConfig = { secao: SECAO_SENHAS_PDF };
  return (
    <button
      type="button"
      onClick={() => navigate("/configuracoes", { state: estado })}
      title="Configure a senha do emissor em Configurações › Senhas de PDF"
      className="inline-flex items-center gap-1 rounded-sm text-warning underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-cta/60"
    >
      <LockKeyhole className="size-3" aria-hidden />
      PDF com senha: cadastre a senha do emissor
    </button>
  );
}

const CartaoCategoria = memo(function CartaoCategoria({
  chave,
  faltaPagar,
  pagas,
  total,
  vencidas,
  semValor,
  aberta,
  onAlternar,
}: Omit<ResumoCategoria, "maisUrgente"> & { aberta: boolean; onAlternar: (chave: string) => void }) {
  const progresso = total > 0 ? Math.round((pagas / total) * 100) : 0;
  return (
    <button
      type="button"
      aria-pressed={aberta}
      onClick={() => onAlternar(chave)}
      className={cn(
        "flex flex-col gap-1 rounded-[var(--radius-card)] border border-border bg-surface p-3 text-left transition-colors duration-150 hover:bg-surface-hover outline-none focus-visible:ring-2 focus-visible:ring-cta/60",
        aberta && "border-cta",
      )}
    >
      <span className="font-medium text-fg">{rotuloCategoria(chave)}</span>
      <CurrencyCell centavos={faltaPagar} className="text-lg text-fg" />
      <span className="text-xs text-fg-muted">
        {pagas} de {total} {total === 1 ? "paga" : "pagas"}
      </span>
      {vencidas > 0 && (
        <span className="text-xs text-negative">
          {vencidas} {vencidas === 1 ? "vencida" : "vencidas"}
        </span>
      )}
      {semValor > 0 && (
        <span className="inline-flex items-center gap-1 text-xs text-warning">
          <TriangleAlert className="size-3" aria-hidden />
          {semValor} sem valor
        </span>
      )}
      <span aria-hidden className="mt-1 block h-1.5 w-full overflow-hidden rounded-full bg-surface-hover">
        <span className="block h-full rounded-full bg-positive" style={{ width: `${progresso}%` }} />
      </span>
    </button>
  );
});

/** Vencimento como a coluna antiga: comprovante, faixa vigente e a próxima, ou a data. */
function VencimentoDetalhado({ conta, hoje }: { conta: ContaSaida; hoje: Date }) {
  if (conta.origem === "comprovante" || conta.dataPagamento) {
    return <span>{conta.dataPagamento ? `pago em ${formatVencimento(conta.dataPagamento)}` : "comprovante"}</span>;
  }
  const devido = valorDevido(conta.faixas, hoje);
  if (devido?.proximaMudanca && devido.faixaAtual.ate != null) {
    return (
      <span className="flex flex-col">
        <span>
          até {formatVencimento(devido.faixaAtual.ate)} {formatCentavos(devido.valorCentavos)}
        </span>
        <span className="text-fg-muted">
          depois {formatCentavos(devido.proximaMudanca.valorCentavos)}
          {sufixoEncargo(devido.proximaMudanca.regra, formatCentavos)}
        </span>
      </span>
    );
  }
  return <span>{formatVencimento(devido?.faixaAtual.ate ?? conta.vencimento) ?? "—"}</span>;
}

function DetalheConta({
  id,
  conta,
  hoje,
  alertas,
  removendo,
  onEditar,
  onRemoverArquivos,
  onRemoverAvulso,
  onAbrirArquivo,
}: {
  id: string;
  conta: ContaSaida;
  hoje: Date;
  alertas: ChaveAlerta[];
  removendo: boolean;
  onEditar: (conta: ContaSaida) => void;
  onRemoverArquivos: (conta: ContaSaida) => void;
  onRemoverAvulso: (conta: ContaSaida) => void;
  onAbrirArquivo: (caminho: string) => void;
}) {
  // A faixa usa `formatCentavos` direto: sem assinar a privacidade, ela vazaria com a máscara ligada.
  usePrivacidade();
  // Agrupada por entidade ("Energia"), a conta perde o nome da empresa ("Light"): o documento devolve.
  const documento = conta.arquivos.find((a) => a.tipo === "documento") ?? conta.arquivos[0];
  const emissor = documento && documento.nomeExibicao !== conta.entidadeNome ? documento.nomeExibicao : null;

  return (
    <div id={id} className="flex flex-col gap-2 pb-3 pl-12 pr-2 text-sm">
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
        <dt className="text-fg-muted">Categoria</dt>
        <dd>{rotuloCategoria(chaveCategoria(conta.categoria))}</dd>
        {emissor && (
          <>
            <dt className="text-fg-muted">Documento</dt>
            <dd>{emissor}</dd>
          </>
        )}
        {conta.avulso && (
          <>
            <dt className="text-fg-muted">Origem</dt>
            <dd>Avulso</dd>
          </>
        )}
        <dt className="text-fg-muted">Vencimento</dt>
        <dd className="font-mono tabular-nums">
          <VencimentoDetalhado conta={conta} hoje={hoje} />
        </dd>
        {conta.origem === "manual" && (
          <>
            <dt className="text-fg-muted">Valor</dt>
            <dd>editado à mão</dd>
          </>
        )}
      </dl>
      {alertas.map((alerta) => (
        <p key={alerta} className="flex items-center gap-1.5 text-warning">
          <TriangleAlert className="size-4" aria-hidden />
          {alerta === "senha" ? <AvisoPdfComSenha /> : FRASE_ALERTA[alerta]}
        </p>
      ))}
      <div className="flex flex-wrap items-center gap-1">
        {conta.arquivos.map((arquivo) => (
          <ArquivoMiniaturaBotao
            key={arquivo.caminho}
            caminho={arquivo.caminho}
            nomeArquivo={arquivo.nomeArquivo}
            tipo={arquivo.tipo}
            onAbrir={onAbrirArquivo}
          />
        ))}
        <Button variant="outline" size="sm" onClick={() => onEditar(conta)} aria-label={`Editar ${conta.entidadeNome}`}>
          <Pencil />
          Editar
        </Button>
        {conta.arquivos.length > 0 && (
          <Button
            variant="ghost"
            size="sm"
            className="text-fg-muted hover:text-fg"
            aria-disabled={removendo}
            onClick={() => !removendo && onRemoverArquivos(conta)}
            aria-label={`Remover arquivos de ${conta.entidadeNome}`}
          >
            <Trash2 />
            Remover arquivos
          </Button>
        )}
        {conta.avulso && (
          <Button
            variant="ghost"
            size="sm"
            className="text-fg-muted hover:text-fg"
            aria-disabled={removendo}
            onClick={() => !removendo && onRemoverAvulso(conta)}
            aria-label={`Remover ${conta.entidadeNome}`}
          >
            <Trash2 />
            Remover
          </Button>
        )}
      </div>
    </div>
  );
}

interface LinhaContaProps {
  conta: ContaSaida;
  hoje: Date;
  salvando: boolean;
  removendo: boolean;
  aberta: boolean;
  onPagar: (conta: ContaSaida) => void;
  onAlternarDetalhe: (id: string) => void;
  onEditar: (conta: ContaSaida) => void;
  onRemoverArquivos: (conta: ContaSaida) => void;
  onRemoverAvulso: (conta: ContaSaida) => void;
  onAbrirArquivo: (caminho: string) => void;
}

const LinhaConta = memo(function LinhaConta({
  conta,
  hoje,
  salvando,
  removendo,
  aberta,
  onPagar,
  onAlternarDetalhe,
  onEditar,
  onRemoverArquivos,
  onRemoverAvulso,
  onAbrirArquivo,
}: LinhaContaProps) {
  const paga = estaPaga(conta);
  const anulada = ehAnulada(conta);
  const situacao = anulada ? "a-vencer" : situacaoVencimento(conta.vencimento, paga, hoje);
  const rotulo = anulada
    ? "Cancelada"
    : situacao === "paga"
      ? "Pago"
      : situacao === "vencida"
        ? "Vencida"
        : situacao === "em-breve"
          ? "Em breve"
          : "Pendente";
  const alertas = alertasDa(conta, hoje);
  const idDetalhe = `detalhe-conta-${conta.id}`;
  const comprovada = pagaPorComprovante(conta);

  return (
    <li data-conta-id={conta.id} className="border-b border-border">
      <div className="flex items-center gap-3 px-2 py-2">
        <button
          type="button"
          data-pilula-status=""
          aria-pressed={paga}
          aria-disabled={salvando || comprovada}
          aria-label={
            comprovada
              ? `${conta.entidadeNome}: paga pelo comprovante.`
              : anulada
                ? `${conta.entidadeNome}: cancelada. Clique para marcar como ${paga ? "pendente" : "paga"}.`
                : `${conta.entidadeNome}: ${rotulo.toLowerCase()}. Clique para marcar como ${paga ? "pendente" : "paga"}.`
          }
          onClick={() => onPagar(conta)}
          className={cn(
            "inline-flex size-7 shrink-0 items-center justify-center rounded-full border transition-colors duration-150 outline-none focus-visible:ring-2 focus-visible:ring-cta/60 aria-disabled:opacity-50",
            paga
              ? "border-transparent bg-positive text-cta-foreground"
              : situacao === "vencida"
                ? "border-negative/60 text-transparent hover:text-fg-muted"
                : "border-border-hover text-transparent hover:text-fg-muted",
          )}
        >
          <Check className="size-4" aria-hidden />
        </button>
        <button
          type="button"
          aria-expanded={aberta}
          aria-controls={aberta ? idDetalhe : undefined}
          aria-label={`${conta.entidadeNome}${conta.parcela ? ` (${conta.parcela}x)` : ""} — ${quandoVence(conta, hoje)}. Detalhes`}
          onClick={() => onAlternarDetalhe(conta.id)}
          className="flex min-w-0 flex-1 flex-col rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-cta/60"
        >
          <span className={conta.naoClassificado ? "italic text-fg-muted" : paga || anulada ? "text-fg-muted" : "text-fg"}>
            {conta.entidadeNome}
            {conta.parcela ? ` (${conta.parcela}x)` : ""}
          </span>
          <span className={cn("text-xs", situacao === "vencida" ? "text-negative" : "text-fg-muted")}>
            {quandoVence(conta, hoje)}
          </span>
        </button>
        {alertas.length > 0 && (
          <TriangleAlert
            role="img"
            className="size-4 shrink-0 text-warning"
            aria-label={`Atenção: ${alertas.map((a) => FRASE_ALERTA[a]).join("; ")}`}
          />
        )}
        <CurrencyCell centavos={valorExibido(conta, hoje)} className={paga ? "text-fg-muted" : "text-fg"} />
      </div>
      {aberta && (
        <DetalheConta
          id={idDetalhe}
          conta={conta}
          hoje={hoje}
          alertas={alertas}
          removendo={removendo}
          onEditar={onEditar}
          onRemoverArquivos={onRemoverArquivos}
          onRemoverAvulso={onRemoverAvulso}
          onAbrirArquivo={onAbrirArquivo}
        />
      )}
    </li>
  );
});

/** Caixas de pagar na ordem visual: a âncora da navegação ↑/↓ entre contas. */
function caixasDaLista(lista: HTMLElement | null): HTMLElement[] {
  return lista ? Array.from(lista.querySelectorAll<HTMLElement>("[data-pilula-status]")) : [];
}

const DESTINO_DA_TECLA: Record<string, (atual: number, total: number) => number> = {
  ArrowDown: (atual) => atual + 1,
  ArrowUp: (atual) => atual - 1,
  Home: () => 0,
  End: (_atual, total) => total - 1,
};

/**
 * Contas do mês por categoria: cartões com o que falta pagar e, abaixo, a lista
 * da categoria aberta com a caixa de pagar. Com filtro ativo (`filtradas`), os
 * cartões saem e a lista mostra o resultado de todas as categorias.
 */
export const ContasPorCategoria = memo(function ContasPorCategoria({
  contas,
  filtradas = null,
  hoje,
  chavePeriodo = "",
  manterOrdem = false,
}: {
  contas: ContaSaida[];
  /** Resultado dos filtros; `null` = sem filtro ativo. */
  filtradas?: ContaSaida[] | null;
  hoje: Date;
  /** Mês aberto: a categoria escolhida vale só para ele. */
  chavePeriodo?: string;
  /** Ordem escolhida nos filtros: a lista mostra como veio, sem reagrupar por situação. */
  manterOrdem?: boolean;
}) {
  usePrivacidade();
  const queryClient = useQueryClient();
  const [contaEditando, setContaEditando] = useState<ContaSaida | null>(null);
  const [contaRemovendoArquivos, setContaRemovendoArquivos] = useState<ContaSaida | null>(null);
  const [contaRemovendoAvulso, setContaRemovendoAvulso] = useState<ContaSaida | null>(null);
  const [detalhesAbertos, setDetalhesAbertos] = useState<ReadonlySet<string>>(() => new Set());
  const [escolha, setEscolha] = useState<{ periodo: string; categoria: string | null } | null>(null);
  const [removendoIds, setRemovendoIds] = useState<ReadonlySet<string>>(() => new Set());
  const fileOpen = useFileOpen();
  const contaRemoverArquivos = useContaRemoverArquivos();
  const avulsoRemover = useAvulsoRemover();
  const dataSave = useDataSave();

  const cartoesRef = useRef<HTMLDivElement>(null);
  const listaRef = useRef<HTMLUListElement>(null);
  /** Posição da caixa que tinha o foco ao marcar: a conta paga desce, o foco fica. */
  const focoNaPosicao = useRef<number | null>(null);
  /** Guarda síncrona contra clique duplo: `isPending` só muda no render seguinte. */
  const emVoo = useRef(new Set<string>());
  /** Guarda síncrona de remoções em voo por `conta.id` (arquivos ou avulso). */
  const removendoEmVoo = useRef(new Set<string>());

  const fileOpenMutate = fileOpen.mutate;
  // `mutateAsync` + promessa: com cliques rápidos o `mutate` seguinte
  // descartaria o onSuccess/onError do anterior e a falha sumiria calada.
  const dataSaveAsync = dataSave.mutateAsync;
  const salvandoId = dataSave.isPending ? dataSave.variables?.id : undefined;

  const resumos = useMemo(() => resumirPorCategoria(contas, hoje), [contas, hoje]);

  // A categoria mais urgente abre sozinha uma vez por mês e fica: quitar a última
  // dela não pode pular a lista para outra categoria debaixo do foco.
  const categoriaAberta = escolha?.periodo === chavePeriodo ? escolha.categoria : categoriaMaisUrgente(resumos);
  useEffect(() => {
    if (escolha?.periodo !== chavePeriodo && contas.length > 0) {
      setEscolha({ periodo: chavePeriodo, categoria: categoriaAberta });
    }
  }, [escolha?.periodo, chavePeriodo, contas.length, categoriaAberta]);

  const alternarCategoria = useCallback(
    (chave: string) =>
      setEscolha((atual) => ({ periodo: chavePeriodo, categoria: atual?.categoria === chave ? null : chave })),
    [chavePeriodo],
  );

  const alternarDetalhe = useCallback((id: string) => {
    setDetalhesAbertos((atual) => {
      const novo = new Set(atual);
      if (novo.has(id)) novo.delete(id);
      else novo.add(id);
      return novo;
    });
  }, []);

  const guardarFocoNaPosicao = useCallback((idConta?: string) => {
    const caixas = caixasDaLista(listaRef.current);
    let indice = -1;
    if (idConta) {
      indice = caixas.findIndex((c) => c.closest("[data-conta-id]")?.getAttribute("data-conta-id") === idConta);
    }
    if (indice < 0) {
      indice = caixas.findIndex((c) => c === document.activeElement || c.contains(document.activeElement));
    }
    if (indice < 0 && document.activeElement) {
      const linha = document.activeElement.closest("[data-conta-id]");
      if (linha) {
        indice = caixas.findIndex((c) => linha.contains(c));
      }
    }
    if (indice >= 0) focoNaPosicao.current = indice;
  }, []);

  const abrirArquivo = useCallback(
    (caminho: string) => {
      fileOpenMutate(caminho, {
        onSuccess: (resultado) => {
          if (!resultado.ok) avisarErro(resultado.erro ?? "Não foi possível abrir o arquivo.");
        },
        onError: (erro) => avisarErro(`Não foi possível abrir o arquivo: ${mensagemDeErro(erro)}`),
      });
    },
    [fileOpenMutate],
  );

  const desfazerPagamento = useCallback(
    async (conta: ContaSaida) => {
      // Dentro dos 5 s a conta pode já ter voltado a pendente por outro clique: aí não regrava.
      const atual = queryClient
        .getQueriesData<ContaSaida[]>({ queryKey: ["scan", "month"] })
        .flatMap(([, dados]) => dados ?? [])
        .find((c) => c.id === conta.id);
      if (!atual || !estaPaga(atual)) {
        avisarGravado(`"${conta.entidadeNome}" já está pendente.`);
        return;
      }
      if (pagaPorComprovante(atual)) {
        avisarGravado(`"${conta.entidadeNome}" já tem comprovante de pagamento.`);
        return;
      }
      try {
        await dataSaveAsync({ id: conta.id, patch: { status: "" } });
        avisarGravado(`"${conta.entidadeNome}" voltou a pendente`);
      } catch (erro) {
        avisarErro(`Não foi possível desfazer "${conta.entidadeNome}": ${mensagemDeErro(erro)}`);
      }
    },
    [queryClient, dataSaveAsync],
  );

  const pagar = useCallback(
    (conta: ContaSaida) => {
      if (emVoo.current.has(conta.id)) return;
      if (pagaPorComprovante(conta)) return;
      emVoo.current.add(conta.id);
      guardarFocoNaPosicao(conta.id);
      const paga = estaPaga(conta);
      dataSaveAsync({ id: conta.id, patch: { status: paga ? "" : "pago" } })
        .then(
          () => {
            if (paga) avisarGravado(`"${conta.entidadeNome}" voltou a pendente`);
            else oferecerDesfazer(`"${conta.entidadeNome}" marcada como paga`, () => desfazerPagamento(conta));
          },
          (erro: unknown) => {
            focoNaPosicao.current = null;
            avisarErro(`Não foi possível atualizar "${conta.entidadeNome}": ${mensagemDeErro(erro)}`);
          },
        )
        .finally(() => emVoo.current.delete(conta.id));
    },
    [dataSaveAsync, guardarFocoNaPosicao, desfazerPagamento],
  );

  const filtrando = filtradas !== null;
  const lista = useMemo(() => {
    const base = filtrando ? filtradas : contas.filter((c) => chaveCategoria(c.categoria) === categoriaAberta);
    if (manterOrdem) return base;
    return [...base].sort((a, b) => compararUrgencia(a, b, hoje));
  }, [filtrando, filtradas, contas, categoriaAberta, manterOrdem, hoje]);

  // Depois da reordenação (a paga vai para o fim), devolve o foco à mesma
  // posição; se a lista ficou vazia após remoção, leva para o 1º cartão,
  // para o botão de filtros ou para o 1º botão de MesVazio sem roubar foco de fora.
  useLayoutEffect(() => {
    const posicao = focoNaPosicao.current;
    if (posicao == null) return;
    focoNaPosicao.current = null;
    // Só recoloca o foco que ficou órfão ou ainda está na lista: nunca rouba o foco de quem saiu.
    const ativo = document.activeElement;
    const orfao = ativo == null || ativo === document.body || listaRef.current?.contains(ativo);
    if (!orfao) return;
    const caixas = caixasDaLista(listaRef.current);
    const alvo =
      caixas.length > 0
        ? caixas[Math.min(posicao, caixas.length - 1)]
        : filtrando
          ? document.querySelector<HTMLButtonElement>('button[aria-label="Filtrar contas"]')
          : (cartoesRef.current?.querySelector<HTMLButtonElement>("button") ??
            document.querySelector<HTMLButtonElement>("[data-mes-vazio] button"));
    alvo?.focus();
    const frameId = requestAnimationFrame(() => {
      const ativoRaf = document.activeElement;
      const orfaoRaf = ativoRaf == null || ativoRaf === document.body || listaRef.current?.contains(ativoRaf);
      if (orfaoRaf && (ativoRaf === document.body || !document.body.contains(ativoRaf))) {
        alvo?.focus();
      }
    });
    return () => cancelAnimationFrame(frameId);
  }, [lista, filtrando]);

  const aoTeclarNaLista = useCallback((evento: KeyboardEvent<HTMLUListElement>) => {
    if (evento.altKey || evento.ctrlKey || evento.metaKey || evento.shiftKey) return;
    const linha = (evento.target as HTMLElement).closest<HTMLElement>("[data-conta-id]");
    if (!linha) return;
    const caixas = caixasDaLista(listaRef.current);
    const atual = caixas.findIndex((c) => linha.contains(c));
    const destino = DESTINO_DA_TECLA[evento.key]?.(atual, caixas.length);
    if (destino == null) return;
    evento.preventDefault();
    caixas[Math.max(0, Math.min(destino, caixas.length - 1))]?.focus();
  }, []);

  const iniciarRemocao = useCallback((id: string) => {
    removendoEmVoo.current.add(id);
    setRemovendoIds((prev) => new Set(prev).add(id));
  }, []);

  const finalizarRemocao = useCallback((id: string) => {
    removendoEmVoo.current.delete(id);
    setRemovendoIds((prev) => {
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
  }, []);

  const solicitarRemoverArquivos = useCallback((conta: ContaSaida) => {
    if (removendoEmVoo.current.has(conta.id)) return;
    setContaRemovendoArquivos(conta);
  }, []);

  const solicitarRemoverAvulso = useCallback((conta: ContaSaida) => {
    if (removendoEmVoo.current.has(conta.id)) return;
    setContaRemovendoAvulso(conta);
  }, []);

  function removerArquivos(conta: ContaSaida) {
    if (removendoEmVoo.current.has(conta.id)) return;
    iniciarRemocao(conta.id);
    guardarFocoNaPosicao(conta.id);
    contaRemoverArquivos
      .mutateAsync(conta.arquivos.map((a) => a.caminho))
      .then((resultado) => {
        const n = resultado.removidos.length;
        if (n > 0) avisarGravado(`Arquivos de "${conta.entidadeNome}" movidos para a Lixeira do Windows.`);
        if (resultado.falhas.length > 0) {
          focoNaPosicao.current = null;
          avisarErro(`${resultado.falhas.length} arquivo(s) de "${conta.entidadeNome}" não foram removidos.`);
        } else if (!resultado.ok && n === 0) {
          focoNaPosicao.current = null;
          avisarErro(resultado.erro ?? "Não foi possível remover os arquivos.");
        }
      })
      .catch((erro) => {
        focoNaPosicao.current = null;
        avisarErro(`Não foi possível remover os arquivos: ${mensagemDeErro(erro)}`);
      })
      .finally(() => finalizarRemocao(conta.id));
  }

  function removerAvulso(conta: ContaSaida) {
    if (removendoEmVoo.current.has(conta.id)) return;
    iniciarRemocao(conta.id);
    guardarFocoNaPosicao(conta.id);
    avulsoRemover
      .mutateAsync(conta.id)
      .then((resultado) => {
        if (resultado.ok) {
          avisarGravado(`"${conta.entidadeNome}" removido.`);
        } else {
          focoNaPosicao.current = null;
          avisarErro(resultado.erro ?? "Não foi possível remover o lançamento.");
        }
      })
      .catch((erro) => {
        focoNaPosicao.current = null;
        avisarErro(`Não foi possível remover o lançamento: ${mensagemDeErro(erro)}`);
      })
      .finally(() => finalizarRemocao(conta.id));
  }

  const tituloLista = filtrando
    ? "Contas com esses filtros"
    : categoriaAberta !== null
      ? rotuloCategoria(categoriaAberta)
      : null;

  return (
    <>
      {!filtrando && (
        <div ref={cartoesRef} className="grid grid-cols-[repeat(auto-fit,minmax(10rem,1fr))] gap-3 py-3">
          {resumos.map((r) => (
            <CartaoCategoria
              key={r.chave}
              chave={r.chave}
              faltaPagar={r.faltaPagar}
              pagas={r.pagas}
              total={r.total}
              vencidas={r.vencidas}
              semValor={r.semValor}
              aberta={categoriaAberta === r.chave}
              onAlternar={alternarCategoria}
            />
          ))}
        </div>
      )}

      {tituloLista !== null && lista.length > 0 && (
        <section aria-label={filtrando ? tituloLista : `Contas de ${tituloLista}`} className="pt-1">
          <h2 className="px-2 pb-1 text-xs font-medium uppercase tracking-wider text-fg-muted">{tituloLista}</h2>
          <ul ref={listaRef} onKeyDown={aoTeclarNaLista} className="border-t border-border">
            {lista.map((conta) => (
              <LinhaConta
                key={conta.id}
                conta={conta}
                hoje={hoje}
                salvando={salvandoId === conta.id}
                removendo={removendoIds.has(conta.id)}
                aberta={detalhesAbertos.has(conta.id)}
                onPagar={pagar}
                onAlternarDetalhe={alternarDetalhe}
                onEditar={setContaEditando}
                onRemoverArquivos={solicitarRemoverArquivos}
                onRemoverAvulso={solicitarRemoverAvulso}
                onAbrirArquivo={abrirArquivo}
              />
            ))}
          </ul>
        </section>
      )}

      {contaEditando && (
        <EditarContaDialog
          key={contaEditando.id}
          conta={contaEditando}
          open
          onOpenChange={(open) => !open && setContaEditando(null)}
        />
      )}

      <ConfirmDialog
        open={contaRemovendoArquivos !== null}
        onOpenChange={(open) => !open && setContaRemovendoArquivos(null)}
        title="Remover arquivos"
        description={
          contaRemovendoArquivos
            ? `Mover ${contaRemovendoArquivos.arquivos.length} arquivo(s) de "${contaRemovendoArquivos.entidadeNome}" para a Lixeira?`
            : ""
        }
        confirmLabel="Mover para a lixeira"
        onConfirm={() => contaRemovendoArquivos && removerArquivos(contaRemovendoArquivos)}
      />

      <ConfirmDialog
        open={contaRemovendoAvulso !== null}
        onOpenChange={(open) => !open && setContaRemovendoAvulso(null)}
        title="Remover lançamento"
        description={
          contaRemovendoAvulso
            ? `Remover o lançamento "${contaRemovendoAvulso.entidadeNome}"? Não dá para desfazer.`
            : ""
        }
        confirmLabel="Remover"
        onConfirm={() => contaRemovendoAvulso && removerAvulso(contaRemovendoAvulso)}
      />
    </>
  );
});
