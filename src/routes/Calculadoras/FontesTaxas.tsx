import { LinkFonte } from "@/components/AuditoriaFonte";
import { formatVencimento } from "@/lib/format";
import type { TaxaReferencia, TaxasReferencia } from "@/types/calculadoras";
import { ID_SERIE, formatMicroPct } from "./seriesJuros";

interface LinhaTaxa {
  id: string;
  nome: string;
  unidade: string;
  observacao: string;
  taxa: TaxaReferencia | null | undefined;
}

function Linha({ nome, unidade, observacao, taxa }: Omit<LinhaTaxa, "id"> & { taxa: TaxaReferencia }) {
  return (
    <li className="flex flex-wrap items-baseline gap-x-1.5">
      <span>
        {nome} <span className="font-mono tabular-nums text-fg-muted">{formatMicroPct(taxa.valorMicroPct)}</span> {unidade}, referência{" "}
        {formatVencimento(taxa.dataReferencia, { comAno: true })} · {taxa.fonteNome} · {observacao}
      </span>
      {taxa.desatualizada && <span className="text-warning">· desatualizada (mais de 5 dias úteis)</span>}
      <LinkFonte href={taxa.fonteUrl}>{`Ver o dado oficial (${nome})`}</LinkFonte>
    </li>
  );
}

/**
 * Auditoria das taxas de comparação, logo abaixo do gráfico: valor, data de
 * referência, série do SGS e o link para a consulta exata que o app fez.
 * Só aparece com poupança ou CDI ligados (ligada sempre tem taxa: sem ela a
 * legenda desabilita a série e diz "sem taxa hoje").
 */
export function FontesTaxas({ taxas, visiveis }: { taxas: TaxasReferencia | undefined; visiveis: ReadonlySet<string> }) {
  const linhas: LinhaTaxa[] = [
    {
      id: ID_SERIE.poupanca,
      nome: "Poupança",
      unidade: "ao mês",
      observacao: "já inclui a TR; isenta de IR",
      taxa: taxas?.poupanca,
    },
    {
      id: ID_SERIE.cdi,
      nome: "CDI",
      unidade: "ao ano",
      observacao: "bruto, antes do IR; rende todo mês à taxa mensal equivalente",
      taxa: taxas?.cdi,
    },
  ];
  const ligadas = linhas.flatMap(({ taxa, ...l }) => (taxa && visiveis.has(l.id) ? [{ ...l, taxa }] : []));
  if (ligadas.length === 0) return null;
  return (
    <ul aria-label="Taxas usadas na comparação" className="flex flex-col gap-1 text-xs text-fg-muted">
      {ligadas.map(({ id, ...linha }) => (
        <Linha key={id} {...linha} />
      ))}
      <li>Projeção com a taxa de hoje repetida em todo o período — não é previsão.</li>
    </ul>
  );
}
