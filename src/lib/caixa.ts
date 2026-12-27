import { formatVencimento } from "@/lib/format";

/** Datas da caixa de entrada: banco/IPC em ISO, tela sempre DD/MM/AAAA. */
export function isoParaBr(iso: string | null): string {
  return formatVencimento(iso, { comAno: true }) ?? "";
}

export function mascararData(valor: string): string {
  const digitos = valor.replace(/\D/g, "").slice(0, 8);
  if (digitos.length <= 2) return digitos;
  if (digitos.length <= 4) return `${digitos.slice(0, 2)}/${digitos.slice(2)}`;
  return `${digitos.slice(0, 2)}/${digitos.slice(2, 4)}/${digitos.slice(4)}`;
}

export function expandirAnoData(valor: string): string {
  const partes = /^(\d{2})\/(\d{2})\/(\d{2})$/.exec(valor.trim());
  if (!partes) return valor;
  const [, dia, mes, aa] = partes;
  return `${dia}/${mes}/20${aa}`;
}

export function brParaIso(br: string): string | null {
  const expandido = expandirAnoData(br);
  const partes = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(expandido.trim());
  if (!partes) return null;
  const [, dia, mes, ano] = partes;
  const data = new Date(Number(ano), Number(mes) - 1, Number(dia));
  const existe =
    data.getFullYear() === Number(ano) && data.getMonth() === Number(mes) - 1 && data.getDate() === Number(dia);
  return existe ? `${ano}-${mes}-${dia}` : null;
}
