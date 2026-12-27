import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { Pencil } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ehCtrlZ } from "@/lib/desfazerProtecao";
import { mensagemDeErro } from "@/lib/erros";
import type { Pendente } from "@/hooks/useCaixaEntrada";
import { useGuardarHoleritesEmLote } from "@/hooks/useProventos";
import { linhasDoBruto } from "@/lib/contracheque";
import { cn } from "@/lib/utils";
import { formatCentavos, formatCentavosInputMilhar, ORDEM_MESES, parseCentavosInput } from "@/lib/format";
import type { ItemLoteHolerite, ResultadoLoteHolerite } from "@/types/proventos";

export interface ConferenciaEmLoteProps {
  contracheques: Pendente[];
  aoGuardados: (resultado: ResultadoLoteHolerite) => void;
  aoTirarDaCaixa: (p: Pendente) => Promise<void>;
}

interface AjusteContracheque {
  valorCentavos: number;
  mes: string;
  ano: string;
}

type CampoEdicao = "valor" | "mes";

interface ErroEdicao {
  campo: CampoEdicao;
  mensagem: string;
}

const ERRO_VALOR_INVALIDO = "Informe um valor líquido maior que zero.";
const ERRO_MES_INVALIDO = "Informe o mês no formato MM/AAAA.";

function parsearMesAno(texto: string): { mes: string; ano: string } | null {
  const match = /^(\d{1,2})\/(\d{4})$/.exec(texto.trim());
  if (!match) return null;
  const [, mStr, aStr] = match;
  const numMes = parseInt(mStr, 10);
  if (numMes < 1 || numMes > 12) return null;
  return { mes: mStr.padStart(2, "0"), ano: aStr };
}

function formatarMesAnoCurto(mesRef: string | null, anoRef: string | null): string | null {
  if (!mesRef || !anoRef) return null;
  const numMes = parseInt(mesRef, 10);
  const chaveMes = Number.isInteger(numMes) && numMes >= 1 && numMes <= 12 ? ORDEM_MESES[numMes - 1] : mesRef;
  return `${chaveMes}/${anoRef}`;
}

function obterRotuloContracheque(mesRef: string | null, anoRef: string | null): string {
  const curto = formatarMesAnoCurto(mesRef, anoRef);
  return curto ? `Contracheque · ${curto}` : "Contracheque";
}

function aplicarAjusteNoMapa(
  anterior: Record<string, AjusteContracheque>,
  item: Pendente,
  ajuste: AjusteContracheque,
): Record<string, AjusteContracheque> {
  const igualOriginal =
    ajuste.valorCentavos === item.liquidoCentavos &&
    ajuste.mes === item.mesReferencia &&
    ajuste.ano === item.anoReferencia;
  return igualOriginal
    ? removerChave(anterior, item.caminho)
    : { ...anterior, [item.caminho]: ajuste };
}

function removerChave<T>(anterior: Record<string, T>, chave: string): Record<string, T> {
  if (!(chave in anterior)) return anterior;
  const novo = { ...anterior };
  delete novo[chave];
  return novo;
}

function podarMapa<T>(anterior: Record<string, T>, ativos: Set<string>): Record<string, T> {
  const chaves = Object.keys(anterior);
  if (chaves.every((c) => ativos.has(c))) return anterior;
  const novo: Record<string, T> = {};
  for (const c of chaves) {
    if (ativos.has(c)) novo[c] = anterior[c];
  }
  return novo;
}

function removerDeSet(anterior: Set<string>, chave: string): Set<string> {
  if (!anterior.has(chave)) return anterior;
  const novo = new Set(anterior);
  novo.delete(chave);
  return novo;
}

function podarSet(anterior: Set<string>, ativos: Set<string>): Set<string> {
  let mudou = false;
  for (const c of anterior) {
    if (!ativos.has(c)) {
      mudou = true;
      break;
    }
  }
  if (!mudou) return anterior;
  const novo = new Set<string>();
  for (const c of anterior) {
    if (ativos.has(c)) novo.add(c);
  }
  return novo;
}

/** Falha de banco ou de IPC: a frase da ação e, se houver, o motivo que veio do Rust. */
function frasesDeFalha(acao: string, erro: unknown): string {
  const motivo = mensagemDeErro(erro).trim();
  return motivo ? `${acao} ${motivo[0].toUpperCase()}${motivo.slice(1)}` : `${acao} Tente de novo.`;
}

function ehLido(p: Pendente): boolean {
  return p.tipo === "holeriteMensal" && p.liquidoCentavos !== null && p.mesReferencia !== null && p.anoReferencia !== null;
}

interface PropsLinhaLido {
  item: Pendente;
  indice: number;
  idBase: string;
  ajuste?: AjusteContracheque;
  estaEditando: boolean;
  estaExpandido: boolean;
  erroLinha?: string;
  recusadoMesConfirmado: boolean;
  enviandoLote: boolean;
  tirandoLinha: boolean;
  rascunhoValor: string;
  rascunhoMes: string;
  erroEdicao: ErroEdicao | null;
  registrarBotaoCorrigir: (el: HTMLButtonElement | null) => void;
  inputEditValorRef: React.RefObject<HTMLInputElement | null>;
  inputEditMesRef: React.RefObject<HTMLInputElement | null>;
  aoAlternarDetalhe: () => void;
  aoAlternarEdicao: () => void;
  aoCancelarEdicao: () => void;
  aoAplicarEdicao: () => void;
  aoMudarValorRascunho: (valor: string) => void;
  aoMudarMesRascunho: (mes: string) => void;
  aoTeclaInputEdicao: (e: KeyboardEvent<HTMLInputElement>) => void;
  aoTirarLinha: () => void;
}

function LinhaContrachequeLido({
  item,
  indice,
  idBase,
  ajuste,
  estaEditando,
  estaExpandido,
  erroLinha,
  recusadoMesConfirmado,
  enviandoLote,
  tirandoLinha,
  rascunhoValor,
  rascunhoMes,
  erroEdicao,
  registrarBotaoCorrigir,
  inputEditValorRef,
  inputEditMesRef,
  aoAlternarDetalhe,
  aoAlternarEdicao,
  aoCancelarEdicao,
  aoAplicarEdicao,
  aoMudarValorRascunho,
  aoMudarMesRascunho,
  aoTeclaInputEdicao,
  aoTirarLinha,
}: PropsLinhaLido) {
  const mesEfetivo = ajuste?.mes ?? item.mesReferencia;
  const anoEfetivo = ajuste?.ano ?? item.anoReferencia;
  const valorEfetivo = ajuste?.valorCentavos ?? item.liquidoCentavos!;
  const foiAjustado = ajuste !== undefined;
  const valorFoiAjustado = ajuste !== undefined && ajuste.valorCentavos !== item.liquidoCentavos;
  const linhasDecomposicao = !valorFoiAjustado ? linhasDoBruto(item.decomposicao) : [];
  const temDetalhe = !estaEditando && linhasDecomposicao.length > 0;
  const rotuloCurto = formatarMesAnoCurto(mesEfetivo, anoEfetivo) ?? item.arquivo;
  const idDetalhe = `${idBase}-detalhe-${indice}`;
  const idEdicao = `${idBase}-edicao-${indice}`;
  const idErroEdicao = `${idBase}-erro-edicao-${indice}`;

  return (
    <li
      aria-busy={tirandoLinha || undefined}
      className="flex flex-col gap-2 rounded-[var(--radius-card)] border border-border bg-surface p-3 transition-colors hover:border-border-hover"
    >
      <div className="flex items-center justify-between gap-2">
        {/* O título é o controle do detalhe: irmão do lápis para não aninhar botões. */}
        <div
          className={cn(
            "flex min-w-0 flex-1 items-center justify-between gap-3 rounded-sm",
            temDetalhe &&
              "cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-cta focus-visible:ring-offset-2 focus-visible:ring-offset-surface",
          )}
          {...(temDetalhe && {
            role: "button",
            tabIndex: 0,
            "aria-expanded": estaExpandido,
            "aria-controls": estaExpandido ? idDetalhe : undefined,
            onClick: aoAlternarDetalhe,
            onKeyDown: (e: KeyboardEvent<HTMLDivElement>) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                aoAlternarDetalhe();
              }
            },
          })}
        >
          <div className="min-w-0">
            <p className="font-medium text-fg">{obterRotuloContracheque(mesEfetivo, anoEfetivo)}</p>
            <p className="truncate text-xs text-fg-muted">{item.arquivo}</p>
          </div>
          <div className="flex items-center gap-2">
            <span
              className={cn(
                "rounded-full border px-2 py-0.5 text-xs",
                foiAjustado
                  ? "border-cta/30 bg-cta/10 text-cta"
                  : "border-border bg-surface-hover text-fg-muted",
              )}
            >
              {foiAjustado ? "ajustado" : "lido"}
            </span>
            <span className="font-mono text-sm font-semibold tabular-nums text-fg">
              {formatCentavos(valorEfetivo)}
            </span>
          </div>
        </div>
        <Button
          ref={registrarBotaoCorrigir}
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={`Corrigir valores de ${rotuloCurto}`}
          aria-disabled={enviandoLote || undefined}
          aria-expanded={estaEditando}
          aria-controls={estaEditando ? idEdicao : undefined}
          title="Corrigir valor ou mês"
          className="shrink-0 text-fg-muted hover:text-fg"
          onClick={() => !enviandoLote && aoAlternarEdicao()}
        >
          <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
        </Button>
      </div>

      {estaEditando && (
        <div
          id={idEdicao}
          className="flex flex-col gap-2 border-t border-border/60 pt-2.5"
          onKeyDown={(e) => {
            // Segura o Escape no bloco inteiro para o Dialog pai não fechar quando o foco estiver nos botões.
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              e.nativeEvent.stopPropagation();
              aoCancelarEdicao();
            }
          }}
        >
          <div className="flex flex-wrap items-end gap-2">
            <div className="flex flex-col gap-1">
              <label htmlFor={`${idBase}-edit-valor-${indice}`} className="text-xs text-fg-muted">
                Líquido (R$)
              </label>
              <Input
                id={`${idBase}-edit-valor-${indice}`}
                ref={inputEditValorRef}
                value={rascunhoValor}
                onChange={(e) => aoMudarValorRascunho(e.target.value)}
                onKeyDown={aoTeclaInputEdicao}
                inputMode="decimal"
                placeholder="0,00"
                aria-invalid={erroEdicao?.campo === "valor" ? "true" : "false"}
                aria-describedby={erroEdicao?.campo === "valor" ? idErroEdicao : undefined}
                className="h-8 w-32 font-mono tabular-nums"
              />
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor={`${idBase}-edit-mes-${indice}`} className="text-xs text-fg-muted">
                Mês
              </label>
              <Input
                id={`${idBase}-edit-mes-${indice}`}
                ref={inputEditMesRef}
                value={rascunhoMes}
                onChange={(e) => aoMudarMesRascunho(e.target.value)}
                onKeyDown={aoTeclaInputEdicao}
                inputMode="numeric"
                placeholder="MM/AAAA"
                maxLength={7}
                aria-invalid={erroEdicao?.campo === "mes" ? "true" : "false"}
                aria-describedby={erroEdicao?.campo === "mes" ? idErroEdicao : undefined}
                className="h-8 w-24 font-mono tabular-nums"
              />
            </div>
            <div className="flex items-center gap-1.5">
              <Button type="button" variant="secondary" size="sm" onClick={aoAplicarEdicao}>
                Aplicar
              </Button>
              <Button type="button" variant="ghost" size="sm" onClick={aoCancelarEdicao}>
                Cancelar
              </Button>
            </div>
          </div>
          {erroEdicao && (
            <p id={idErroEdicao} role="alert" className="text-sm text-negative">
              {erroEdicao.mensagem}
            </p>
          )}
        </div>
      )}

      {erroLinha && (
        <p role="alert" className="text-sm text-negative">
          {erroLinha}
        </p>
      )}

      {recusadoMesConfirmado && (
        <div>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            aria-label={`Tirar da Caixa: ${rotuloCurto}`}
            aria-disabled={tirandoLinha || undefined}
            aria-busy={tirandoLinha || undefined}
            onClick={aoTirarLinha}
          >
            Tirar da Caixa
          </Button>
        </div>
      )}

      {!estaEditando && linhasDecomposicao.length > 0 && estaExpandido && (
        <dl
          id={idDetalhe}
          role="group"
          aria-label="Do bruto ao líquido"
          className="flex flex-col gap-1 border-t border-border pt-3 text-sm"
        >
          {linhasDecomposicao.map((linha) => (
            <div key={linha.rotulo} className="flex items-baseline justify-between gap-3">
              <dt className={linha.destaque ? "text-fg" : "text-fg-muted"}>{linha.rotulo}</dt>
              <dd className="font-mono tabular-nums text-fg">{formatCentavos(linha.centavos)}</dd>
            </div>
          ))}
        </dl>
      )}
    </li>
  );
}

interface PropsLinhaNaoLido {
  item: Pendente;
  indice: number;
  idBase: string;
  valorDigitado: string;
  mesDigitado: string;
  mostrarMes: boolean;
  erroLinha?: string;
  campoErro?: CampoEdicao;
  recusadoMesConfirmado: boolean;
  enviando: boolean;
  enviandoLinha: boolean;
  tirandoLinha: boolean;
  registrarBotaoCorrigirMes: (el: HTMLButtonElement | null) => void;
  registrarInputValor: (el: HTMLInputElement | null) => void;
  registrarInputMes: (el: HTMLInputElement | null) => void;
  aoAbrirEdicaoMes: () => void;
  aoMudarValor: (valor: string) => void;
  aoMudarMes: (mes: string) => void;
  aoTeclaInput: (e: KeyboardEvent<HTMLInputElement>) => void;
  aoGuardar: () => void;
  aoTirarLinha: () => void;
}

function LinhaContrachequeNaoLido({
  item,
  indice,
  idBase,
  valorDigitado,
  mesDigitado,
  mostrarMes,
  erroLinha,
  campoErro,
  recusadoMesConfirmado,
  enviando,
  enviandoLinha,
  tirandoLinha,
  registrarBotaoCorrigirMes,
  registrarInputValor,
  registrarInputMes,
  aoAbrirEdicaoMes,
  aoMudarValor,
  aoMudarMes,
  aoTeclaInput,
  aoGuardar,
  aoTirarLinha,
}: PropsLinhaNaoLido) {
  const rotuloCurto = formatarMesAnoCurto(item.mesReferencia, item.anoReferencia);
  const rotulo = rotuloCurto ?? item.arquivo;
  const idErroLinha = `${idBase}-erro-linha-${indice}`;
  const idValor = `${idBase}-valor-${indice}`;
  const idMes = `${idBase}-mes-${indice}`;

  return (
    <li
      aria-busy={enviandoLinha || tirandoLinha || undefined}
      className="flex flex-col gap-2 rounded-[var(--radius-card)] border border-border bg-surface p-3"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="font-medium text-fg">{obterRotuloContracheque(item.mesReferencia, item.anoReferencia)}</p>
          <p className="truncate text-xs text-fg-muted">{item.arquivo}</p>
        </div>
        <div className="flex items-center gap-1.5">
          <span className="rounded-full border border-border bg-surface-hover px-2 py-0.5 text-xs text-fg-muted">
            digitar valor
          </span>
          {!mostrarMes && rotuloCurto && (
            <Button
              ref={registrarBotaoCorrigirMes}
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={`Corrigir mês de ${rotuloCurto}`}
              aria-disabled={enviando || undefined}
              title="Corrigir mês"
              className="shrink-0 text-fg-muted hover:text-fg"
              onClick={() => !enviando && aoAbrirEdicaoMes()}
            >
              <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
            </Button>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 pt-1">
        <div className="flex flex-col">
          <label htmlFor={idValor} className="sr-only">
            Líquido (R$)
          </label>
          <Input
            id={idValor}
            aria-label={`Líquido (R$) de ${rotulo}`}
            placeholder="Líquido (R$)"
            ref={registrarInputValor}
            value={valorDigitado}
            onChange={(e) => aoMudarValor(e.target.value)}
            onKeyDown={aoTeclaInput}
            readOnly={enviando}
            inputMode="decimal"
            aria-invalid={erroLinha && campoErro === "valor" ? "true" : "false"}
            aria-describedby={erroLinha && campoErro === "valor" ? idErroLinha : undefined}
            className="h-8 w-32 font-mono tabular-nums"
          />
        </div>

        {mostrarMes && (
          <div className="flex flex-col">
            <label htmlFor={idMes} className="sr-only">
              Mês
            </label>
            <Input
              id={idMes}
              aria-label={`Mês de ${rotulo}`}
              placeholder="MM/AAAA"
              maxLength={7}
              ref={registrarInputMes}
              value={mesDigitado}
              onChange={(e) => aoMudarMes(e.target.value)}
              onKeyDown={aoTeclaInput}
              readOnly={enviando}
              inputMode="numeric"
              aria-invalid={erroLinha && campoErro === "mes" ? "true" : "false"}
              aria-describedby={erroLinha && campoErro === "mes" ? idErroLinha : undefined}
              className="h-8 w-28 font-mono tabular-nums"
            />
          </div>
        )}

        <Button
          type="button"
          variant="secondary"
          size="sm"
          aria-label={`Guardar ${rotulo}`}
          aria-disabled={enviando || undefined}
          aria-busy={enviandoLinha || undefined}
          onClick={aoGuardar}
        >
          Guardar
        </Button>
      </div>

      {erroLinha && (
        <p id={idErroLinha} role="alert" className="text-sm text-negative">
          {erroLinha}
        </p>
      )}

      {recusadoMesConfirmado && (
        <div>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            aria-label={`Tirar da Caixa: ${rotulo}`}
            aria-disabled={tirandoLinha || undefined}
            aria-busy={tirandoLinha || undefined}
            onClick={aoTirarLinha}
          >
            Tirar da Caixa
          </Button>
        </div>
      )}
    </li>
  );
}

export function ConferenciaEmLote({
  contracheques,
  aoGuardados,
  aoTirarDaCaixa,
}: ConferenciaEmLoteProps) {
  const guardarLote = useGuardarHoleritesEmLote();

  const [expandido, setExpandido] = useState<string | null>(null);
  const [errosLinhas, setErrosLinhas] = useState<Record<string, string>>({});
  const [campoErroLinha, setCampoErroLinha] = useState<Record<string, CampoEdicao>>({});
  const [recusadosMesJaConfirmado, setRecusadosMesJaConfirmado] = useState<Set<string>>(new Set());
  const [valoresDigitados, setValoresDigitados] = useState<Record<string, string>>({});
  const [mesesDigitados, setMesesDigitados] = useState<Record<string, string>>({});
  const [editandoMesNaoLido, setEditandoMesNaoLido] = useState<Record<string, boolean>>({});
  const [ajustes, setAjustes] = useState<Record<string, AjusteContracheque>>({});
  const [editando, setEditando] = useState<string | null>(null);
  const [rascunhoValor, setRascunhoValor] = useState("");
  const [rascunhoMes, setRascunhoMes] = useState("");
  const [erroEdicao, setErroEdicao] = useState<ErroEdicao | null>(null);

  const inputValorRefs = useRef<Record<string, HTMLInputElement | null>>({});
  const inputMesRefs = useRef<Record<string, HTMLInputElement | null>>({});
  const inputEditValorRef = useRef<HTMLInputElement | null>(null);
  const inputEditMesRef = useRef<HTMLInputElement | null>(null);
  const botaoCorrigirRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const pendenteRetornoFocoRef = useRef<string | null>(null);
  const pendenteFocoMesRef = useRef<string | null>(null);
  const pendenteRetornoFocoMesRef = useRef<string | null>(null);

  const listaRef = useRef<HTMLUListElement>(null);
  const idBase = useId();
  const enviandoLoteRef = useRef(false);
  const [enviandoLote, setEnviandoLote] = useState(false);
  const [erroLote, setErroLote] = useState<string | null>(null);
  const enviandoLinhaRef = useRef<Record<string, boolean>>({});
  const [enviandoLinhas, setEnviandoLinhas] = useState<Record<string, boolean>>({});
  const tirandoLinhaRef = useRef<Record<string, boolean>>({});
  const [tirandoLinhas, setTirandoLinhas] = useState<Record<string, boolean>>({});

  // Podar estado por caminho quando contracheques somem (envio parcial + Desfazer, guarda individual, vigia).
  useEffect(() => {
    const ativos = new Set(contracheques.map((b) => b.caminho));
    setAjustes((prev) => podarMapa(prev, ativos));
    setErrosLinhas((prev) => podarMapa(prev, ativos));
    setCampoErroLinha((prev) => podarMapa(prev, ativos));
    setValoresDigitados((prev) => podarMapa(prev, ativos));
    setMesesDigitados((prev) => podarMapa(prev, ativos));
    setEditandoMesNaoLido((prev) => podarMapa(prev, ativos));
    setRecusadosMesJaConfirmado((prev) => podarSet(prev, ativos));
    setExpandido((prev) => (prev && !ativos.has(prev) ? null : prev));
    setEditando((prev) => (prev && !ativos.has(prev) ? null : prev));
  }, [contracheques]);

  // Foco pós-commit ao abrir/fechar edição inline (ref + useEffect).
  useEffect(() => {
    if (editando !== null) {
      inputEditValorRef.current?.focus();
    } else {
      setErroEdicao((prev) => (prev !== null ? null : prev));
      if (pendenteRetornoFocoRef.current) {
        const caminho = pendenteRetornoFocoRef.current;
        pendenteRetornoFocoRef.current = null;
        botaoCorrigirRefs.current[caminho]?.focus();
      }
    }
  }, [editando]);

  useEffect(() => {
    const caminho = pendenteFocoMesRef.current;
    if (caminho) {
      pendenteFocoMesRef.current = null;
      inputMesRefs.current[caminho]?.focus();
    }
    const retorno = pendenteRetornoFocoMesRef.current;
    if (retorno) {
      pendenteRetornoFocoMesRef.current = null;
      botaoCorrigirRefs.current[retorno]?.focus();
    }
  }, [editandoMesNaoLido]);

  function removerEstadoLinha(caminho: string) {
    limparRecusaLinha(caminho);
    setAjustes((prev) => removerChave(prev, caminho));
    setValoresDigitados((prev) => removerChave(prev, caminho));
    setMesesDigitados((prev) => removerChave(prev, caminho));
    setEditandoMesNaoLido((prev) => removerChave(prev, caminho));
    setExpandido((prev) => (prev === caminho ? null : prev));
    if (pendenteRetornoFocoRef.current === caminho) pendenteRetornoFocoRef.current = null;
    if (pendenteRetornoFocoMesRef.current === caminho) pendenteRetornoFocoMesRef.current = null;
    setEditando((prev) => (prev === caminho ? null : prev));
  }

  async function tirarLinha(p: Pendente) {
    if (tirandoLinhaRef.current[p.caminho]) return;
    tirandoLinhaRef.current[p.caminho] = true;
    setTirandoLinhas((prev) => ({ ...prev, [p.caminho]: true }));
    try {
      await aoTirarDaCaixa(p);
      // O contracheque saiu da lista: estado local não pode voltar velho no Desfazer.
      removerEstadoLinha(p.caminho);
      // O botão focado some com a linha; sem isto o foco cai no corpo da página.
      listaRef.current?.focus();
    } catch (e: unknown) {
      setErrosLinhas((prev) => ({
        ...prev,
        [p.caminho]: frasesDeFalha("Não deu para tirar este contracheque da Caixa.", e),
      }));
    } finally {
      delete tirandoLinhaRef.current[p.caminho];
      setTirandoLinhas((prev) => removerChave(prev, p.caminho));
    }
  }

  const todosItens = [...contracheques].sort((a, b) => {
    const anoA = a.anoReferencia ?? "0000";
    const anoB = b.anoReferencia ?? "0000";
    if (anoA !== anoB) return anoA.localeCompare(anoB);
    const mesA = a.mesReferencia ?? "00";
    const mesB = b.mesReferencia ?? "00";
    return mesA.localeCompare(mesB);
  });

  // Recusado pelo backend (mês já guardado, valor fora da regra) não volta ao lote: reenviar só repetiria a recusa.
  const contrachequesLidos = contracheques.filter((b) => ehLido(b) && !(b.caminho in errosLinhas));

  function alternarDetalhe(caminho: string) {
    setExpandido((prev) => (prev === caminho ? null : caminho));
  }

  function validarRascunhoEdicao(): { ok: true; ajuste: AjusteContracheque } | { ok: false; erro: ErroEdicao } {
    const centavos = parseCentavosInput(rascunhoValor);
    if (centavos === null || Number.isNaN(centavos) || centavos <= 0) {
      return { ok: false, erro: { campo: "valor", mensagem: ERRO_VALOR_INVALIDO } };
    }
    const parsedMes = parsearMesAno(rascunhoMes);
    if (!parsedMes) {
      return { ok: false, erro: { campo: "mes", mensagem: ERRO_MES_INVALIDO } };
    }
    return {
      ok: true,
      ajuste: { valorCentavos: centavos, mes: parsedMes.mes, ano: parsedMes.ano },
    };
  }

  function mostrarErroEdicao(erro: ErroEdicao) {
    setErroEdicao(erro);
    (erro.campo === "valor" ? inputEditValorRef.current : inputEditMesRef.current)?.focus();
  }

  function abrirEdicao(item: Pendente) {
    if (enviandoLoteRef.current) return;
    const ajusteAtual = ajustes[item.caminho];
    const valorBase = ajusteAtual?.valorCentavos ?? item.liquidoCentavos;
    const mesBase = ajusteAtual?.mes ?? item.mesReferencia ?? "";
    const anoBase = ajusteAtual?.ano ?? item.anoReferencia ?? "";
    pendenteRetornoFocoRef.current = null;
    setRascunhoValor(formatCentavosInputMilhar(valorBase));
    setRascunhoMes(mesBase && anoBase ? `${mesBase}/${anoBase}` : "");
    setErroEdicao(null);
    setEditando(item.caminho);
    if (expandido === item.caminho) {
      setExpandido(null);
    }
  }

  function cancelarEdicao(caminho: string) {
    pendenteRetornoFocoRef.current = caminho;
    setEditando(null);
    setErroEdicao(null);
  }

  function limparRecusaLinha(caminho: string) {
    setErrosLinhas((prev) => removerChave(prev, caminho));
    setCampoErroLinha((prev) => removerChave(prev, caminho));
    setRecusadosMesJaConfirmado((prev) => removerDeSet(prev, caminho));
    setErroLote(null);
  }

  function aplicarEdicao(item: Pendente) {
    const res = validarRascunhoEdicao();
    if (!res.ok) {
      mostrarErroEdicao(res.erro);
      return;
    }
    setAjustes((prev) => aplicarAjusteNoMapa(prev, item, res.ajuste));
    limparRecusaLinha(item.caminho);
    pendenteRetornoFocoRef.current = item.caminho;
    setEditando(null);
    setErroEdicao(null);
  }

  function tratarTeclaEdicao(e: KeyboardEvent<HTMLInputElement>, item: Pendente) {
    if (ehCtrlZ(e)) {
      e.stopPropagation();
      e.nativeEvent.stopPropagation();
      return;
    }
    if (e.key === "Enter" && !e.nativeEvent.isComposing && e.keyCode !== 229) {
      e.preventDefault();
      aplicarEdicao(item);
    }
  }

  function tratarTeclaNaoLido(e: KeyboardEvent<HTMLInputElement>, item: Pendente) {
    if (e.key === "Escape" && editandoMesNaoLido[item.caminho]) {
      e.preventDefault();
      e.stopPropagation();
      e.nativeEvent.stopPropagation();
      pendenteRetornoFocoMesRef.current = item.caminho;
      setEditandoMesNaoLido((prev) => removerChave(prev, item.caminho));
      setMesesDigitados((prev) => removerChave(prev, item.caminho));
      if (campoErroLinha[item.caminho] === "mes") {
        setErrosLinhas((prev) => removerChave(prev, item.caminho));
        setCampoErroLinha((prev) => removerChave(prev, item.caminho));
      }
      return;
    }
    if (ehCtrlZ(e)) {
      e.stopPropagation();
      e.nativeEvent.stopPropagation();
      return;
    }
    if (e.key === "Enter" && !e.nativeEvent.isComposing && e.keyCode !== 229) {
      e.preventDefault();
      guardarLinhaIndividual(item);
    }
  }

  function abrirEdicaoMesNaoLido(item: Pendente) {
    if (item.mesReferencia && item.anoReferencia) {
      const padrao = `${item.mesReferencia}/${item.anoReferencia}`;
      setMesesDigitados((prev) => ({
        ...prev,
        [item.caminho]: prev[item.caminho] ?? padrao,
      }));
    }
    pendenteFocoMesRef.current = item.caminho;
    setEditandoMesNaoLido((prev) => ({ ...prev, [item.caminho]: true }));
  }

  function confirmarLoteTodos() {
    if (enviandoLoteRef.current || Object.keys(enviandoLinhaRef.current).length > 0) return;

    let ajustesEfetivos = ajustes;
    const itemEmEdicao = editando !== null ? contracheques.find((b) => ehLido(b) && b.caminho === editando) : undefined;
    if (itemEmEdicao) {
      const res = validarRascunhoEdicao();
      if (!res.ok) {
        mostrarErroEdicao(res.erro);
        return;
      }
      ajustesEfetivos = aplicarAjusteNoMapa(ajustes, itemEmEdicao, res.ajuste);
      setAjustes(ajustesEfetivos);
      limparRecusaLinha(itemEmEdicao.caminho);
      pendenteRetornoFocoRef.current = null;
      setEditando(null);
      setErroEdicao(null);
    }

    const loteElegivel = contracheques.filter(
      (b) => ehLido(b) && (!(b.caminho in errosLinhas) || b.caminho === itemEmEdicao?.caminho),
    );
    if (loteElegivel.length === 0) return;

    setErroLote(null);
    enviandoLoteRef.current = true;
    setEnviandoLote(true);

    const itens: ItemLoteHolerite[] = loteElegivel.map((b) => {
      const aj = ajustesEfetivos[b.caminho];
      return {
        ano: aj?.ano ?? b.anoReferencia!,
        mes: aj?.mes ?? b.mesReferencia!,
        valorCentavos: aj?.valorCentavos ?? b.liquidoCentavos!,
        caminho: b.caminho,
      };
    });

    guardarLote
      .mutateAsync(itens)
      .then((resultado) => {
        if (resultado.recusados.length > 0) {
          setErrosLinhas((prev) => {
            const novo = { ...prev };
            for (const r of resultado.recusados) {
              if (r.caminho) {
                novo[r.caminho] =
                  r.codigo === "mes_ja_confirmado"
                    ? "Já há contracheque guardado para este mês. Tire este da Caixa."
                    : "Não deu para guardar este contracheque.";
              }
            }
            return novo;
          });
          setRecusadosMesJaConfirmado((prev) => {
            const novo = new Set(prev);
            for (const r of resultado.recusados) {
              if (!r.caminho) continue;
              if (r.codigo === "mes_ja_confirmado") {
                novo.add(r.caminho);
              } else {
                novo.delete(r.caminho);
              }
            }
            return novo;
          });
        }
        if (resultado.guardados.length === 0 && resultado.recusados.length > 0) {
          setErroLote("Nenhum contracheque foi guardado. Veja o motivo em cada linha.");
        }
        if (resultado.guardados.length > 0) {
          listaRef.current?.focus();
        }
        aoGuardados(resultado);
      })
      .catch((e: unknown) => setErroLote(frasesDeFalha("Não deu para guardar os contracheques.", e)))
      .finally(() => {
        enviandoLoteRef.current = false;
        setEnviandoLote(false);
      });
  }

  function recusarLinhaNaoLido(
    caminho: string,
    campo: CampoEdicao,
    mensagem: string,
    input: HTMLInputElement | null | undefined,
  ) {
    setErrosLinhas((prev) => ({ ...prev, [caminho]: mensagem }));
    setCampoErroLinha((prev) => ({ ...prev, [caminho]: campo }));
    setRecusadosMesJaConfirmado((prev) => removerDeSet(prev, caminho));
    input?.focus();
  }

  function guardarLinhaIndividual(p: Pendente) {
    if (enviandoLinhaRef.current[p.caminho] || enviandoLoteRef.current) return;

    const textoValor = valoresDigitados[p.caminho] ?? "";
    const centavos = parseCentavosInput(textoValor);
    if (centavos === null || Number.isNaN(centavos) || centavos <= 0) {
      recusarLinhaNaoLido(p.caminho, "valor", ERRO_VALOR_INVALIDO, inputValorRefs.current[p.caminho]);
      return;
    }

    let anoFinal = p.anoReferencia;
    let mesFinal = p.mesReferencia;

    if (!anoFinal || !mesFinal || editandoMesNaoLido[p.caminho]) {
      const parsedMes = parsearMesAno(mesesDigitados[p.caminho] ?? "");
      if (!parsedMes) {
        recusarLinhaNaoLido(p.caminho, "mes", ERRO_MES_INVALIDO, inputMesRefs.current[p.caminho]);
        return;
      }
      mesFinal = parsedMes.mes;
      anoFinal = parsedMes.ano;
    }

    setCampoErroLinha((prev) => removerChave(prev, p.caminho));
    enviandoLinhaRef.current[p.caminho] = true;
    setEnviandoLinhas((prev) => ({ ...prev, [p.caminho]: true }));

    const item: ItemLoteHolerite = {
      ano: anoFinal,
      mes: mesFinal,
      valorCentavos: centavos,
      caminho: p.caminho,
    };

    guardarLote
      .mutateAsync([item])
      .then((resultado) => {
        if (resultado.recusados.length > 0) {
          const r = resultado.recusados[0];
          setErrosLinhas((prev) => ({
            ...prev,
            [p.caminho]:
              r.codigo === "mes_ja_confirmado"
                ? "Já há contracheque guardado para este mês. Tire este da Caixa."
                : "Não deu para guardar este contracheque.",
          }));
          setRecusadosMesJaConfirmado((prev) => {
            if (r.codigo === "mes_ja_confirmado") {
              return new Set(prev).add(p.caminho);
            }
            return removerDeSet(prev, p.caminho);
          });
        } else {
          limparRecusaLinha(p.caminho);
        }
        if (resultado.guardados.length > 0) {
          listaRef.current?.focus();
        }
        aoGuardados(resultado);
      })
      .catch((e: unknown) => {
        setRecusadosMesJaConfirmado((prev) => removerDeSet(prev, p.caminho));
        setErrosLinhas((prev) => ({ ...prev, [p.caminho]: frasesDeFalha("Não deu para guardar este contracheque.", e) }));
      })
      .finally(() => {
        delete enviandoLinhaRef.current[p.caminho];
        setEnviandoLinhas((prev) => removerChave(prev, p.caminho));
      });
  }

  function aoMudarCampoNaoLido(caminho: string, campo: CampoEdicao) {
    if (campoErroLinha[caminho] === campo) {
      setErrosLinhas((prev) => removerChave(prev, caminho));
      setCampoErroLinha((prev) => removerChave(prev, caminho));
    }
  }

  const textoBotaoLote =
    contrachequesLidos.length === 1 ? "Confirmar o 1 lido" : `Confirmar os ${contrachequesLidos.length} lidos`;

  return (
    <div className="flex flex-col gap-4" aria-busy={enviandoLote || undefined}>
      <ul
        ref={listaRef}
        tabIndex={-1}
        role="list"
        className="flex max-h-[380px] outline-none flex-col gap-2 overflow-y-auto overflow-x-hidden pr-1"
      >
        {todosItens.map((item, indice) => {
          if (ehLido(item)) {
            const estaEditando = editando === item.caminho;
            return (
              <LinhaContrachequeLido
                key={item.caminho}
                item={item}
                indice={indice}
                idBase={idBase}
                ajuste={ajustes[item.caminho]}
                estaEditando={estaEditando}
                estaExpandido={expandido === item.caminho}
                erroLinha={errosLinhas[item.caminho]}
                recusadoMesConfirmado={recusadosMesJaConfirmado.has(item.caminho)}
                enviandoLote={enviandoLote}
                tirandoLinha={Boolean(tirandoLinhas[item.caminho])}
                rascunhoValor={rascunhoValor}
                rascunhoMes={rascunhoMes}
                erroEdicao={estaEditando ? erroEdicao : null}
                registrarBotaoCorrigir={(el) => {
                  botaoCorrigirRefs.current[item.caminho] = el;
                }}
                inputEditValorRef={inputEditValorRef}
                inputEditMesRef={inputEditMesRef}
                aoAlternarDetalhe={() => alternarDetalhe(item.caminho)}
                aoAlternarEdicao={() => (estaEditando ? cancelarEdicao(item.caminho) : abrirEdicao(item))}
                aoCancelarEdicao={() => cancelarEdicao(item.caminho)}
                aoAplicarEdicao={() => aplicarEdicao(item)}
                aoMudarValorRascunho={(v) => {
                  setRascunhoValor(v);
                  if (erroEdicao?.campo === "valor") setErroEdicao(null);
                }}
                aoMudarMesRascunho={(m) => {
                  setRascunhoMes(m);
                  if (erroEdicao?.campo === "mes") setErroEdicao(null);
                }}
                aoTeclaInputEdicao={(e) => tratarTeclaEdicao(e, item)}
                aoTirarLinha={() => void tirarLinha(item)}
              />
            );
          }

          const precisaMesAno = !item.mesReferencia || !item.anoReferencia;
          const mostrarMes = precisaMesAno || Boolean(editandoMesNaoLido[item.caminho]);
          return (
            <LinhaContrachequeNaoLido
              key={item.caminho}
              item={item}
              indice={indice}
              idBase={idBase}
              valorDigitado={valoresDigitados[item.caminho] ?? ""}
              mesDigitado={mesesDigitados[item.caminho] ?? ""}
              mostrarMes={mostrarMes}
              erroLinha={errosLinhas[item.caminho]}
              campoErro={campoErroLinha[item.caminho]}
              recusadoMesConfirmado={recusadosMesJaConfirmado.has(item.caminho)}
              enviando={Boolean(enviandoLinhas[item.caminho]) || enviandoLote}
              enviandoLinha={Boolean(enviandoLinhas[item.caminho])}
              tirandoLinha={Boolean(tirandoLinhas[item.caminho])}
              registrarBotaoCorrigirMes={(el) => {
                botaoCorrigirRefs.current[item.caminho] = el;
              }}
              registrarInputValor={(el) => {
                inputValorRefs.current[item.caminho] = el;
              }}
              registrarInputMes={(el) => {
                inputMesRefs.current[item.caminho] = el;
              }}
              aoAbrirEdicaoMes={() => abrirEdicaoMesNaoLido(item)}
              aoMudarValor={(v) => {
                setValoresDigitados((prev) => ({ ...prev, [item.caminho]: v }));
                aoMudarCampoNaoLido(item.caminho, "valor");
              }}
              aoMudarMes={(m) => {
                setMesesDigitados((prev) => ({ ...prev, [item.caminho]: m }));
                aoMudarCampoNaoLido(item.caminho, "mes");
              }}
              aoTeclaInput={(e) => tratarTeclaNaoLido(e, item)}
              aoGuardar={() => guardarLinhaIndividual(item)}
              aoTirarLinha={() => void tirarLinha(item)}
            />
          );
        })}
      </ul>

      {erroLote && (
        <p role="alert" className="text-sm text-negative">
          {erroLote}
        </p>
      )}

      {contrachequesLidos.length > 0 && (
        <div className="pt-2">
          <Button
            type="button"
            variant="default"
            aria-disabled={enviandoLote || Object.keys(enviandoLinhas).length > 0 || undefined}
            aria-busy={enviandoLote || undefined}
            onClick={confirmarLoteTodos}
            className="w-full"
          >
            {textoBotaoLote}
          </Button>
        </div>
      )}
    </div>
  );
}
