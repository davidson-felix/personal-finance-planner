import { useCallback, useEffect, useMemo, useState } from "react";

/** O mínimo de uma série que a escolha de visibilidade precisa. */
export interface SerieAlternavel {
  chave: string;
  /** Identidade estável para lembrar a escolha (padrão: `chave`). */
  id?: string;
  /** Começa desligada até o usuário ligar. */
  inicialmenteOculta?: boolean;
  /** Motivo curto de a série não existir agora ("sem taxa hoje") — não liga. */
  indisponivel?: string;
}

/** O que a legenda precisa: quais séries estão visíveis e como alternar uma. */
export interface Visibilidade {
  visiveis: ReadonlySet<string>;
  alternar: (id: string) => void;
}

/** Escolhas do usuário por série: `true` ligada, `false` desligada; ausente = padrão. */
type Escolhas = Readonly<Record<string, boolean>>;

const PREFIXO_CHAVE = "grafico-series:v1:";

export const idDaSerie = (s: SerieAlternavel) => s.id ?? s.chave;

function lerEscolhas(idPersistencia: string | undefined): Escolhas {
  if (!idPersistencia) return {};
  try {
    const bruto: unknown = JSON.parse(localStorage.getItem(PREFIXO_CHAVE + idPersistencia) ?? "{}");
    if (typeof bruto !== "object" || bruto === null || Array.isArray(bruto)) return {};
    return Object.fromEntries(Object.entries(bruto).filter(([, v]) => typeof v === "boolean"));
  } catch {
    // Armazenamento bloqueado ou JSON corrompido: volta ao padrão, sem quebrar o gráfico.
    return {};
  }
}

function gravarEscolhas(idPersistencia: string | undefined, escolhas: Escolhas) {
  if (!idPersistencia) return;
  try {
    localStorage.setItem(PREFIXO_CHAVE + idPersistencia, JSON.stringify(escolhas));
  } catch {
    // Sem armazenamento a escolha vale só nesta sessão — comportamento aceito.
  }
}

/**
 * Séries visíveis: as disponíveis que o usuário ligou (ou que vêm ligadas
 * por padrão). Nunca vazio enquanto houver alguma disponível — se a única
 * ligada ficou indisponível, a primeira disponível aparece no lugar.
 */
function calcularVisiveis(series: readonly SerieAlternavel[], escolhas: Escolhas): ReadonlySet<string> {
  const disponiveis = series.filter((s) => !s.indisponivel);
  const ligadas = disponiveis.filter((s) => escolhas[idDaSerie(s)] ?? !s.inicialmenteOculta);
  const visiveis = ligadas.length > 0 ? ligadas : disponiveis.slice(0, 1);
  return new Set(visiveis.map(idDaSerie));
}

/**
 * Liga/desliga séries da legenda, lembrando a escolha por gráfico em
 * `localStorage` (`idPersistencia`; sem ele, só na sessão). A última série
 * visível não desliga.
 */
export function useSeriesVisiveis(series: readonly SerieAlternavel[], idPersistencia?: string): Visibilidade {
  const [escolhas, setEscolhas] = useState<Escolhas>(() => lerEscolhas(idPersistencia));
  const visiveis = useMemo(() => calcularVisiveis(series, escolhas), [series, escolhas]);
  useEffect(() => gravarEscolhas(idPersistencia, escolhas), [idPersistencia, escolhas]);

  // Atualização funcional: dois cliques seguidos (antes do próximo render) não se sobrescrevem.
  const alternar = useCallback(
    (id: string) =>
      setEscolhas((atuais) => {
        const serie = series.find((s) => idDaSerie(s) === id);
        if (!serie || serie.indisponivel) return atuais;
        const agora = calcularVisiveis(series, atuais);
        const ligada = agora.has(id);
        return ligada && agora.size <= 1 ? atuais : { ...atuais, [id]: !ligada };
      }),
    [series],
  );

  return useMemo(() => ({ visiveis, alternar }), [visiveis, alternar]);
}
