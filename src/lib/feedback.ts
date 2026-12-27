import { toast } from "sonner";

/** Duração do toast de gravação bem-sucedida: confirma sem ficar na frente. */
export const DURACAO_TOAST_GRAVADO = 2000;
/** Duração do toast com ação de desfazer. */
export const DURACAO_TOAST_DESFAZER = 5000;

/**
 * Confirmação efêmera de gravação atômica (2 s).
 */
export function avisarGravado(mensagem: string) {
  toast.success(mensagem, { duration: DURACAO_TOAST_GRAVADO });
}

/**
 * Confirmação com ação Desfazer por 5 s.
 */
export function avisarComDesfazer(mensagem: string, aoDesfazer: () => void | Promise<void>) {
  // Guarda síncrona: o toast continua na tela por um instante, e um segundo clique desfaria duas vezes.
  let acionado = false;
  toast.success(mensagem, {
    duration: DURACAO_TOAST_DESFAZER,
    action: {
      label: "Desfazer",
      onClick: () => {
        if (acionado) return;
        acionado = true;
        return aoDesfazer();
      },
    },
  });
}

/**
 * Erro persistente (duration: Infinity) com botão de fechar.
 */
export function avisarErro(mensagem: string) {
  toast.error(mensagem, {
    id: mensagem,
    duration: Infinity,
    closeButton: true,
  });
}
