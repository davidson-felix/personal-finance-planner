import { useEffect, useRef } from "react";
import { useNavigate } from "react-router-dom";
import { listen } from "@tauri-apps/api/event";
import { useProtecaoStatus } from "@/hooks/useProtecao";
import { useSegurancaRead } from "@/hooks/useSeguranca";
import { marcarBloqueado, precisaTravar, registrarAtividade } from "@/lib/trava";

const EVENTOS_ATIVIDADE = ["mousemove", "keydown", "mousedown"] as const;
const INTERVALO_CHECAGEM_MS = 30_000;
/** B2: mouse de polling alto dispara centenas de `mousemove` por segundo; a trava conta minutos. */
const INTERVALO_GRAVACAO_MS = 1_000;
/** Emitido por `janela::interceptar_fechamento` (Rust) depois de esconder a janela na bandeja. */
const EVENTO_NA_BANDEJA = "janela:na-bandeja";

/**
 * Guarda a árvore de rotas normais: quando o bloqueio está ativo e a sessão
 * não está desbloqueada (ou ficou ociosa além de `minutosAutoTrava`),
 * redireciona pra `/bloqueio`. Montado uma vez em `AppShell` — todas as
 * telas normais vivem dentro dela.
 *
 * A camada «Travar por inatividade» (Proteção) liga a ociosidade; sem ela, o
 * PIN só é pedido ao abrir. Status da Proteção ainda não lido conta como
 * ligada: na dúvida, trava.
 */
export function useTravaGuard() {
  const navigate = useNavigate();
  const { data: seguranca, isPending: segurancaPendente, isError: erroNaLeitura } = useSegurancaRead();
  const { data: protecao } = useProtecaoStatus();
  const ultimaGravacao = useRef(0);

  let sessaoDesbloqueada = false;
  try {
    sessaoDesbloqueada = sessionStorage.getItem("trava:desbloqueado") === "1";
  } catch {
    sessaoDesbloqueada = false;
  }

  // Falhar fechado: sem ler a segurança não se sabe se há PIN, então o app fica na tela de bloqueio («Tentar de novo»).
  const leituraFalhou = erroNaLeitura === true && seguranca === undefined;
  useEffect(() => {
    if (!leituraFalhou) return;
    marcarBloqueado();
    navigate("/bloqueio", { replace: true });
  }, [leituraFalhou, navigate]);

  const pinAtivo = seguranca?.ativo === true;
  const retendoCasca =
    (segurancaPendente && !sessaoDesbloqueada) ||
    leituraFalhou ||
    (pinAtivo && !sessaoDesbloqueada);
  const porInatividade = protecao?.bloqueioInatividade.ativo ?? true;
  const minutos = pinAtivo && porInatividade ? seguranca.minutosAutoTrava : null;
  // Opção dentro da camada: com a camada desligada a tela nem mostra o interruptor, então não vale.
  const travarNaBandeja = minutos !== null && protecao?.bloqueioInatividade.travarNaBandeja === true;

  useEffect(() => {
    if (!pinAtivo) return;

    function checar(): boolean {
      if (!precisaTravar(minutos)) return false;
      marcarBloqueado();
      navigate("/bloqueio", { replace: true });
      return true;
    }

    // PC voltando da suspensão: o primeiro movimento confere o limite antes de renovar a sessão.
    function aoAgir() {
      if (checar()) return;
      const agora = Date.now();
      if (agora - ultimaGravacao.current < INTERVALO_GRAVACAO_MS) return;
      ultimaGravacao.current = agora;
      registrarAtividade();
    }

    function aoMudarVisibilidade() {
      if (document.visibilityState === "visible") {
        checar();
      }
    }

    checar();
    EVENTOS_ATIVIDADE.forEach((e) =>
      window.addEventListener(e, aoAgir, { capture: true, passive: true })
    );
    document.addEventListener("visibilitychange", aoMudarVisibilidade);
    const intervalo = setInterval(checar, INTERVALO_CHECAGEM_MS);
    return () => {
      EVENTOS_ATIVIDADE.forEach((e) =>
        window.removeEventListener(e, aoAgir, { capture: true })
      );
      document.removeEventListener("visibilitychange", aoMudarVisibilidade);
      clearInterval(intervalo);
    };
  }, [pinAtivo, minutos, navigate]);

  useEffect(() => {
    if (!travarNaBandeja) return;
    // Fora do Tauri (testes de tela) o `listen` rejeita; sem janela não há bandeja.
    const parar = listen(EVENTO_NA_BANDEJA, () => {
      marcarBloqueado();
      navigate("/bloqueio", { replace: true });
    }).catch(() => null);
    return () => {
      void parar.then((desligar) => desligar?.());
    };
  }, [travarNaBandeja, navigate]);

  return { retendoCasca };
}
