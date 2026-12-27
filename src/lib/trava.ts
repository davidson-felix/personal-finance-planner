/**
 * Estado de "desbloqueado nesta sessão" — vive em `sessionStorage`
 * (esquece ao fechar o app, igual ao original) em vez de um estado React:
 * o guard de rota (`useTravaGuard`) e a tela de bloqueio (`Bloqueio.tsx`)
 * não compartilham árvore de componentes, então precisam de uma fonte
 * comum fora de ambos.
 */
import { invokeCommand } from "@/lib/tauri";

const CHAVE_DESBLOQUEADO = "trava:desbloqueado";
const CHAVE_ATIVIDADE = "trava:ultima-atividade";

export function marcarDesbloqueado() {
  sessionStorage.setItem(CHAVE_DESBLOQUEADO, "1");
  registrarAtividade();
}

export function marcarBloqueado() {
  sessionStorage.removeItem(CHAVE_DESBLOQUEADO);
  avisarRustQueTravou();
}

/** O Rust também precisa saber: comando de exportação recusa com o app travado (a trava não pode ser só da tela). */
function avisarRustQueTravou(tentativa = 1) {
  try {
    // Uma segunda tentativa cobre um IPC que falhou à toa; sem ela o Rust ficaria destravado com a tela travada.
    void invokeCommand<void>("seguranca_travar").catch(() => {
      if (tentativa < 2) avisarRustQueTravou(tentativa + 1);
    });
  } catch {
    // Fora do Tauri (testes de tela) não há Rust para avisar.
  }
}

export function registrarAtividade() {
  sessionStorage.setItem(CHAVE_ATIVIDADE, String(Date.now()));
}

/**
 * `true` quando a sessão deveria travar. `null` = trava por inatividade desligada (camada 6): só a abertura
 * do app, ainda não desbloqueada, pede o PIN.
 */
export function precisaTravar(minutosAutoTrava: number | null): boolean {
  if (sessionStorage.getItem(CHAVE_DESBLOQUEADO) !== "1") return true;
  if (minutosAutoTrava === null) return false;
  if (!Number.isFinite(minutosAutoTrava) || minutosAutoTrava <= 0) return true;
  const raw = sessionStorage.getItem(CHAVE_ATIVIDADE);
  if (!raw) return true;
  const ultima = Number(raw);
  if (!Number.isFinite(ultima) || ultima <= 0) return true;
  return Date.now() - ultima > minutosAutoTrava * 60_000;
}
