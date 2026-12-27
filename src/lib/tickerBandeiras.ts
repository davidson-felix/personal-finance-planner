/**
 * tickerBandeiras.ts — resolve o marcador visual (bandeira de país ou
 * emblema próprio) de um item do ticker pelo rótulo exibido.
 *
 * Porte da lógica de `marcadorDoItem()` em `cotacoes-ui.js` do app legado
 * (Electron). Lá o resultado era HTML de `bandeiras.js`/`marcadores.js`
 * (arquivos vendorizados em `public/bandeiras/*.svg` e `public/marcadores/
 * *.svg` — mesmos arquivos, caminho público em vez de módulo JS que
 * devolve `<img>`); aqui devolve só o caminho do arquivo, o componente
 * decide como renderizar.
 *
 * Ordem de resolução: moeda de câmbio de fato -> bandeira do país de
 * referência de um índice de bolsa -> emblema próprio (sem país) -> nada.
 * Item sem nenhum marcador mapeado não quebra o layout — mesma disciplina
 * de "campo ausente é —, nunca erro" do resto do app.
 */

/** Rótulo do ticker -> código ISO 4217, só pras 6 moedas de câmbio do
 * ticker (mesmo catálogo de `ticker::MOEDAS_TICKER` no Rust). */
const ROTULO_PARA_CODIGO_MOEDA: Record<string, string> = {
  Dólar: "USD",
  Euro: "EUR",
  Libra: "GBP",
  "Peso Chileno": "CLP",
  "Peso Argentino": "ARS",
  "Lira Turca": "TRY",
};

/** Índice de bolsa não é moeda, mas tem país de referência — reaproveita a
 * bandeira já vendorizada em vez de criar arte nova. */
const ROTULO_PARA_BANDEIRA_INDICE: Record<string, string> = {
  Ibovespa: "BRL",
  SELIC: "BRL",
  CDI: "BRL",
  "Dow Jones": "USD",
  "S&P 500": "USD",
  Nasdaq: "USD",
};

/** Ativo sem país (cripto, commodity) ganha emblema próprio —
 * `public/marcadores/`, nunca `public/bandeiras/` (que é estritamente 1:1
 * com o catálogo de moedas). */
const ROTULO_PARA_MARCADOR: Record<string, string> = {
  Bitcoin: "BTC",
  Ouro: "XAU",
};

/** Emblemas próprios (sem país); o resto dos códigos é bandeira. */
const MARCADORES_PROPRIOS = new Set(["BTC", "XAU", "CRIPTO"]);
/** Formato de código de bandeira ou emblema (`USD`, `CRIPTO`). */
const CODIGO_MARCADOR = /^[A-Z]{3,6}$/;

export interface MarcadorResolvido {
  codigo: string;
  tipo: "bandeira" | "marcador";
}

/** Resolve o código e o tipo ("bandeira" retangular ou "marcador" redondo)
 * de um item do ticker. O `marcador` vem do Rust; a tabela por rótulo é reserva. */
export function resolucaoMarcadorTicker({
  rotulo,
  marcador,
}: {
  rotulo: string;
  marcador?: string | null;
}): MarcadorResolvido | null {
  // Só código em maiúsculas vira caminho: o campo vem do IPC, e nada fora disso pode sair da pasta.
  if (marcador && CODIGO_MARCADOR.test(marcador)) {
    return {
      codigo: marcador,
      tipo: MARCADORES_PROPRIOS.has(marcador) ? "marcador" : "bandeira",
    };
  }

  const codigoMoeda = ROTULO_PARA_CODIGO_MOEDA[rotulo];
  if (codigoMoeda) return { codigo: codigoMoeda, tipo: "bandeira" };

  const codigoIndice = ROTULO_PARA_BANDEIRA_INDICE[rotulo];
  if (codigoIndice) return { codigo: codigoIndice, tipo: "bandeira" };

  const codigoMarcador = ROTULO_PARA_MARCADOR[rotulo];
  if (codigoMarcador) return { codigo: codigoMarcador, tipo: "marcador" };

  return null;
}

/** Caminho do SVG do marcador visual de um item do ticker, ou `null` se não
 * houver nenhum. O `marcador` vem do Rust, decidido na origem (moeda, índice
 * ou `tipo` do ativo da carteira); a tabela por rótulo é só a reserva. */
export function caminhoMarcadorTicker(item: { rotulo: string; marcador?: string | null }): string | null {
  const resolvido = resolucaoMarcadorTicker(item);
  if (!resolvido) return null;
  return resolvido.tipo === "marcador" ? `/marcadores/${resolvido.codigo}.svg` : `/bandeiras/${resolvido.codigo}.svg`;
}
