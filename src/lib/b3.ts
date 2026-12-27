import { plural } from "@/lib/format";
import type { ResumoImportacao, StatusB3 } from "@/types/domain";

export const URL_AREA_INVESTIDOR = "https://www.investidor.b3.com.br";

/** "12 novas · 29 já existiam · 1 ativo atualizado · 1 precisa de saldo de abertura" */
export function textoResumoImportacao(r: ResumoImportacao): string {
  const partes = [plural(r.novas, "nova", "novas")];
  if (r.jaExistiam > 0) partes.push(`${r.jaExistiam} já existia${r.jaExistiam === 1 ? "" : "m"}`);
  if (r.desconhecidas > 0) partes.push(plural(r.desconhecidas, "movimento não reconhecido", "movimentos não reconhecidos"));
  if (r.ativosAtualizados > 0) partes.push(plural(r.ativosAtualizados, "ativo atualizado", "ativos atualizados"));
  if (r.pendencias > 0) partes.push(`${r.pendencias} precisa${r.pendencias === 1 ? "" : "m"} de saldo de abertura`);
  return partes.join(" · ");
}

export function totalPendencias(s: StatusB3): number {
  return s.semVinculo.length + s.incompletos.length + s.rendaFixaAberta.length;
}
