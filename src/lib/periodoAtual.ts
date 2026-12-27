import { ORDEM_MESES } from "@/lib/format";

function converterMesParaNumero(m: string): number | null {
  const num = parseInt(m, 10);
  if (!Number.isNaN(num) && num >= 1 && num <= 12) return num;
  const idx = ORDEM_MESES.indexOf(m.toUpperCase() as (typeof ORDEM_MESES)[number]);
  if (idx >= 0) return idx + 1;
  return null;
}

export function escolherMesInicial(meses: string[], ano: string | undefined, hoje: Date): string | undefined {
  if (meses.length === 0) return undefined;
  const anoHoje = String(hoje.getFullYear());
  if (ano === anoHoje) {
    const mesHojeNum = hoje.getMonth() + 1;
    const mesHoje = meses.find((m) => converterMesParaNumero(m) === mesHojeNum);
    if (mesHoje) return mesHoje;
    const naoFuturos = meses.filter((m) => {
      const n = converterMesParaNumero(m);
      return n !== null && n <= mesHojeNum;
    });
    if (naoFuturos.length > 0) return naoFuturos[naoFuturos.length - 1];
  }
  return meses[meses.length - 1];
}

export function escolherAnoInicial(anos: string[], anoHoje: string, fallback: string | undefined): string | undefined {
  if (anos.length === 0) return fallback;
  if (anos.includes(anoHoje)) return anoHoje;
  const anoHojeNum = parseInt(anoHoje, 10);
  const naoFuturos = anos.filter((a) => {
    const n = parseInt(a, 10);
    return !Number.isNaN(n) && n <= anoHojeNum;
  });
  if (naoFuturos.length > 0) return naoFuturos[naoFuturos.length - 1];
  return anos[anos.length - 1] ?? fallback;
}
