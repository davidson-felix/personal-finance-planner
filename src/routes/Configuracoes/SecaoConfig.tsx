import { memo, useCallback, useEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { cn } from "cn";
import { Input } from "@/components/ui/input";
import { ehCtrlZ } from "@/lib/desfazerProtecao";
import { mensagemDeErro } from "@/lib/erros";
import { avisarErro, avisarGravado } from "@/lib/feedback";

/**
 * Base única dos botões da tela (protótipo F .bt: 8px de raio, padding 6px 12px, font-size .88rem; min-h-8 e quebra de linha em 200 % de zoom).
 * Botão em gravação usa `aria-disabled`, não `disabled`: desabilitar o botão focado joga o foco do teclado no `body`.
 */
const BOTAO_BASE =
  "inline-flex min-h-8 max-w-full shrink-0 items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-center text-sm font-medium whitespace-normal transition-colors outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus disabled:cursor-not-allowed disabled:opacity-60 aria-disabled:cursor-not-allowed aria-disabled:opacity-60";

export const BOTAO_SECUNDARIO = cn(
  BOTAO_BASE,
  "bt border border-field-border bg-bg-elevated text-fg hover:border-border-hover hover:bg-surface-hover",
);

export const BOTAO_PRIMARIO = cn(
  BOTAO_BASE,
  "bt pri border border-cta bg-cta font-bold text-cta-foreground hover:border-cta-hover hover:bg-cta-hover",
);

export const BOTAO_DANGER = cn(
  BOTAO_BASE,
  "bt dan border border-negative/40 bg-negative/10 text-negative hover:bg-negative/15",
);

export const CLASSE_SELECT =
  "select rounded-lg border border-field-border bg-bg-elevated px-2 py-1 text-sm text-fg outline-none transition-colors hover:border-border-hover hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus";

export const CLASSE_INF = "inf font-mono text-sm text-fg-muted text-left sm:text-right";

const CLASSE_PASSO_ZOOM =
  "stp flex items-center overflow-hidden rounded-lg border border-field-border";

const CLASSE_PASSO_ZOOM_BOTAO =
  "flex h-8 w-9 items-center justify-center border-0 bg-bg-elevated text-fg transition-colors hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-50 aria-disabled:cursor-not-allowed aria-disabled:opacity-50 outline-none focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-focus";

const CLASSE_PASSO_ZOOM_VALOR =
  "min-w-14 text-center font-mono text-sm tabular-nums text-fg";

export const CLASSE_SWITCH_CONTAINER = cn(
  "[&_[role=switch]]:relative [&_[role=switch]]:h-[26px] [&_[role=switch]]:w-[44px] [&_[role=switch]]:shrink-0 [&_[role=switch]]:cursor-pointer [&_[role=switch]]:rounded-full [&_[role=switch]]:border [&_[role=switch]]:p-0 [&_[role=switch]]:transition-colors [&_[role=switch]]:duration-150",
  "[&_[role=switch]]:outline-none [&_[role=switch]]:focus-visible:outline-2 [&_[role=switch]]:focus-visible:outline-offset-2 [&_[role=switch]]:focus-visible:outline-focus [&_[role=switch]]:focus-visible:ring-0 [&_[role=switch]]:focus-visible:ring-offset-0",
  "[&_[role=switch]]:border-field-border [&_[role=switch]]:bg-bg-elevated [&_[role=switch]:not([aria-checked=true]):hover]:border-border-hover [&_[role=switch]:not([aria-checked=true]):hover]:bg-surface-hover",
  "[&_[role=switch][aria-checked=true]]:border-cta [&_[role=switch][aria-checked=true]]:bg-cta",
  "[&_[role=switch]_span]:absolute [&_[role=switch]_span]:top-[3px] [&_[role=switch]_span]:left-[3px] [&_[role=switch]_span]:size-[18px] [&_[role=switch]_span]:rounded-full [&_[role=switch]_span]:shadow-none [&_[role=switch]_span]:transition-transform [&_[role=switch]_span]:duration-150",
  "[&_[role=switch]_span]:bg-fg-muted",
  "[&_[role=switch][aria-checked=true]_span]:translate-x-[18px] [&_[role=switch][aria-checked=true]_span]:bg-cta-foreground",
);

export const CLASSE_SELECT_CONTAINER =
  "[&_select]:rounded-lg [&_select]:border [&_select]:border-field-border [&_select]:bg-bg-elevated [&_select]:px-2 [&_select]:py-1 [&_select]:text-sm [&_select]:text-fg [&_select]:outline-none [&_select]:transition-colors [&_select:hover]:border-border-hover [&_select:hover]:bg-surface-hover [&_select]:focus-visible:outline-2 [&_select]:focus-visible:outline-offset-2 [&_select]:focus-visible:outline-focus";

export interface InfoConfigProps {
  children: ReactNode;
  className?: string;
}

export function InfoConfig({ children, className }: InfoConfigProps) {
  return <span className={cn(CLASSE_INF, className)}>{children}</span>;
}

export interface PassoZoomProps {
  valor: number | string;
  noMinimo?: boolean;
  noMaximo?: boolean;
  aoDiminuir: () => void;
  aoAumentar: () => void;
  aoIrMinimo?: () => void;
  aoIrMaximo?: () => void;
  rotuloGrupo?: string;
  rotuloDiminuir?: string;
  rotuloAumentar?: string;
  className?: string;
}

export function PassoZoom({
  valor,
  noMinimo = false,
  noMaximo = false,
  aoDiminuir,
  aoAumentar,
  aoIrMinimo,
  aoIrMaximo,
  rotuloGrupo = "Zoom da interface",
  rotuloDiminuir = "Diminuir",
  rotuloAumentar = "Aumentar",
  className,
}: PassoZoomProps) {
  const btnDiminuirRef = useRef<HTMLButtonElement>(null);
  const btnAumentarRef = useRef<HTMLButtonElement>(null);

  function aoTeclar(evento: KeyboardEvent<HTMLDivElement>) {
    if (
      evento.defaultPrevented ||
      evento.repeat ||
      evento.nativeEvent.isComposing ||
      evento.keyCode === 229 ||
      evento.ctrlKey ||
      evento.altKey ||
      evento.metaKey ||
      evento.shiftKey
    ) {
      return;
    }
    if (evento.key === "ArrowRight" || evento.key === "ArrowUp") {
      evento.preventDefault();
      if (!noMaximo) aoAumentar();
    } else if (evento.key === "ArrowLeft" || evento.key === "ArrowDown") {
      evento.preventDefault();
      if (!noMinimo) aoDiminuir();
    } else if (evento.key === "Home") {
      evento.preventDefault();
      if (aoIrMinimo) {
        if (!noMinimo) aoIrMinimo();
      } else {
        btnDiminuirRef.current?.focus();
      }
    } else if (evento.key === "End") {
      evento.preventDefault();
      if (aoIrMaximo) {
        if (!noMaximo) aoIrMaximo();
      } else {
        btnAumentarRef.current?.focus();
      }
    }
  }

  return (
    <div
      role="group"
      aria-label={rotuloGrupo}
      onKeyDown={aoTeclar}
      className={cn(CLASSE_PASSO_ZOOM, className)}
    >
      <button
        ref={btnDiminuirRef}
        type="button"
        onClick={() => {
          if (!noMinimo) aoDiminuir();
        }}
        aria-disabled={noMinimo || undefined}
        aria-label={rotuloDiminuir}
        className={CLASSE_PASSO_ZOOM_BOTAO}
      >
        −
      </button>
      <output className={CLASSE_PASSO_ZOOM_VALOR}>
        {valor}%
      </output>
      <button
        ref={btnAumentarRef}
        type="button"
        onClick={() => {
          if (!noMaximo) aoAumentar();
        }}
        aria-disabled={noMaximo || undefined}
        aria-label={rotuloAumentar}
        className={CLASSE_PASSO_ZOOM_BOTAO}
      >
        +
      </button>
    </div>
  );
}

/** Confirmação de 2 s de um interruptor salvo. "Nome: ligado" evita a concordância de gênero do rótulo. */
export function avisarPreferencia(nome: string, ligado: boolean) {
  avisarGravado(`${nome}: ${ligado ? "ligado" : "desligado"}.`);
}

export function formatarTamanho(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1).replace(".", ",")} MB`;
}

export function avisarFalhaPreferencia(erro: unknown) {
  avisarErro(`Não foi possível salvar a preferência: ${mensagemDeErro(erro)}`);
}

/** id do alvo de foco de uma seção: o título (ou o `<summary>` da gaveta). */
export const idTituloSecao = (id: string) => `${id}-titulo`;

/**
 * Leva o foco ao título da seção quando o controle que o usuário usava some
 * (formulário que fechou ao salvar, linha removida, aviso resolvido).
 */
export function focarSecao(id: string) {
  const el =
    document.getElementById(idTituloSecao(id)) ??
    document.getElementById(id) ??
    document.getElementById(`titulo-assunto-${id === "bloqueio" ? "protecao" : id}`);
  el?.focus();
}

/** Captura onde o foco está agora, para decidir depois de um `await` se ainda podemos movê-lo. */
export function lembrarFoco(): Element | null {
  return document.activeElement;
}

/**
 * Move o foco só se ninguém o moveu durante a gravação: ele ainda está no
 * controle de origem ou caiu no `body` (o controle sumiu). Nunca arranca o
 * foco de um campo para onde o usuário já foi.
 */
export function focarSeNinguemMoveu(origem: Element | null, focar: () => void) {
  const ativo = document.activeElement;
  if (ativo === null || ativo === document.body || ativo === origem) focar();
}

function ehEscSimples(evento: KeyboardEvent): boolean {
  return (
    evento.key === "Escape" &&
    !evento.defaultPrevented &&
    !evento.repeat &&
    !(evento.nativeEvent.isComposing || evento.keyCode === 229) &&
    !evento.ctrlKey &&
    !evento.altKey &&
    !evento.metaKey
  );
}

/**
 * Esc fecha o formulário/confirmação inline em que o foco está (ouvinte local,
 * não global): o mesmo papel do Esc num modal. Não sobe para outros ouvintes.
 */
export function cancelarComEsc(cancelar: () => void) {
  return (evento: KeyboardEvent) => {
    if (!ehEscSimples(evento)) return;
    evento.preventDefault();
    evento.stopPropagation();
    cancelar();
  };
}

/** Impede que Ctrl+Z em botões de formulários/confirmações inline vaze para a pilha global de Desfazer. */
export function isolarCtrlZ(evento: KeyboardEvent) {
  if (!ehCtrlZ(evento)) return;
  const alvo = evento.target;
  if (
    alvo instanceof HTMLElement &&
    (alvo.isContentEditable || alvo instanceof HTMLInputElement || alvo instanceof HTMLTextAreaElement)
  ) {
    return;
  }
  evento.preventDefault();
}

export function aoTeclarInline(cancelar: () => void) {
  const aoEsc = cancelarComEsc(cancelar);
  return (evento: KeyboardEvent) => {
    isolarCtrlZ(evento);
    aoEsc(evento);
  };
}

/**
 * Agenda retorno de foco após fechar modal ou abrir PIN, ignorando chamadas após unmount
 * (ex.: `.then`/`.catch` de IPC que termina com o diálogo já desmontado) e cancelando timer anterior.
 */
export function useAgendarTimeoutFoco() {
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const desmontadoRef = useRef(false);

  useEffect(() => {
    desmontadoRef.current = false;
    return () => {
      desmontadoRef.current = true;
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, []);

  return useCallback((acao: () => void, respeitarMovimento = true) => {
    if (desmontadoRef.current) return;
    const origem = lembrarFoco();
    if (timerRef.current !== null) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      if (desmontadoRef.current) return;
      if (respeitarMovimento) focarSeNinguemMoveu(origem, acao);
      else acao();
    }, 0);
  }, []);
}

export interface MaisOpcoesProps {
  n: number;
  children: ReactNode;
}

/**
 * Gaveta de configurações avançadas / raras / perigosas (protótipo F).
 * Enter abre e fecha mantendo o foco no botão; Esc fecha e mantém o foco no botão.
 */
export function MaisOpcoes({ n, children }: MaisOpcoesProps) {
  const [aberto, setAberto] = useState(false);
  const botaoRef = useRef<HTMLButtonElement>(null);

  function alternar() {
    setAberto((v) => !v);
  }

  function aoTeclar(evento: KeyboardEvent<HTMLButtonElement>) {
    if (aberto && ehEscSimples(evento)) {
      evento.preventDefault();
      evento.stopPropagation();
      setAberto(false);
    }
  }

  return (
    <>
      <button
        ref={botaoRef}
        type="button"
        aria-expanded={aberto}
        onClick={alternar}
        onKeyDown={aoTeclar}
        className="mais flex items-center gap-1.5 py-2 text-sm font-bold text-cta transition-colors outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
      >
        {aberto ? "Esconder" : "Mais opções"} ({n}){" "}
        <span aria-hidden="true">{aberto ? "▴" : "▾"}</span>
      </button>
      {aberto && (
        <div
          className="adv-box mt-1 border-l-2 border-border-hover pl-3.5"
          onKeyDown={(evento) => {
            if (ehEscSimples(evento)) {
              evento.preventDefault();
              evento.stopPropagation();
              setAberto(false);
              botaoRef.current?.focus();
            }
          }}
        >
          {children}
        </div>
      )}
    </>
  );
}

export interface GrupoConfigProps {
  titulo?: string;
  children: ReactNode;
}

/** Cartão OLED que agrupa linhas relacionadas; sem `<h*>` para preservar a hierarquia `h1 > h2`. */
export function GrupoConfig({ titulo, children }: GrupoConfigProps) {
  return (
    <div className="flex flex-col gap-1.5">
      {titulo && (
        <p className="px-0.5 text-selo font-semibold tracking-wider text-fg-subtle uppercase">
          {titulo}
        </p>
      )}
      <div className="rounded-xl border border-border-hover/70 bg-surface px-4 [&>div:not(:first-child)>.row:first-child]:border-t [&>div:not(:first-child)>.row:first-child]:border-border">
        {children}
      </div>
    </div>
  );
}

export interface CartaoConfigProps {
  children: ReactNode;
  className?: string;
}

export function CartaoConfig({ children, className }: CartaoConfigProps) {
  return (
    <div
      className={cn(
        "row flex flex-wrap items-center gap-4 py-3 border-t border-border first:border-t-0",
        CLASSE_SWITCH_CONTAINER,
        CLASSE_SELECT_CONTAINER,
        className,
      )}
    >
      {children}
    </div>
  );
}

export interface LinhaConfigProps {
  id?: string;
  tabIndex?: number;
  rotulo: ReactNode;
  detalhe?: ReactNode;
  /** id do controle: torna o rótulo inteiro clicável (padrão das preferências do Windows). */
  htmlFor?: string;
  /** A leitura do valor atual falhou: avisa em vez de mostrar um valor de fallback como se fosse o real. */
  falhouLeitura?: boolean;
  /** Releitura a 1 clique quando a leitura falhou (`refetch` da query). */
  aoTentarDeNovo?: () => void;
  /** Controle largo (várias opções): ocupa uma linha inteira abaixo do rótulo e o próprio filho se adapta à largura. */
  emLinhaPropria?: boolean;
  children?: ReactNode;
}

export const MENSAGEM_FALHA_LEITURA = "Não foi possível ler esta configuração. Feche e abra o app de novo.";

/**
 * Com `aoTentarDeNovo`, a saída fica a 1 clique em vez de "feche e abra o app".
 * O refetch troca a linha por "Carregando…" e o botão some no mesmo clique: o
 * foco vai antes ao título da seção (ou ao `<summary>` da gaveta), nunca ao `body`.
 */
export function FalhaLeitura({ aoTentarDeNovo, className }: { aoTentarDeNovo?: () => void; className?: string }) {
  function tentar(evento: MouseEvent<HTMLButtonElement>) {
    const secao = evento.currentTarget.closest("section, details, .b-main");
    (
      secao?.querySelector<HTMLElement>(":scope > h2, :scope > summary") ??
      secao?.querySelector<HTMLElement>("h2")
    )?.focus();
    aoTentarDeNovo?.();
  }

  return (
    <div role="alert" className={cn("flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-negative", className)}>
      <span>{aoTentarDeNovo ? "Não foi possível ler esta configuração." : MENSAGEM_FALHA_LEITURA}</span>
      {aoTentarDeNovo && (
        <button type="button" onClick={tentar} className={cn(BOTAO_SECUNDARIO, "h-7 text-xs")}>
          Tentar de novo
        </button>
      )}
    </div>
  );
}

export function LinhaConfig({
  id,
  tabIndex,
  rotulo,
  detalhe,
  htmlFor,
  falhouLeitura = false,
  aoTentarDeNovo,
  emLinhaPropria = false,
  children,
}: LinhaConfigProps) {
  return (
    <div
      id={id}
      tabIndex={tabIndex}
      className={cn(
        "row flex flex-wrap items-center gap-4 py-3 border-t border-border first:border-t-0 outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus",
        CLASSE_SWITCH_CONTAINER,
        CLASSE_SELECT_CONTAINER,
      )}
    >
      <div className={cn("rt min-w-0 flex-1", emLinhaPropria && "basis-full")}>
        {htmlFor ? (
          <label
            htmlFor={htmlFor}
            className="rl flex cursor-pointer select-none flex-wrap items-center gap-2 font-bold text-fg"
          >
            {rotulo}
          </label>
        ) : (
          <div className="rl flex flex-wrap items-center gap-2 font-bold text-fg">{rotulo}</div>
        )}
        {falhouLeitura ? (
          <FalhaLeitura aoTentarDeNovo={aoTentarDeNovo} className="mt-0.5" />
        ) : (
          detalhe && <div className="rd mt-0.5 text-rotulo text-fg-muted">{detalhe}</div>
        )}
      </div>
      {children &&
        (emLinhaPropria ? (
          <div className="min-w-0 basis-full">{children}</div>
        ) : (
          <div className="flex max-w-full shrink-0 flex-wrap items-center gap-2">{children}</div>
        ))}
    </div>
  );
}

interface CampoTextoProps {
  id: string;
  rotulo: string;
  valor: string;
  aoMudar: (valor: string) => void;
  placeholder?: string;
  senha?: boolean;
  autoComplete?: string;
  autoFocus?: boolean;
  /** Campo recusado na validação: `aria-invalid` + mensagem ligada por `aria-describedby`. */
  invalido?: boolean;
  descritoPor?: string;
}

/** Rótulo em cima, campo com largura limitada: senha não precisa de 900px.
 * `memo`: props primitivas e `aoMudar` é setter de useState; digitar num campo não re-renderiza os vizinhos. */
export const CampoTexto = memo(function CampoTexto({
  id,
  rotulo,
  valor,
  aoMudar,
  placeholder,
  senha,
  autoComplete,
  autoFocus,
  invalido,
  descritoPor,
}: CampoTextoProps) {
  return (
    <div className="flex max-w-sm flex-col gap-1">
      <label className="text-xs text-fg-muted" htmlFor={id}>
        {rotulo}
      </label>
      <Input
        id={id}
        type={senha ? "password" : "text"}
        autoComplete={senha ? (autoComplete ?? "off") : undefined}
        placeholder={placeholder}
        value={valor}
        onChange={(e) => aoMudar(e.target.value)}
        autoFocus={autoFocus}
        aria-invalid={invalido || undefined}
        aria-describedby={invalido ? descritoPor : undefined}
      />
    </div>
  );
});
