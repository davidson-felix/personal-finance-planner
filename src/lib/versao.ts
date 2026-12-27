/**
 * Identidade do build em execução — responde "este app que está aberto é
 * a versão com a correção?" sem adivinhação. Os valores são gravados no
 * bundle pelo Vite em tempo de build (`define` em vite.config.ts); a versão
 * vem de package.json, a fonte única (fonte única do app).
 */
export interface InfoBuild {
  versao: string;
  /** Hash curto do commit; null quando o build foi feito fora do git. */
  commit: string | null;
  dataIso: string;
  /** Build feito com alterações não commitadas — não reproduzível. */
  alteracoesPendentes: boolean;
}

export const INFO_BUILD: InfoBuild = {
  versao: typeof __APP_VERSION__ === "string" ? __APP_VERSION__ : "0.0.0",
  commit: typeof __APP_COMMIT__ === "string" ? __APP_COMMIT__ : null,
  dataIso: typeof __APP_BUILD_DATE__ === "string" ? __APP_BUILD_DATE__ : new Date().toISOString(),
  alteracoesPendentes: typeof __APP_DIRTY__ === "boolean" ? __APP_DIRTY__ : false,
};

export function rotuloVersao(info: InfoBuild): string {
  return `v${info.versao}${info.alteracoesPendentes ? "-dev" : ""}`;
}

function dataPtBr(dataIso: string): string {
  const [ano, mes, dia] = dataIso.slice(0, 10).split("-");
  return `${dia}/${mes}/${ano}`;
}

export function descricaoBuild(info: InfoBuild): string {
  const partes = [rotuloVersao(info)];
  if (info.commit) partes.push(`commit ${info.commit}`);
  partes.push(`build ${dataPtBr(info.dataIso)}`);
  if (info.alteracoesPendentes) partes.push("com alterações não commitadas");
  return partes.join(" · ");
}
