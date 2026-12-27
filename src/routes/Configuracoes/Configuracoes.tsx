import { memo, useCallback, useEffect, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import { useBackupDesatualizado, useBackupStatus } from "@/hooks/useBackup";
import { useExtracaoStatus } from "@/hooks/useExtracao";
import { useHoje } from "@/hooks/useHoje";
import { useProtecaoStatus } from "@/hooks/useProtecao";
import { useSegurancaRead } from "@/hooks/useSeguranca";
import { validadeDoTeste } from "@/lib/protecao";
import { useCtrlZDesfazer } from "@/lib/desfazerProtecao";
import {
  ASSUNTOS,
  ASSUNTO_DA_SECAO,
  type AssuntoConfig,
  type EstadoNavegacaoConfig,
} from "./ancoras";
import { FaixaSaude } from "./FaixaSaude";
import { MenuAssuntos } from "./MenuAssuntos";
import { SecaoAparencia } from "./SecaoAparencia";
import { SecaoSistema } from "./SecaoSistema";
import { SecaoBackup } from "./SecaoBackup";
import { SecaoBancoDados } from "./SecaoBancoDados";
import { SecaoProtecao } from "./SecaoProtecao";
import { SecaoIdentidadeVisual } from "./SecaoIdentidadeVisual";
import { SecaoImportacao } from "./SecaoImportacao";
import { SecaoPastaDocumentos } from "./SecaoPastaDocumentos";
import { SecaoSenhasPdf } from "./SecaoSenhasPdf";
import { SecaoSobre } from "./SecaoSobre";
import { SecaoNotificacoes, SecaoRodape } from "./SecoesPreferencias";
import { GrupoConfig, idTituloSecao, MaisOpcoes } from "./SecaoConfig";

const ConteudoAssunto = memo(function ConteudoAssunto({
  assunto,
  senhaPdfFalta,
  aoIrParaBackup,
}: {
  assunto: AssuntoConfig;
  senhaPdfFalta?: boolean;
  aoIrParaBackup: () => void;
}) {
  switch (assunto) {
    case "protecao":
      return (
        <div className="flex flex-col gap-4">
          <GrupoConfig>
            <SecaoProtecao parte="basico" aoIrParaBackup={aoIrParaBackup} />
          </GrupoConfig>
          <MaisOpcoes key="mais-protecao" n={9}>
            <GrupoConfig>
              <SecaoProtecao parte="avancado" aoIrParaBackup={aoIrParaBackup} />
            </GrupoConfig>
          </MaisOpcoes>
        </div>
      );
    case "backup":
      return (
        <div className="flex flex-col gap-4">
          <GrupoConfig>
            <SecaoBackup parte="basico" />
          </GrupoConfig>
          <MaisOpcoes key="mais-backup" n={2}>
            <GrupoConfig>
              <SecaoBackup parte="avancado" />
            </GrupoConfig>
          </MaisOpcoes>
        </div>
      );
    case "arquivos":
      return (
        <div className="flex flex-col gap-4">
          <GrupoConfig>
            <SecaoPastaDocumentos parte="basico" />
            <SecaoSenhasPdf parte="basico" senhaPdfFalta={senhaPdfFalta} />
          </GrupoConfig>
          <MaisOpcoes key="mais-arquivos" n={4}>
            <GrupoConfig>
              <SecaoBancoDados parte="avancado" />
              <SecaoImportacao parte="avancado" />
            </GrupoConfig>
          </MaisOpcoes>
        </div>
      );
    case "avisos":
      return (
        <div className="flex flex-col gap-4">
          <GrupoConfig titulo="Notificações">
            <SecaoNotificacoes parte="basico" />
          </GrupoConfig>
          <GrupoConfig titulo="Rodapé">
            <SecaoRodape parte="basico" />
          </GrupoConfig>
        </div>
      );
    case "aparencia":
      return (
        <div className="flex flex-col gap-4">
          <GrupoConfig titulo="Interface & Zoom">
            <SecaoAparencia parte="basico" />
            <SecaoSistema parte="interface" />
          </GrupoConfig>
          <GrupoConfig titulo="Identidade & Sistema">
            <SecaoIdentidadeVisual parte="basico" />
            <SecaoSistema parte="autostart" />
          </GrupoConfig>
        </div>
      );
    case "sobre":
      return (
        <div className="flex flex-col gap-4">
          <GrupoConfig>
            <SecaoSobre parte="basico" />
          </GrupoConfig>
        </div>
      );
  }
});

/**
 * Faixa compacta de Resumo 3s (Proposta B):
 * 3 cartões OLED sem `<h*>` nem `bg-cta`, e sem piscar falso alerta enquanto queries carregam.
 */
const ResumoConfig3s = memo(function ResumoConfig3s() {
  const segurancaQuery = useSegurancaRead();
  const backupQuery = useBackupStatus();
  const desatualizado = useBackupDesatualizado();
  const protecaoQuery = useProtecaoStatus();

  const seguranca = segurancaQuery.data;
  const protecao = protecaoQuery.data;
  const statusBackup = backupQuery.data;

  const protLigadas = protecao?.camadasLigadas ?? 0;
  const totalCamadas = protecao?.totalCamadas ?? 8;

  const textoPin = segurancaQuery.isPending
    ? "Verificando…"
    : segurancaQuery.isError
      ? "—"
      : seguranca?.ativo
        ? `Ativo · ${seguranca.minutosAutoTrava} min`
        : "Desligado";

  const textoCamadas = protecaoQuery.isPending
    ? "Verificando…"
    : protecaoQuery.isError
      ? "—"
      : `${protLigadas} de ${totalCamadas} ligadas`;

  const textoBackup = backupQuery.isPending
    ? "Verificando…"
    : backupQuery.isError
      ? "—"
      : !statusBackup?.ultimoBackup
        ? "Sem backup ainda"
        : desatualizado
          ? "Desatualizado"
          : "Em dia";

  return (
    <section aria-label="Resumo rápido" className="resumo-3s grid grid-cols-1 gap-2.5 sm:grid-cols-3">
      <div className="rounded-xl border border-border bg-surface px-3.5 py-2.5">
        <span className="block text-selo font-semibold tracking-wider text-fg-subtle uppercase">
          PIN ao abrir
        </span>
        <span className="mt-0.5 block text-sm font-medium text-fg">{textoPin}</span>
      </div>
      <div className="rounded-xl border border-border bg-surface px-3.5 py-2.5">
        <span className="block text-selo font-semibold tracking-wider text-fg-subtle uppercase">
          Camadas do cofre
        </span>
        <span className="mt-0.5 block text-sm font-medium text-fg">{textoCamadas}</span>
      </div>
      <div className="rounded-xl border border-border bg-surface px-3.5 py-2.5">
        <span className="block text-selo font-semibold tracking-wider text-fg-subtle uppercase">
          Último backup
        </span>
        <span className="mt-0.5 block text-sm font-medium text-fg">{textoBackup}</span>
      </div>
    </section>
  );
});

/**
 * Proposta B de Configurações (decisão D-CFG-B de 28/11/2026):
 * coluna única centrada, abas horizontais no topo, faixa de resumo 3s e cards OLED agrupados.
 */
export function Configuracoes() {
  const location = useLocation();
  const estadoNav = location.state as EstadoNavegacaoConfig | null;
  const secaoInicial = estadoNav?.secao;
  const assuntoInicial: AssuntoConfig =
    secaoInicial && ASSUNTO_DA_SECAO[secaoInicial]
      ? ASSUNTO_DA_SECAO[secaoInicial]
      : "protecao";

  const [assuntoAtivo, setAssuntoAtivo] = useState<AssuntoConfig>(assuntoInicial);
  const assuntoAtivoRef = useRef(assuntoAtivo);
  const focoPendente = useRef<string | null>(secaoInicial ?? null);
  const focoTituloPendente = useRef(false);
  const tituloAssuntoRef = useRef<HTMLHeadingElement>(null);
  useCtrlZDesfazer();

  useEffect(() => {
    assuntoAtivoRef.current = assuntoAtivo;
  }, [assuntoAtivo]);

  const mudarAssunto = useCallback((novo: AssuntoConfig, focarTitulo = false) => {
    if (focarTitulo) {
      if (novo === assuntoAtivoRef.current) {
        focoTituloPendente.current = false;
        tituloAssuntoRef.current?.focus();
      } else {
        focoTituloPendente.current = true;
      }
    }
    setAssuntoAtivo(novo);
  }, []);

  const abrirSecao = useCallback(
    (destino: AssuntoConfig, secao?: string) => {
      if (!secao || secao === destino) {
        mudarAssunto(destino, true);
        return;
      }
      focoPendente.current = secao;
      if (assuntoAtivoRef.current === destino) {
        const el =
          document.getElementById(idTituloSecao(secao)) ??
          document.getElementById(secao) ??
          document.getElementById(`titulo-assunto-${destino}`);
        if (el) {
          el.focus();
          focoPendente.current = null;
        }
      }
      setAssuntoAtivo(destino);
    },
    [mudarAssunto],
  );

  useEffect(() => {
    if (focoTituloPendente.current) {
      tituloAssuntoRef.current?.focus();
      focoTituloPendente.current = false;
      return;
    }
    if (focoPendente.current) {
      const secao = focoPendente.current;
      focoPendente.current = null;
      const el =
        document.getElementById(idTituloSecao(secao)) ??
        document.getElementById(secao) ??
        document.getElementById(`titulo-assunto-${assuntoAtivo}`);
      el?.focus();
    }
  }, [assuntoAtivo]);

  const { data: statusBackup, isPending: backupCarregando, isError: backupErro } = useBackupStatus();
  const desatualizado = useBackupDesatualizado();
  const { data: extracao, isPending: extracaoCarregando } = useExtracaoStatus();
  const { data: protecao, isPending: protecaoCarregando } = useProtecaoStatus();
  const hoje = useHoje();

  const protLigadas = protecao?.camadasLigadas ?? 0;
  const ultimoTesteEm = protecao?.backupCifrado?.ultimoTesteEm ?? null;
  const validade = validadeDoTeste(ultimoTesteEm, hoje);
  const backupEmDia = !backupErro && !desatualizado && Boolean(statusBackup?.ultimoBackup);
  const testeOk = !backupErro && Boolean(validade && !validade.vencido);
  const senhaPdfFalta = Boolean(extracao?.senhaPdfFalta);

  const statusMap: Record<AssuntoConfig, "ok" | "warn" | "neutro"> = {
    protecao: protecaoCarregando ? "neutro" : protLigadas >= 6 ? "ok" : "warn",
    backup: backupCarregando || protecaoCarregando ? "neutro" : backupEmDia && testeOk ? "ok" : "warn",
    arquivos: extracaoCarregando ? "neutro" : senhaPdfFalta ? "warn" : "ok",
    avisos: "neutro",
    aparencia: "neutro",
    sobre: "neutro",
  };

  const aoIrParaBackup = useCallback(() => mudarAssunto("backup", true), [mudarAssunto]);

  const assuntoObj = ASSUNTOS.find((item) => item.id === assuntoAtivo) ?? ASSUNTOS[0];

  return (
    <div className="pagina mx-auto w-full max-w-3xl">
      <header className="mb-5 flex flex-wrap items-center justify-between gap-3 border-b border-border pb-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-fg">Configurações</h1>
          <p className="mt-0.5 text-rotulo text-fg-muted">
            Segurança, backups, arquivos e preferências do app.
          </p>
        </div>
        <FaixaSaude aoAbrir={abrirSecao} />
      </header>

      <div className="b flex flex-col gap-5">
        <MenuAssuntos ativo={assuntoAtivo} aoMudarAssunto={mudarAssunto} statusMap={statusMap} />

        <ResumoConfig3s />

        <div className="b-main min-w-0 w-full">
          <h2
            id={`titulo-assunto-${assuntoAtivo}`}
            ref={tituloAssuntoRef}
            tabIndex={-1}
            className="text-lg font-semibold text-fg outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cta"
          >
            {assuntoObj.nome}
          </h2>
          <p className="sub mt-0.5 text-sm text-fg-muted">{assuntoObj.descricao}</p>
          <div className="rows mt-3">
            <ConteudoAssunto
              assunto={assuntoAtivo}
              senhaPdfFalta={senhaPdfFalta}
              aoIrParaBackup={aoIrParaBackup}
            />
          </div>
        </div>
      </div>
    </div>
  );
}
