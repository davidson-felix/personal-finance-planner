import type { CamadaProtecaoId, InatividadeConfigDto, ProtecaoStatusDto } from "@/types/protecao";

const UM_DIA_MS = 24 * 60 * 60 * 1000;
/** O teste de restauração vale 7 dias (P6 §4.3). */
export const VALIDADE_TESTE_DIAS = 7;

const NUVENS: Record<string, string> = {
  onedrive: "OneDrive",
  gdrive: "Google Drive",
  dropbox: "Dropbox",
  syncthing: "Syncthing",
};

const FORMATO_DIA = new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "2-digit" });
const FORMATO_DIA_HORA = new Intl.DateTimeFormat("pt-BR", {
  day: "2-digit",
  month: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
});

export function dia(iso: string): string {
  return FORMATO_DIA.format(new Date(iso));
}

export function diaHora(iso: string): string {
  return FORMATO_DIA_HORA.format(new Date(iso));
}

/** `pasta_sincronizada_onedrive` → "OneDrive"; código novo sem nome conhecido vira "uma pasta sincronizada". */
export function nomeDaNuvem(codigo: string): string {
  return NUVENS[codigo.replace("pasta_sincronizada_", "")] ?? "uma pasta sincronizada";
}

function venceEm(ultimoTesteEm: string): Date {
  return new Date(new Date(ultimoTesteEm).getTime() + VALIDADE_TESTE_DIAS * UM_DIA_MS);
}

/** "Venceu em 19/10" (já passou) ou "vale 4 d" (ainda vale). `null` se nunca foi testado. */
export function validadeDoTeste(ultimoTesteEm: string | null, agora: Date): { vencido: boolean; texto: string } | null {
  if (ultimoTesteEm === null) return null;
  const limite = venceEm(ultimoTesteEm);
  if (agora.getTime() > limite.getTime()) return { vencido: true, texto: `Venceu em ${dia(limite.toISOString())}` };
  const dias = Math.max(1, Math.ceil((limite.getTime() - agora.getTime()) / UM_DIA_MS));
  return { vencido: false, texto: `vale ${dias} d` };
}

function ligadaNoStatus(status: ProtecaoStatusDto, camada: CamadaProtecaoId): boolean | null {
  switch (camada) {
    case "discoProtegido":
      return status.discoProtegido.ativo;
    case "pastasSeguras":
      return status.pastasSeguras.ativo;
    case "modoPrivacidade":
      return status.modoPrivacidade.ativo;
    case "bloqueioInatividade":
      return status.bloqueioInatividade.ativo;
    case "capturaBloqueada":
      // «Não aplicada» é o flag ligado: o interruptor mostra a escolha, o texto diz que o Windows recusou.
      return status.capturaBloqueada.ativo || status.capturaBloqueada.naoAplicada;
    default:
      return null;
  }
}

/**
 * Resposta imediata ao ligar (≤100 ms): troca o interruptor e o placar antes do IPC voltar.
 * O DTO do comando substitui este cálculo assim que chega.
 */
export function aplicarAlternancia(status: ProtecaoStatusDto, camada: CamadaProtecaoId, ativar: boolean): ProtecaoStatusDto {
  const antes = ligadaNoStatus(status, camada);
  if (antes === null || antes === ativar) return status;
  const proximo: ProtecaoStatusDto = { ...status, camadasLigadas: status.camadasLigadas + (ativar ? 1 : -1) };
  switch (camada) {
    case "capturaBloqueada":
      // A captura «Não aplicada» não entrava no placar; desligá-la não tira ponto.
      return {
        ...status,
        camadasLigadas: status.camadasLigadas + (ativar ? 1 : 0) - (status.capturaBloqueada.ativo ? 1 : 0),
        capturaBloqueada: { ativo: ativar, naoAplicada: false },
      };
    case "discoProtegido":
      return { ...proximo, discoProtegido: { ...status.discoProtegido, ativo: ativar } };
    case "pastasSeguras":
      return { ...proximo, pastasSeguras: { ...status.pastasSeguras, ativo: ativar } };
    case "modoPrivacidade":
      // Desligar a camada leva o «sempre oculto» junto (o banco não aceita um sem a outra).
      return { ...proximo, modoPrivacidade: { ativo: ativar, sempreAbrirOculto: ativar && status.modoPrivacidade.sempreAbrirOculto } };
    default:
      return { ...proximo, bloqueioInatividade: { ...status.bloqueioInatividade, ativo: ativar } };
  }
}

export function aplicarInatividade(status: ProtecaoStatusDto, dados: InatividadeConfigDto): ProtecaoStatusDto {
  return {
    ...status,
    bloqueioInatividade: { ...status.bloqueioInatividade, minutos: dados.minutos, travarNaBandeja: dados.travarNaBandeja },
  };
}

export function aplicarPrivacidade(status: ProtecaoStatusDto, sempreAbrirOculto: boolean): ProtecaoStatusDto {
  return { ...status, modoPrivacidade: { ...status.modoPrivacidade, sempreAbrirOculto } };
}
