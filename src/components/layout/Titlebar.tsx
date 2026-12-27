import { memo, useCallback } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Eye, EyeOff, Minus, Search, X } from "lucide-react";
import { Link, NavLink, useInRouterContext, useLocation } from "react-router-dom";
import { BotaoMaximizar } from "./BotaoMaximizar";
import { SeletorMesCompacto } from "@/components/periodo/SeletorMesCompacto";
import { LivrinhoFrase } from "@/components/ticker/LivrinhoFrase";
import { cn } from "@/lib/utils";
import { descricaoBuild, INFO_BUILD, rotuloVersao } from "@/lib/versao";
import appIconSilver from "@/assets/icon-theme/preview-silver.webp";
import appIconOuro from "@/assets/icon-theme/preview-ouro.webp";
import appIconBarras from "@/assets/icon-theme/preview-barras.webp";
import appIconEscovado from "@/assets/icon-theme/preview-escovado.webp";
import appIconCopper from "@/assets/icon-theme/preview-copper.webp";
import { useBackupDesatualizado } from "@/hooks/useBackup";
import { useIconThemeRead } from "@/hooks/useIconTheme";
import { usePrivacidade } from "@/hooks/usePrivacidade";
import { iniciarArrasteSeLivre } from "@/lib/arrastarJanela";
import { alternarOculto } from "@/lib/privacidade";
import { temaEfetivo } from "@/lib/temaIcone";

const appWindow = getCurrentWindow();

const ABAS_H1 = [
  { to: "/", label: "Visão Geral", end: true },
  { to: "/extrato", label: "Extrato", end: false },
  { to: "/orcamentos", label: "Orçamentos", end: false },
  { to: "/carteira", label: "Carteira", end: false },
  { to: "/calculadoras", label: "Calculadoras", end: false },
] as const;

function WindowButton({
  onClick,
  label,
  variant = "default",
  children,
}: {
  onClick: () => void;
  label: string;
  variant?: "default" | "close";
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      className={cn(
        "flex h-9 w-11 items-center justify-center text-fg-muted transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus",
        variant === "close"
          ? "hover:bg-negative/90 hover:text-white active:bg-negative active:text-white"
          : "hover:bg-surface-hover hover:text-fg active:bg-border-hover",
      )}
    >
      {children}
    </button>
  );
}

/** Esconde dinheiro, quantidade e cotação na tela; o estado mora em `lib/privacidade`. */
function BotaoPrivacidade() {
  const oculto = usePrivacidade();
  const Icone = oculto ? EyeOff : Eye;
  return (
    <button
      type="button"
      aria-label="Esconder valores"
      aria-pressed={oculto}
      aria-keyshortcuts="Control+Shift+P"
      title={oculto ? "Mostrar valores (Ctrl+Shift+P)" : "Esconder valores (Ctrl+Shift+P)"}
      onClick={alternarOculto}
      className={cn(
        "inline-flex size-7.5 shrink-0 items-center justify-center rounded-md border transition-colors hover:bg-surface-hover hover:border-hairline-strong hover:text-fg active:bg-border-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus",
        oculto ? "border-esmeralda-border text-positive" : "border-hairline text-fg-muted",
      )}
    >
      <Icone className="size-3.5" aria-hidden="true" />
    </button>
  );
}

const ICONE_DO_TEMA = {
  ouro: appIconOuro,
  barras: appIconBarras,
  escovado: appIconEscovado,
  silver: appIconSilver,
  copper: appIconCopper,
} as const;

/** Subcomponentes navegáveis montados apenas dentro do shell desbloqueado (com Router ativo). */
function PilulaVersaoLink() {
  const backupDesatualizado = useBackupDesatualizado();
  const versao = rotuloVersao(INFO_BUILD);
  const label = backupDesatualizado
    ? `Configurações (${versao}) — backup desatualizado`
    : `Configurações (${versao})`;

  return (
    <Link
      to="/configuracoes"
      aria-label={label}
      title={`${descricaoBuild(INFO_BUILD)} · Configurações`}
      className="relative shrink-0 select-none rounded-full border border-hairline-strong bg-bg-elev px-2 py-0.5 font-mono text-selo font-normal text-fg-muted tabular-nums transition-colors hover:border-border-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-focus"
    >
      {versao}
      {backupDesatualizado && (
        <span
          aria-hidden="true"
          className="absolute -top-0.5 -right-0.5 size-1.5 rounded-full bg-warning"
        />
      )}
    </Link>
  );
}

function NavegacaoH1() {
  return (
    <nav aria-label="Abas" className="flex flex-wrap items-center justify-center gap-0.5">
      {ABAS_H1.map((aba) => (
        <NavLink
          key={aba.to}
          to={aba.to}
          end={aba.end}
          className={({ isActive }) =>
            cn(
              "mx-1 border-b-2 px-1.5 py-2.5 text-rotulo whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-focus",
              isActive
                ? "border-positive font-semibold text-fg"
                : "border-transparent text-fg-muted hover:text-fg",
            )
          }
        >
          {aba.label}
        </NavLink>
      ))}
    </nav>
  );
}

function SeletorMesRotaInicial() {
  const { pathname } = useLocation();
  if (pathname !== "/") return null;
  return <SeletorMesCompacto />;
}

interface TitlebarEstruturaProps {
  icone: string;
  navegavel: boolean;
  aoAbrirCentral?: () => void;
  minimize: () => void;
  toggleMaximize: () => void;
  close: () => void;
}

function TitlebarEstrutura({
  icone,
  navegavel,
  aoAbrirCentral,
  minimize,
  toggleMaximize,
  close,
}: TitlebarEstruturaProps) {
  return (
    <header
      onMouseDown={(e) => {
        iniciarArrasteSeLivre(e.nativeEvent, appWindow, {
          permitirDuploClique: true,
          respeitarDragRegionNativo: true,
        });
      }}
      className="flex min-h-11.5 shrink-0 flex-wrap items-center justify-between gap-3 border-b border-hairline bg-bg-window pl-3"
    >
      <div className="flex min-h-11.5 min-w-0 items-center gap-1">
        <div
          data-tauri-drag-region
          className="flex h-full min-w-0 items-center gap-2 overflow-hidden text-rotulo font-semibold text-fg"
        >
          <img
            src={icone}
            alt=""
            width={18}
            height={18}
            className="size-4.5 shrink-0 select-none pointer-events-none rounded-xs"
          />
          <span className="truncate select-none pointer-events-none">Planejador de Contas</span>
          {navegavel ? (
            <PilulaVersaoLink />
          ) : (
            <span
              className="shrink-0 select-none rounded-full border border-hairline-strong bg-bg-elev px-2 py-0.5 font-mono text-selo font-normal text-fg-muted tabular-nums"
              title={descricaoBuild(INFO_BUILD)}
            >
              {rotuloVersao(INFO_BUILD)}
            </span>
          )}
        </div>
        {navegavel && <SeletorMesRotaInicial />}
      </div>

      {navegavel && <NavegacaoH1 />}

      <div className="flex shrink-0 items-center gap-2 pointer-events-auto">
        {aoAbrirCentral && (
          <button
            type="button"
            onClick={aoAbrirCentral}
            aria-haspopup="dialog"
            aria-keyshortcuts="Control+K"
            aria-label="Buscar (Ctrl K)"
            title="Buscar (Ctrl K)"
            className="inline-flex size-7.5 shrink-0 items-center justify-center rounded-md border border-hairline text-fg-muted transition-colors hover:bg-surface-hover hover:border-hairline-strong hover:text-fg focus-visible:outline-2 focus-visible:outline-focus"
          >
            <Search className="size-3.5" aria-hidden="true" />
          </button>
        )}
        {navegavel && <LivrinhoFrase />}
        <BotaoPrivacidade />
        <span aria-hidden="true" className="mx-0.5 h-4 w-px bg-hairline-strong" />
        <div className="flex items-center">
          <WindowButton onClick={minimize} label="Minimizar">
            <Minus className="size-3.5" />
          </WindowButton>
          <BotaoMaximizar aoAlternar={toggleMaximize} />
          <WindowButton onClick={close} label="Fechar" variant="close">
            <X className="size-3.5" />
          </WindowButton>
        </div>
      </div>
    </header>
  );
}

/** Isola a leitura do Router para que telas travadas ou mocks parciais sem `useInRouterContext` não quebrem. */
function TitlebarComRouter(props: Omit<TitlebarEstruturaProps, "navegavel">) {
  const dentroDoRouter = useInRouterContext();
  return <TitlebarEstrutura {...props} navegavel={dentroDoRouter} />;
}

export const Titlebar = memo(function Titlebar({
  aoAbrirCentral,
}: {
  aoAbrirCentral?: () => void;
} = {}) {
  const { data: temaAtual } = useIconThemeRead();
  const icone = ICONE_DO_TEMA[temaEfetivo(temaAtual)];

  const minimize = useCallback(() => {
    void appWindow.minimize().catch(() => {});
  }, []);
  const toggleMaximize = useCallback(() => {
    void appWindow.toggleMaximize().catch(() => {});
  }, []);
  const close = useCallback(() => {
    void appWindow.close().catch(() => {});
  }, []);

  if (aoAbrirCentral) {
    return (
      <TitlebarComRouter
        icone={icone}
        aoAbrirCentral={aoAbrirCentral}
        minimize={minimize}
        toggleMaximize={toggleMaximize}
        close={close}
      />
    );
  }

  return (
    <TitlebarEstrutura
      icone={icone}
      navegavel={false}
      minimize={minimize}
      toggleMaximize={toggleMaximize}
      close={close}
    />
  );
});
