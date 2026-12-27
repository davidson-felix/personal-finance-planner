/**
 * Base da frase do dia, parte 3: grandes investidores selecionados para o app
 * (Graham, Templeton, T. Rowe Price, Neff, Livermore,
 * Lynch, Soros, Buffett, Bogle, Icahn, Bill Gross, Dalio, Simons, Tepper,
 * Griffin, Luiz Barsi Filho, Steve Jobs e Bill Gates). Cada `original` foi achado palavra por palavra
 * no documento do `url`, baixado na conferência; `texto` é tradução livre dele.
 * Hoje: Buffett, Templeton, Lynch, Simons, Icahn, Soros, Griffin, Gross, Dalio
 * e Luiz Barsi Filho. Cada entrada aponta para sua fonte original.
 */
import type { FraseInvestidor } from "./frasesInvestidor";

const CARTAS_BERKSHIRE = "https://www.berkshirehathaway.com/letters";
const CARTA_BERKSHIRE = "Carta anual aos acionistas da Berkshire Hathaway";
const TEMPLETON_16_REGRAS_URL = "https://www.franklintempleton.com/forms-literature/download/TL-R16";
const TEMPLETON_16_REGRAS_FONTE = "Artigo “16 Rules for Investment Success”, revista World Monitor";
const SIMONS_TED_URL = "https://www.ted.com/talks/jim_simons_a_rare_interview_with_the_mathematician_who_cracked_wall_street/transcript";
const SIMONS_TED_FONTE = "Entrevista a Chris Anderson, TED2015, “The mathematician who cracked Wall Street”";
const BOGLE_CLASH_URL = "https://johncbogle.com/wordpress/wp-content/uploads/2013/05/c09.pdf";
const BOGLE_CLASH_FONTE = "The Clash of the Cultures: Investment vs. Speculation, capítulo 9 (Dez Regras Simples)";
const FRONTLINE_BETTING_URL = "https://www.pbs.org/wgbh/pages/frontline/shows/betting/pros";
const FRONTLINE_BETTING_FONTE = "Entrevista ao programa Frontline (PBS), “Betting on the Market”";
const GOVINFO_HEARING_HHRG110 =
  "https://www.govinfo.gov/content/pkg/CHRG-110hhrg56582/html/CHRG-110hhrg56582.htm";
const GOVINFO_HEARING_HHRG110_FONTE =
  "Depoimento ao Comitê de Supervisão da Câmara dos EUA, “Hedge Funds and the Financial Market”, 13/11/2008";
const GOVINFO_HEARING_HHRG117 =
  "https://www.govinfo.gov/content/pkg/CHRG-117hhrg43966/html/CHRG-117hhrg43966.htm";
const GOVINFO_HEARING_HHRG117_FONTE =
  "Depoimento ao Comitê de Serviços Financeiros da Câmara dos EUA, “Game Stopped?”, 18/02/2021";
const GROSS_LESSONS_URL = "https://williamhgross.com/lessons-from-my-investing-career/";
const GROSS_LESSONS_FONTE =
  "Artigo “Lessons From My Investing Career”, site oficial de William H. Gross";
const BARSI_INFOMONEY_2013_URL =
  "https://www.infomoney.com.br/onde-investir/para-investidor-luiz-barsi-qualquer-um-pode-ficar-rico-com-acoes/";
const BARSI_INFOMONEY_2013_FONTE =
  "Entrevista ao InfoMoney, “Para investidor Luiz Barsi, qualquer um pode ficar rico com ações”, 27/05/2013";

const GOVINFO_SOROS_2008_URL =
  "https://www.govinfo.gov/content/pkg/CHRG-110shrg80428/html/CHRG-110shrg80428.htm";
const GOVINFO_SOROS_2008_FONTE =
  "Depoimento ao Comitê de Comércio do Senado dos EUA, “Energy Market Manipulation and Federal Enforcement Regimes”, 03/06/2008";
const GOVINFO_GRIFFIN_2008_URL =
  "https://www.govinfo.gov/content/pkg/CHRG-110hhrg56582/html/CHRG-110hhrg56582.htm";
const GOVINFO_GRIFFIN_2008_FONTE =
  "Depoimento ao Comitê de Supervisão da Câmara dos EUA, “Hedge Funds and the Financial Market”, 13/11/2008";
const SUPERINVESTORS_URL =
  "https://www.lapasserelle.com/courses/advanced_finance/documents/TheSuperinvestorsofGraham-and-Doddsville-WarrenE.Buffett.pdf";
const SUPERINVESTORS_FONTE =
  "Palestra “The Superinvestors of Graham-and-Doddsville”, revista Hermes (Columbia Business School), outono de 1984";
const DALIO_TED_URL =
  "https://www.ted.com/talks/ray_dalio_how_to_build_a_company_where_the_best_ideas_win/transcript";
const DALIO_TED_FONTE =
  "Entrevista a Chris Anderson, TED2017, “How to build a company where the best ideas win”";
const BARSI_EXAME_2020_URL =
  "https://exame.com/invest/mercados/luiz-barsi-sobre-a-crise-da-bolsa-estou-comprando-tudo-que-e-possivel/";
const BARSI_EXAME_2020_FONTE =
  "Entrevista à revista Exame, “Luiz Barsi sobre a crise da bolsa: estou comprando tudo que é possível”, 10/03/2020";
const GROSS_TIME_TRAVELER_URL = "https://williamhgross.com/time-traveler/";
const GROSS_TIME_TRAVELER_FONTE =
  "Investment Outlook, “Time Traveler”, site oficial de William H. Gross, 22/03/2024";
const GOVINFO_HEARING_HHRG110_URL =
  "https://www.govinfo.gov/content/pkg/CHRG-110hhrg56582/html/CHRG-110hhrg56582.htm";
const CARTAS_BERKSHIRE_1987_URL = "https://www.berkshirehathaway.com/letters/1987.html";
const ICAHN_XEROX_2018_URL =
  "https://www.sec.gov/Archives/edgar/data/921669/000081376218000004/0000813762-18-000004.txt";
const ICAHN_XEROX_2018_FONTE =
  "Carta aberta aos acionistas da Xerox, 18/01/2018 (anexo ao Schedule 13D na SEC)";
const NEFF_MORNINGSTAR_URL = "https://www.morningstar.com.au/personal-finance/john-neff-buying-stocks-on-sale";
const NEFF_MORNINGSTAR_FONTE = "Artigo “John Neff: Buying stocks on sale”, Morningstar Austrália (cita o livro John Neff on Investing)";
const GATES_HARVARD_URL = "https://news.harvard.edu/gazette/story/2007/06/remarks-of-bill-gates-harvard-commencement-2007/";
const GATES_HARVARD_FONTE = "Discurso de formatura em Harvard, 07/06/2007 (Harvard Gazette)";
const JOBS_STANFORD_URL = "https://www.npr.org/2011/10/06/141122856/steve-jobs-speech-at-stanford-university";
const JOBS_STANFORD_FONTE = "Discurso de formatura em Stanford, 12/06/2005 (transcrição da NPR)";
const TEPPER_SALT_2014_URL =
  "https://www.businessinsider.com/david-tepper-at-salt-conference-2014-5";
const TEPPER_SALT_2014_FONTE =
  "Entrevista na SALT Conference, Business Insider, 14/05/2014";
const BARSI_EXAME_2013_URL =
  "https://exame.com/invest/mercados/estou-torcendo-para-a-proxima-crise-chegar-diz-bilionario/";
const BARSI_EXAME_2013_FONTE =
  "Entrevista à revista Exame, “Estou torcendo para a próxima crise chegar, diz bilionário”, 20/11/2013";
const BARSI_ESTADAO_2022_URL =
  "https://einvestidor.estadao.com.br/educacao-financeira/luiz-barsi-renda-fixa-perda-fixa/";
const BARSI_ESTADAO_2022_FONTE =
  "Entrevista ao E-Investidor (Estadão), “Por que Barsi acredita que renda fixa não é o melhor investimento”, 2022";
const GRAHAM_1963_ZWEIG_URL =
  "https://jasonzweig.com/a-rediscovered-masterpiece-by-benjamin-graham/";
const GRAHAM_1963_ZWEIG_FONTE =
  "Palestra “Securities In An Insecure World”, Town Hall San Francisco, 15/11/1963 (transcrição por Jason Zweig)";
const JOBS_STANFORD_2005_URL =
  "https://www.npr.org/2011/10/06/141122856/steve-jobs-speech-at-stanford-university";
const JOBS_STANFORD_2005_FONTE =
  "Discurso de formatura na Universidade Stanford, 12/06/2005 (transcrição NPR)";
const TEMPLETON_ZWEIG_2009_URL =
  "https://jasonzweig.com/using-the-lottery-effect-to-make-people-save/";
const TEMPLETON_ZWEIG_2009_FONTE =
  "Artigo “Using the Lottery Effect to Make People Save”, site oficial de Jason Zweig (citação de John Templeton)";

export const FRASES_CONFERIDAS: FraseInvestidor[] = [
  // ------------------------------------------------------ Warren Buffett
  {
    id: "buffett-1982-preco-aquisicao",
    texto:
      "Para o investidor, pagar caro demais pelas ações de uma empresa excelente pode anular os efeitos de uma década de bons resultados.",
    autor: "Warren Buffett",
    fonte: CARTA_BERKSHIRE,
    ano: 1982,
    original:
      "For the investor, a too-high purchase price for the stock of an excellent company can undo the effects of a subsequent decade of favorable business developments.",
    url: `${CARTAS_BERKSHIRE}/1982.html`,
  },
  {
    id: "buffett-1982-contabilidade",
    texto:
      "Gestores e investidores precisam entender que os números contábeis são o começo, e não o fim, da avaliação de um negócio.",
    autor: "Warren Buffett",
    fonte: CARTA_BERKSHIRE,
    ano: 1982,
    original:
      "Managers and investors alike must understand that accounting numbers are the beginning, not the end, of business valuation.",
    url: `${CARTAS_BERKSHIRE}/1982.html`,
  },
  {
    id: "buffett-1987-emocoes",
    texto:
      "O investidor terá sucesso ao combinar bom senso para negócios com a capacidade de isolar seus pensamentos e atitudes das emoções contagiosas do mercado.",
    autor: "Warren Buffett",
    fonte: CARTA_BERKSHIRE,
    ano: 1987,
    original:
      "Rather an investor will succeed by coupling good business judgment with an ability to insulate his thoughts and behavior from the super-contagious emotions that swirl about the marketplace.",
    url: `${CARTAS_BERKSHIRE}/1987.html`,
  },
  {
    id: "buffett-1987-mudanca",
    texto: "Mudanças bruscas e retornos excepcionais geralmente não se misturam.",
    autor: "Warren Buffett",
    fonte: CARTA_BERKSHIRE,
    ano: 1987,
    original: "Severe change and exceptional returns usually don't mix.",
    url: `${CARTAS_BERKSHIRE}/1987.html`,
  },
  {
    id: "buffett-1991-franquia",
    texto:
      "Bons negócios toleram má gestão: administradores incompetentes podem diminuir o lucro, mas não chegam a causar dano mortal.",
    autor: "Warren Buffett",
    fonte: CARTA_BERKSHIRE,
    ano: 1991,
    original:
      "Moreover, franchises can tolerate mis-management. Inept managers may diminish a franchise's profitability, but they cannot inflict mortal damage.",
    url: `${CARTAS_BERKSHIRE}/1991.html`,
  },
  {
    id: "buffett-1993-fechamento",
    texto:
      "Depois de comprar uma ação, não nos importaríamos se os mercados ficassem fechados por um ou dois anos.",
    autor: "Warren Buffett",
    fonte: CARTA_BERKSHIRE,
    ano: 1993,
    original:
      "After we buy a stock, consequently, we would not be disturbed if markets closed for a year or two.",
    url: `${CARTAS_BERKSHIRE}/1993.html`,
  },
  {
    id: "buffett-1994-carteira-gorda",
    texto: "Uma carteira gorda demais, no entanto, é inimiga de retornos superiores.",
    autor: "Warren Buffett",
    fonte: CARTA_BERKSHIRE,
    ano: 1994,
    original: "A fat wallet, however, is the enemy of superior investment results.",
    url: `${CARTAS_BERKSHIRE}/1994.html`,
  },
  {
    id: "buffett-1996-circulo-competencia",
    texto:
      "Você só precisa saber avaliar as empresas dentro do seu círculo de competência. O tamanho do círculo pouco importa; conhecer seus limites, porém, é vital.",
    autor: "Warren Buffett",
    fonte: CARTA_BERKSHIRE,
    ano: 1996,
    original:
      "You only have to be able to evaluate companies within your circle of competence. The size of that circle is not very important; knowing its boundaries, however, is vital.",
    url: `${CARTAS_BERKSHIRE}/1996.html`,
  },
  {
    id: "buffett-2000-dinheiro-facil",
    texto: "Nada anestesia tanto a racionalidade quanto grandes doses de dinheiro fácil.",
    autor: "Warren Buffett",
    fonte: CARTA_BERKSHIRE,
    ano: 2000,
    original: "Nothing sedates rationality like large doses of effortless money.",
    url: `${CARTAS_BERKSHIRE}/2000pdf.pdf`,
  },
  {
    id: "buffett-2000-especulacao-facil",
    texto: "A especulação é mais perigosa justamente quando parece mais fácil.",
    autor: "Warren Buffett",
    fonte: CARTA_BERKSHIRE,
    ano: 2000,
    original: "Speculation is most dangerous when it looks easiest.",
    url: `${CARTAS_BERKSHIRE}/2000pdf.pdf`,
  },
  {
    id: "buffett-2005-alargar-fosso",
    texto:
      "Quando o curto prazo e o longo prazo entram em conflito, alargar o fosso competitivo deve ter prioridade.",
    autor: "Warren Buffett",
    fonte: CARTA_BERKSHIRE,
    ano: 2005,
    original: "When short-term and long-term conflict, widening the moat must take precedence.",
    url: `${CARTAS_BERKSHIRE}/2005ltr.pdf`,
  },
  {
    id: "buffett-2008-caixa-rei",
    texto:
      "Apegar-se a equivalentes de caixa ou a títulos públicos de longo prazo, com os rendimentos atuais, é quase certamente uma péssima política se mantida por muito tempo.",
    autor: "Warren Buffett",
    fonte: CARTA_BERKSHIRE,
    ano: 2008,
    original:
      "Clinging to cash equivalents or long-term government bonds at present yields is almost certainly a terrible policy if continued for long.",
    url: `${CARTAS_BERKSHIRE}/2008ltr.pdf`,
  },
  {
    id: "buffett-2013-clima-medo",
    texto: "Um clima de medo é seu amigo na hora de investir; um mundo eufórico é seu inimigo.",
    autor: "Warren Buffett",
    fonte: CARTA_BERKSHIRE,
    ano: 2013,
    original: "A climate of fear is your friend when investing; a euphoric world is your enemy.",
    url: `${CARTAS_BERKSHIRE}/2013ltr.pdf`,
  },
  {
    id: "buffett-2014-intermediarios",
    texto: "Quem vive de passar o dinheiro de um lado para o outro não sai barato.",
    autor: "Warren Buffett",
    fonte: CARTA_BERKSHIRE,
    ano: 2014,
    original: "Money-shufflers don't come cheap.",
    url: `${CARTAS_BERKSHIRE}/2014ltr.pdf`,
  },
  {
    id: "buffett-2016-taxas-wallstreet",
    texto:
      "Quando trilhões de dólares são administrados por quem cobra taxas altas, os lucros extraordinários costumam ficar com os gestores, e não com os clientes. Todo investidor deveria preferir fundos de índice de baixo custo.",
    autor: "Warren Buffett",
    fonte: CARTA_BERKSHIRE,
    ano: 2016,
    original:
      "When trillions of dollars are managed by Wall Streeters charging high fees, it will usually be the managers who reap outsized profits, not the clients. Both large and small investors should stick with low-cost index funds.",
    url: `${CARTAS_BERKSHIRE}/2016ltr.pdf`,
  },
  {
    id: "buffett-2020-grau-dificuldade",
    texto:
      "Ao contrário das competições de saltos ornamentais, nos negócios e nos investimentos você não ganha nenhum ponto por 'grau de dificuldade'.",
    autor: "Warren Buffett",
    fonte: CARTA_BERKSHIRE,
    ano: 2020,
    original:
      "In contrast to the scoring system utilized in diving competitions, you are awarded no points in business endeavors for 'degree of difficulty.'",
    url: `${CARTAS_BERKSHIRE}/2020ltr.pdf`,
  },
  // ------------------------------------------------------ Peter Lynch
  {
    id: "lynch-1997-seis-em-dez",
    texto:
      "Nesse negócio, se você for bom, acertará seis vezes em dez. Você nunca vai acertar nove vezes em dez.",
    autor: "Peter Lynch",
    fonte: "Entrevista ao programa Frontline (PBS), “Betting on the Market”",
    ano: 1997,
    original:
      "In this business if you're good, you're right six times out of ten. You're never going to be right nine times out of ten.",
    url: "https://www.pbs.org/wgbh/pages/frontline/shows/betting/pros/lynch.html",
  },
  {
    id: "lynch-1997-comprar-na-queda",
    texto:
      "O investidor deve comprar, segurar e, quando o mercado cair, aportar mais — desde que confie no negócio e seja dinheiro do qual não vai precisar.",
    autor: "Peter Lynch",
    fonte: "Entrevista ao programa Frontline (PBS), “Betting on the Market”",
    ano: 1997,
    original:
      "They should buy, hold, and when the market goes down, add to it... if you believe in it, if it's money you're not worried about.",
    url: "https://www.pbs.org/wgbh/pages/frontline/shows/betting/pros/lynch.html",
  },
  // ------------------------------------------------------ John Templeton
  {
    id: "templeton-1993-retorno-real",
    texto:
      "Isso significa o retorno do dinheiro investido depois de impostos e da inflação. Esse é o único objetivo racional para a maioria dos investidores de longo prazo.",
    autor: "John Templeton",
    fonte: TEMPLETON_16_REGRAS_FONTE,
    ano: 1993,
    original:
      "This means the return on invested dollars after taxes and after inflation. This is the only rational objective for most long-term investors.",
    url: TEMPLETON_16_REGRAS_URL,
  },
  {
    id: "templeton-1993-nao-especular",
    texto:
      "Invista — não negocie nem especule.",
    autor: "John Templeton",
    fonte: TEMPLETON_16_REGRAS_FONTE,
    ano: 1993,
    original:
      "Invest—don't trade or speculate.",
    url: TEMPLETON_16_REGRAS_URL,
  },
  {
    id: "templeton-1993-valor-nao-tendencias",
    texto:
      "Compre valor, não tendências de mercado nem perspectivas econômicas.",
    autor: "John Templeton",
    fonte: TEMPLETON_16_REGRAS_FONTE,
    ano: 1993,
    original:
      "Buy value, not market trends or the economic outlook.",
    url: TEMPLETON_16_REGRAS_URL,
  },
  {
    id: "templeton-1993-nao-entrar-em-panico",
    texto:
      "A hora certa de vender é antes da queda, não depois.",
    autor: "John Templeton",
    fonte: TEMPLETON_16_REGRAS_FONTE,
    ano: 1993,
    original:
      "The time to sell is before the crash, not after.",
    url: TEMPLETON_16_REGRAS_URL,
  },
  // ------------------------------------------------------ John Templeton (continuação)
  {
    id: "templeton-1993-humildade",
    texto:
      "O investidor que acha que tem todas as respostas nem sequer compreende as perguntas.",
    autor: "John Templeton",
    fonte: TEMPLETON_16_REGRAS_FONTE,
    ano: 1993,
    original:
      "An investor who has all the answers doesn't even understand all the questions.",
    url: TEMPLETON_16_REGRAS_URL,
  },
  {
    id: "templeton-1993-diversificar",
    texto:
      "Diversifique. Em ações e títulos, como em quase tudo, há segurança nos números.",
    autor: "John Templeton",
    fonte: TEMPLETON_16_REGRAS_FONTE,
    ano: 1993,
    original:
      "Diversify. In stocks and bonds, as in much else, there is safety in numbers.",
    url: TEMPLETON_16_REGRAS_URL,
  },
  {
    id: "templeton-1993-erros",
    texto:
      "A única maneira de evitar erros é não investir — o que é o maior erro de todos. Portanto, perdoe-se por seus deslizes.",
    autor: "John Templeton",
    fonte: TEMPLETON_16_REGRAS_FONTE,
    ano: 1993,
    original:
      "The only way to avoid mistakes is not to invest—which is the biggest mistake of all. So forgive yourself for your errors.",
    url: TEMPLETON_16_REGRAS_URL,
  },
  {
    id: "templeton-1993-pechinchas",
    texto:
      "Ao comprar ações, procure pechinchas entre empresas de alta qualidade.",
    autor: "John Templeton",
    fonte: TEMPLETON_16_REGRAS_FONTE,
    ano: 1993,
    original:
      "When buying stocks, search for bargains among quality stocks.",
    url: TEMPLETON_16_REGRAS_URL,
  },
  // ------------------------------------------------------ Warren Buffett (continuação)
  {
    id: "buffett-1989-ponta-charuto",
    texto:
      "Uma ponta de charuto achada na rua com apenas uma tragada restante pode não oferecer muita fumaça, mas a compra a preço de pechincha torna essa tragada puro lucro.",
    autor: "Warren Buffett",
    fonte: CARTA_BERKSHIRE,
    ano: 1989,
    original:
      "A cigar butt found on the street that has only one puff left in it may not offer much of a smoke, but the 'bargain purchase' will make that puff all profit.",
    url: `${CARTAS_BERKSHIRE}/1989.html`,
  },
  {
    id: "buffett-1993-tenacidade",
    texto:
      "A nosso ver, o que faz sentido nos negócios também faz sentido nas ações: o investidor deve manter uma pequena fatia de um negócio excepcional com a mesma tenacidade que teria se fosse dono do negócio inteiro.",
    autor: "Warren Buffett",
    fonte: CARTA_BERKSHIRE,
    ano: 1993,
    original:
      "In our view, what makes sense in business also makes sense in stocks: An investor should ordinarily hold a small piece of an outstanding business with the same tenacity that an owner would exhibit if he owned all of that business.",
    url: `${CARTAS_BERKSHIRE}/1993.html`,
  },
  {
    id: "buffett-1995-castelos-fossos",
    texto:
      "Nos negócios, procuro castelos econômicos protegidos por fossos intransponíveis.",
    autor: "Warren Buffett",
    fonte: CARTA_BERKSHIRE,
    ano: 1995,
    original:
      "In business, I look for economic castles protected by unbreachable 'moats.'",
    url: `${CARTAS_BERKSHIRE}/1995.html`,
  },
  {
    id: "buffett-1999-tolos-sabios",
    texto:
      "Se alguém tentar lhe explicar o que acontece nas partes verdadeiramente maníacas deste mercado encantado, lembre-se do verso: tolos dão explicações, sábios nunca tentam.",
    autor: "Warren Buffett",
    fonte: CARTA_BERKSHIRE,
    ano: 1999,
    original:
      "Meanwhile, if anyone starts explaining to you what is going on in the truly-manic portions of this 'enchanted' market, you might remember still another line of song: 'Fools give you reasons, wise men never try.'",
    url: "https://www.berkshirehathaway.com/letters/1999htm.html",
  },
  {
    id: "buffett-2000-metricas-fluxo",
    texto:
      "Medidas comuns, como o rendimento de dividendos, a relação entre preço e lucro ou valor contábil e até as taxas de crescimento, nada têm a ver com avaliação, exceto na medida em que dão pistas sobre o valor e o momento dos fluxos de caixa...",
    autor: "Warren Buffett",
    fonte: CARTA_BERKSHIRE,
    ano: 2000,
    original:
      "Common yardsticks such as dividend yield, the ratio of price to earnings or to book value, and even growth rates have nothing to do with valuation except to the extent they provide clues to the amount and timing of cash flows...",
    url: `${CARTAS_BERKSHIRE}/2000pdf.pdf`,
  },
  // ------------------------------------------------------ John Templeton (continuação 2)
  {
    id: "templeton-1993-flexibilidade",
    texto:
      "Mantenha-se flexível e de mente aberta quanto aos tipos de investimento. Há momentos para comprar ações de primeira linha, ações cíclicas, títulos de empresas, títulos do Tesouro americano e assim por diante. E há momentos para ficar em caixa...",
    autor: "John Templeton",
    fonte: TEMPLETON_16_REGRAS_FONTE,
    ano: 1993,
    original:
      "Remain flexible and open-minded about types of investment. There are times to buy blue chip stocks, cyclical stocks, corporate bonds, US Treasury instruments, and so on. And there are times to sit on cash...",
    url: TEMPLETON_16_REGRAS_URL,
  },
  {
    id: "templeton-1993-nao-ha-melhor",
    texto:
      "O fato é que não existe um único tipo de investimento que seja sempre o melhor.",
    autor: "John Templeton",
    fonte: TEMPLETON_16_REGRAS_FONTE,
    ano: 1993,
    original:
      "The fact is there is no one kind of investment that is always best.",
    url: TEMPLETON_16_REGRAS_URL,
  },
  // ------------------------------------------------------ Warren Buffett (continuação 2)
  {
    id: "buffett-1990-adaga-volante",
    texto:
      "Dívida pesada, diziam-nos, faria os gestores se concentrarem como nunca antes — quase como esperar que uma adaga apontada para o peito a partir do volante faça o motorista dirigir com atenção redobrada.",
    autor: "Warren Buffett",
    fonte: CARTA_BERKSHIRE,
    ano: 1990,
    original:
      "Huge debt, we were told, would cause operating managers to focus their efforts as never before, much as a dagger mounted on the steering wheel of a car could be expected to make its driver proceed with intensified care.",
    url: `${CARTAS_BERKSHIRE}/1990.html`,
  },
  {
    id: "buffett-2021-escolher-negocios",
    texto:
      "Possuímos ações com base em nossas expectativas sobre o desempenho do negócio no longo prazo, e não porque as vemos como veículos para especulação rápida no mercado. Esse ponto é crucial: não escolhemos ações; escolhemos negócios.",
    autor: "Warren Buffett",
    fonte: CARTA_BERKSHIRE,
    ano: 2021,
    original:
      "Please note particularly that we own stocks based upon our expectations about their long-term business performance and not because we view them as vehicles for timely market moves. That point is crucial: Charlie and I are not stock-pickers; we are business-pickers.",
    url: `${CARTAS_BERKSHIRE}/2021ltr.pdf`,
  },
  // ------------------------------------------------------ Warren Buffett (lote 5)
  {
    id: "buffett-1984-teste-dolar",
    texto:
      "Lucros só devem ser retidos quando houver perspectiva razoável de que, para cada dólar retido pela empresa, seja criado pelo menos um dólar de valor de mercado para os proprietários.",
    autor: "Warren Buffett",
    fonte: CARTA_BERKSHIRE,
    ano: 1984,
    original:
      "Unrestricted earnings should be retained only when there is a reasonable prospect... that for every dollar retained by the corporation, at least one dollar of market value will be created for owners.",
    url: `${CARTAS_BERKSHIRE}/1984.html`,
  },
  {
    id: "buffett-1991-franquia-definicao",
    texto:
      "Uma franquia econômica nasce de um produto ou serviço que: (1) é necessário ou desejado; (2) é visto pelos clientes como sem substituto próximo; e (3) não está sujeito a controle de preços.",
    autor: "Warren Buffett",
    fonte: CARTA_BERKSHIRE,
    ano: 1991,
    original:
      "An economic franchise arises from a product or service that: (1) is needed or desired; (2) is thought by its customers to have no close substitute and; (3) is not subject to price regulation.",
    url: `${CARTAS_BERKSHIRE}/1991.html`,
  },
  // ------------------------------------------------------ Peter Lynch (lote 5)
  {
    id: "lynch-1997-treze-minutos",
    texto:
      "Sempre disse que, se você passa 13 minutos por ano pensando em economia, desperdiçou 10 minutos.",
    autor: "Peter Lynch",
    fonte: FRONTLINE_BETTING_FONTE,
    ano: 1997,
    original:
      "I've always said if you spend 13 minutes a year on economics, you've wasted 10 minutes.",
    url: `${FRONTLINE_BETTING_URL}/lynch.html`,
  },
  // ------------------------------------------------------ John Templeton (lote 5)
  {
    id: "templeton-1993-investigar-antes",
    texto:
      "Faça sua lição de casa ou contrate especialistas sensatos para ajudá-lo. Dizem que é preciso investigar antes de investir. Ouça esse conselho. Estude as empresas para aprender o que as torna bem-sucedidas.",
    autor: "John Templeton",
    fonte: TEMPLETON_16_REGRAS_FONTE,
    ano: 1993,
    original:
      "Do your homework or hire wise experts to help you. People will tell you: Investigate before you invest. Listen to them. Study companies to learn what makes them successful.",
    url: TEMPLETON_16_REGRAS_URL,
  },
  {
    id: "templeton-1993-monitorar",
    texto:
      "Acompanhe seus investimentos de perto. Espere mudanças e reaja a elas. Nenhum mercado de alta é permanente. Nenhum mercado de baixa é permanente. E não existem ações que você possa comprar e esquecer.",
    autor: "John Templeton",
    fonte: TEMPLETON_16_REGRAS_FONTE,
    ano: 1993,
    original:
      "Aggressively monitor your investments. Expect and react to change. No bull market is permanent. No bear market is permanent. And there are no stocks that you can buy and forget.",
    url: TEMPLETON_16_REGRAS_URL,
  },
  {
    id: "templeton-1993-nao-perseguir-perdas",
    texto:
      "Não desanime e certamente não tente recuperar perdas assumindo riscos maiores. Em vez disso, transforme cada erro em uma oportunidade de aprendizado.",
    autor: "John Templeton",
    fonte: TEMPLETON_16_REGRAS_FONTE,
    ano: 1993,
    original:
      "Don't become discouraged, and certainly don't try to recoup your losses by taking bigger risks. Instead, turn each mistake into a learning experience.",
    url: TEMPLETON_16_REGRAS_URL,
  },
  {
    id: "templeton-1993-superar-mercado",
    texto:
      "Superar o mercado é uma tarefa difícil. O desafio não é apenas tomar decisões melhores do que as do investidor médio. O verdadeiro desafio é tomar decisões melhores do que as dos profissionais...",
    autor: "John Templeton",
    fonte: TEMPLETON_16_REGRAS_FONTE,
    ano: 1993,
    original:
      "Outperforming the market is a difficult task. The challenge is not simply making better investment decisions than the average investor. The real challenge is making investment decisions that are better than those of the professionals...",
    url: TEMPLETON_16_REGRAS_URL,
  },
  {
    id: "templeton-1993-otimistas",
    texto:
      "Não seja medroso nem negativo com tanta frequência... Há 100 anos os otimistas levam a melhor nas ações americanas.",
    autor: "John Templeton",
    fonte: TEMPLETON_16_REGRAS_FONTE,
    ano: 1993,
    original:
      "Do not be fearful or negative too often... For 100 years optimists have carried the day in US stocks.",
    url: TEMPLETON_16_REGRAS_URL,
  },
  // ------------------------------------------------------ John Templeton (lote 6)
  // ------------------------------------------------------ Jim Simons (TED2015)
  {
    id: "simons-2015-sorte",
    texto:
      "Ganhei bastante dinheiro por pura sorte. Quer dizer, acho que foi pura sorte. Com certeza não foi modelagem matemática.",
    autor: "Jim Simons",
    fonte: SIMONS_TED_FONTE,
    ano: 2015,
    original:
      "I made quite a lot of money with pure luck. I mean, I think it was pure luck. It certainly wasn't mathematical modeling.",
    url: SIMONS_TED_URL,
  },
  {
    id: "simons-2015-estrutura",
    texto:
      "Olhando os dados, depois de um tempo percebi: parece haver alguma estrutura aqui.",
    autor: "Jim Simons",
    fonte: SIMONS_TED_FONTE,
    ano: 2015,
    original:
      "in looking at the data, after a while I realized: it looks like there's some structure here.",
    url: SIMONS_TED_URL,
  },
  {
    id: "simons-2015-anomalia",
    texto:
      "Uma anomalia isolada pode ser acaso; mas, com dados suficientes, dá para saber que não é.",
    autor: "Jim Simons",
    fonte: SIMONS_TED_FONTE,
    ano: 2015,
    original:
      "Any one anomaly might be a random thing; however, if you have enough data you can tell that it's not.",
    url: SIMONS_TED_URL,
  },
  {
    id: "simons-2015-somem",
    texto:
      "Essas coisas desaparecem depois de um tempo; as anomalias podem ser apagadas. Por isso é preciso acompanhar o negócio de perto.",
    autor: "Jim Simons",
    fonte: SIMONS_TED_FONTE,
    ano: 2015,
    original:
      "But these things fade after a while; anomalies can get washed out. So you have to keep on top of the business.",
    url: SIMONS_TED_URL,
  },
  // ------------------------------------------------------ Carl Icahn
  {
    id: "icahn-2018-troca-ceo",
    texto:
      "Já mostramos várias vezes que trocar um CEO ineficaz pode gerar bilhões e bilhões de dólares de valor para TODOS os acionistas.",
    autor: "Carl Icahn",
    fonte: "Carta aberta aos acionistas da Xerox, 18/01/2018 (anexo ao Schedule 13D na SEC)",
    ano: 2018,
    original:
      "We have shown time and time again that replacing an ineffective CEO can lead to billions and billions of dollars of value creation for ALL shareholders.",
    url: "https://www.sec.gov/Archives/edgar/data/921669/000081376218000004/0000813762-18-000004.txt",
  },
  // ------------------------------------------------------ Warren Buffett (adicionais)
  {
    id: "buffett-1979-retorno-patrimonio",
    texto:
      "O principal teste do desempenho econômico da gestão é alcançar uma alta taxa de lucro sobre o capital próprio empregado (sem alavancagem excessiva, artifícios contábeis etc.), e não ganhos consistentes no lucro por ação.",
    autor: "Warren Buffett",
    fonte: CARTA_BERKSHIRE,
    ano: 1979,
    original:
      "The primary test of managerial economic performance is the achievement of a high earnings rate on equity capital employed (without undue leverage, accounting gimmickry, etc.) and not the achievement of consistent gains in earnings per share.",
    url: `${CARTAS_BERKSHIRE}/1979.html`,
  },
  {
    id: "buffett-1983-socio-gerente",
    texto:
      "Embora nossa forma seja corporativa, nossa atitude é de sociedade. Pensamos em nossos acionistas como sócios-proprietários, e em nós mesmos como sócios-gerentes.",
    autor: "Warren Buffett",
    fonte: CARTA_BERKSHIRE,
    ano: 1983,
    original:
      "Although our form is corporate, our attitude is partnership. Charlie Munger and I think of our shareholders as owner-partners, and of ourselves as managing partners.",
    url: `${CARTAS_BERKSHIRE}/1983.html`,
  },
  {
    id: "buffett-2007-fosso-duradouro",
    texto:
      "Um negócio verdadeiramente extraordinário precisa ter uma vantagem competitiva duradoura, um fosso defensivo que proteja excelentes retornos sobre o capital investido.",
    autor: "Warren Buffett",
    fonte: CARTA_BERKSHIRE,
    ano: 2007,
    original:
      "A truly great business must have an enduring 'moat' that protects excellent returns on invested capital.",
    url: `${CARTAS_BERKSHIRE}/2007ltr.pdf`,
  },
  {
    id: "buffett-2011-ativos-moeda-perigo",
    texto:
      "A maioria desses investimentos atrelados a moedas é vista como “segura”. Na verdade, estão entre os ativos mais perigosos. O beta deles pode ser zero, mas o risco é enorme.",
    autor: "Warren Buffett",
    fonte: CARTA_BERKSHIRE,
    ano: 2011,
    original:
      "Most of these currency-based investments are thought of as 'safe.' In truth they are among the most dangerous of assets. Their beta may be zero, but their risk is huge.",
    url: `${CARTAS_BERKSHIRE}/2011ltr.pdf`,
  },
  // ------------------------------------------------------ George Soros
  {
    id: "soros-2008-origem-crise",
    texto:
      "O traço marcante da crise é que ela não foi causada por algum choque externo, como a Opep elevando o preço do petróleo. Foi gerada pelo próprio sistema financeiro.",
    autor: "George Soros",
    fonte: GOVINFO_HEARING_HHRG110_FONTE,
    ano: 2008,
    original:
      "The salient feature of the crisis is that it was not caused by some external shock, like OPEC raising the price of oil. It was generated by the financial system itself.",
    url: GOVINFO_HEARING_HHRG110,
  },
  {
    id: "soros-2008-mercados-propensos-bolhas",
    texto:
      "Sustento que os mercados financeiros são sempre reflexivos e, de vez em quando, podem ficar bem distantes do chamado equilíbrio. Em outras palavras, é uma característica inerente aos mercados financeiros serem propensos a produzir bolhas.",
    autor: "George Soros",
    fonte: GOVINFO_HEARING_HHRG110_FONTE,
    ano: 2008,
    original:
      "I contend that financial markets are always reflexive, and on occasion, they can be quite far away from the so-called equilibrium. In other words, it is an inherent characteristic of financial markets that they are prone to produce bubbles.",
    url: GOVINFO_HEARING_HHRG110,
  },
  {
    id: "soros-2008-dupla-conexao",
    texto:
      "As visões distorcidas dos participantes do mercado, expressas nos preços, podem, em certas circunstâncias, afetar os chamados fundamentos que os preços deveriam refletir. A esse círculo de mão dupla entre os preços de mercado e a realidade subjacente chamo de “reflexividade”.",
    autor: "George Soros",
    fonte: GOVINFO_HEARING_HHRG110_FONTE,
    ano: 2008,
    original:
      "distorted views held by market participants and expressed in market prices can under certain circumstances affect the so-called fundamentals that market prices are supposed to reflect. I call this two-way circle of connection between market prices and the underlying reality ''reflexivity.''",
    url: GOVINFO_HEARING_HHRG110,
  },
  // ------------------------------------------------------ Ken Griffin
  {
    id: "griffin-2008-natureza-risco",
    texto:
      "Todas as empresas correm riscos. Em alguns setores, chamamos o risco de pesquisa e desenvolvimento. Em instituições financeiras, muitas vezes assumimos riscos ao investir em títulos e valores mobiliários. Deixar de entender e administrar o risco pode ter consequências graves...",
    autor: "Ken Griffin",
    fonte: GOVINFO_HEARING_HHRG110_FONTE,
    ano: 2008,
    original:
      "All businesses take risks. In some industries we refer to risk-taking as research and development. At financial institutions, we often take risks by investing in securities. Failure to understand and manage risk can be severe...",
    url: GOVINFO_HEARING_HHRG110,
  },
  {
    id: "griffin-2008-interconectado",
    texto:
      "Nesta crise, o conceito de 'interconectado demais para quebrar' substituiu o conceito de 'grande demais para falir'.",
    autor: "Ken Griffin",
    fonte: GOVINFO_HEARING_HHRG110_FONTE,
    ano: 2008,
    original:
      "In this crisis, the concept of 'too interconnected to fail' has replaced the concept of 'too big to fail.'",
    url: GOVINFO_HEARING_HHRG110,
  },
  {
    id: "griffin-2021-alocacao-capital",
    texto:
      "A capacidade de alocar capital para seu uso mais produtivo gera empregos, impulsiona a inovação e alimenta a economia.",
    autor: "Ken Griffin",
    fonte: GOVINFO_HEARING_HHRG117_FONTE,
    ano: 2021,
    original:
      "Our nation's ability to allocate capital to its best and highest use creates jobs, drives innovation, and fuels our economy.",
    url: GOVINFO_HEARING_HHRG117,
  },
  // ------------------------------------------------------ William H. Gross
  {
    id: "gross-2025-alavancagem-tempo",
    texto:
      "A combinação de alavancagem e tempo é fundamental no desenho de qualquer carteira. A alavancagem pode ser perigosa, mas o risco diminui quando há tempo suficiente para teses sólidas se provarem.",
    autor: "William H. Gross",
    fonte: GROSS_LESSONS_FONTE,
    ano: 2025,
    original:
      "The combination of leverage and time is a critical one to recognise in any portfolio blueprint. Leverage can be dangerous, but is less so given enough time for fundamentally sound investment ideas to work out.",
    url: GROSS_LESSONS_URL,
  },
  {
    id: "gross-2025-fracasso-capitalismo",
    texto:
      "Esse incentivo estimula o risco e a inovação, permitindo na maioria dos casos não apenas o sucesso, mas também o fracasso e a falência declarada.",
    autor: "William H. Gross",
    fonte: GROSS_LESSONS_FONTE,
    ano: 2025,
    original:
      "That promotion provides for, even encourages, risk and innovation and in most cases allows for not just success, but outright failure and bankruptcy.",
    url: GROSS_LESSONS_URL,
  },
  // ------------------------------------------------------ Luiz Barsi Filho
  {
    id: "barsi-2013-oportunidade-crises",
    texto:
      "Os melhores momentos para comprar ações surgem em períodos de crise, quando bons ativos passam a ser negociados a preços bastante convidativos.",
    autor: "Luiz Barsi Filho",
    fonte: BARSI_INFOMONEY_2013_FONTE,
    ano: 2013,
    original:
      "O melhor momento para entrar na bolsa é quando acontece uma crise socioeconômica. ... Meus recursos vibraram porque eu pude comprar ações por um ótimo valor.",
    url: BARSI_INFOMONEY_2013_URL,
  },
  // ------------------------------------------------------ Peter Lynch (Frontline, lote 7)
  {
    id: "lynch-1997-estomago-orgao",
    texto:
      "Estômago é o órgão-chave aqui. Não é o cérebro.",
    autor: "Peter Lynch",
    fonte: FRONTLINE_BETTING_FONTE,
    ano: 1997,
    original:
      "I mean stomach is the key organ here. It's not the brain.",
    url: `${FRONTLINE_BETTING_URL}/lynch.html`,
  },
  {
    id: "lynch-1997-tempo",
    texto:
      "O tempo está do seu lado no mercado de ações.",
    autor: "Peter Lynch",
    fonte: FRONTLINE_BETTING_FONTE,
    ano: 1997,
    original:
      "Time is on your side in the stock market.",
    url: `${FRONTLINE_BETTING_URL}/lynch.html`,
  },
  {
    id: "lynch-1997-previsao",
    texto:
      "Não me lembro de ninguém que tenha previsto o mercado certo mais de uma vez, e eles preveem bastante.",
    autor: "Peter Lynch",
    fonte: FRONTLINE_BETTING_FONTE,
    ano: 1997,
    original:
      "I don't remember anybody predicting the market right more than once, and they predict a lot.",
    url: `${FRONTLINE_BETTING_URL}/lynch.html`,
  },
  {
    id: "lynch-1997-casa-geladeira",
    texto:
      "Ao olhar uma casa, as pessoas são muito cuidadosas: veem a escola, a rua, o encanamento. Ao comprar uma geladeira, fazem a lição de casa.",
    autor: "Peter Lynch",
    fonte: FRONTLINE_BETTING_FONTE,
    ano: 1997,
    original:
      "When they look at a house, they're very careful. They look at the school system. They look at the street. They look at the plumbing. When they buy a refrigerator, they do homework.",
    url: `${FRONTLINE_BETTING_URL}/lynch.html`,
  },
  {
    id: "lynch-1997-momento",
    texto:
      "As pessoas gastam uma energia mental inacreditável tentando adivinhar o que o mercado fará e em que época do ano comprar. Não vale a pena.",
    autor: "Peter Lynch",
    fonte: FRONTLINE_BETTING_FONTE,
    ano: 1997,
    original:
      "people spend an unbelievable amount of mental energy trying to pick what the market's going to do, what time of the year to buy it. It's just not worth it.",
    url: `${FRONTLINE_BETTING_URL}/lynch.html`,
  },
  {
    id: "lynch-1997-medo-ganancia",
    texto:
      "A natureza humana não mudou muito em 5.000 anos. Existe essa história de ganância contra medo.",
    autor: "Peter Lynch",
    fonte: FRONTLINE_BETTING_FONTE,
    ano: 1997,
    original:
      "human nature hasn't changed much in 5,000 years. There's this thing of greed versus fear.",
    url: `${FRONTLINE_BETTING_URL}/lynch.html`,
  },
  {
    id: "lynch-1997-poucas-empresas",
    texto:
      "Acho que uma pessoa comum consegue conhecer muito bem três, quatro ou cinco empresas.",
    autor: "Peter Lynch",
    fonte: FRONTLINE_BETTING_FONTE,
    ano: 1997,
    original:
      "I think the average person could know three or four or five companies very well.",
    url: `${FRONTLINE_BETTING_URL}/lynch.html`,
  },
  {
    id: "lynch-1997-nao-pronto",
    texto:
      "Se você não está preparado para as quedas, não deveria estar no mercado de ações.",
    autor: "Peter Lynch",
    fonte: FRONTLINE_BETTING_FONTE,
    ano: 1997,
    original:
      "If you're not ready for that, you shouldn't be in the stock market.",
    url: `${FRONTLINE_BETTING_URL}/lynch.html`,
  },
  {
    id: "lynch-1997-comprar-segurar",
    texto:
      "Eles devem comprar, segurar e, quando o mercado cair, comprar mais.",
    autor: "Peter Lynch",
    fonte: FRONTLINE_BETTING_FONTE,
    ano: 1997,
    original:
      "They should buy, hold, and when the market goes down, add to it.",
    url: `${FRONTLINE_BETTING_URL}/lynch.html`,
  },
  // ------------------------------------------------------ John C. Bogle (capítulo 9, lote 7)
  {
    id: "bogle-2012-segredo",
    texto:
      "O segredo do investimento é que não existe segredo.",
    autor: "John C. Bogle",
    fonte: BOGLE_CLASH_FONTE,
    ano: 2012,
    original:
      "The secret to investing is that there is no secret.",
    url: BOGLE_CLASH_URL,
  },
  {
    id: "bogle-2012-simples",
    texto:
      "Investir é simples. Mas não é fácil, pois exige disciplina, paciência, firmeza e o mais incomum de todos os dons: o bom senso.",
    autor: "John C. Bogle",
    fonte: BOGLE_CLASH_FONTE,
    ano: 2012,
    original:
      "Yes, investing is simple. But it is not easy, for it requires discipline, patience, steadfastness, and that most uncommon of all gifts, common sense.",
    url: BOGLE_CLASH_URL,
  },
  {
    id: "bogle-2012-majestade",
    texto:
      "Há apenas a majestade da simplicidade.",
    autor: "John C. Bogle",
    fonte: BOGLE_CLASH_FONTE,
    ano: 2012,
    original:
      "There is only the majesty of simplicity.",
    url: BOGLE_CLASH_URL,
  },
  {
    id: "bogle-2012-amigo-juros",
    texto:
      "Nunca esqueça que o tempo é seu amigo. Aproveite-o e desfrute do milagre que são os juros compostos.",
    autor: "John C. Bogle",
    fonte: BOGLE_CLASH_FONTE,
    ano: 2012,
    original:
      "Never forget that time is your friend. Take advantage of it, and enjoy the miracle that is compound interest.",
    url: BOGLE_CLASH_URL,
  },
  {
    id: "bogle-2012-sereia",
    texto:
      "Um dos maiores pecados do investimento é ficar encantado com o canto de sereia do mercado, que pode levar você a comprar ações quando disparam e a vendê-las quando despencam.",
    autor: "John C. Bogle",
    fonte: BOGLE_CLASH_FONTE,
    ano: 2012,
    original:
      "Realize that one of the greatest sins of investing is to be captivated by the siren song of the market, which can lure you into buying stocks when they are soaring and into selling stocks when they are plunging.",
    url: BOGLE_CLASH_URL,
  },
  {
    id: "bogle-2012-market-timing",
    texto:
      "Impulsos como esses podem destruir até as melhores carteiras. Por quê? Porque acertar o momento de entrar e sair do mercado é impossível.",
    autor: "John C. Bogle",
    fonte: BOGLE_CLASH_FONTE,
    ano: 2012,
    original:
      "Impulses like these can destroy even the best of portfolios. Why? Because market timing is impossible.",
    url: BOGLE_CLASH_URL,
  },
  {
    id: "bogle-2012-perdedor",
    texto:
      "Depois de descontados os pesados custos da intermediação financeira (comissões, spreads, taxas de administração, impostos etc.), vencer o mercado de ações é, inevitavelmente, um jogo de perdedores para os investidores como grupo.",
    autor: "John C. Bogle",
    fonte: BOGLE_CLASH_FONTE,
    ano: 2012,
    original:
      "After the heavy costs of financial intermediation (commissions, spreads, management fees, taxes, etc.) are deducted, beating the stock market is inevitably a loser's game for investors as a group.",
    url: BOGLE_CLASH_URL,
  },
  {
    id: "bogle-2012-segurar",
    texto:
      "Quando o equilíbrio estiver certo, apenas segure firme, não importa quão alto voe um mercado ganancioso nem quão baixo mergulhe um mercado assustado.",
    autor: "John C. Bogle",
    fonte: BOGLE_CLASH_FONTE,
    ano: 2012,
    original:
      "Once you get your balance right, then just hold tight, no matter how high a greedy stock market flies, nor how low a frightened market plunges.",
    url: BOGLE_CLASH_URL,
  },
  {
    id: "bogle-2012-alocacao",
    texto:
      "Mude a alocação apenas quando o seu perfil de investimento mudar.",
    autor: "John C. Bogle",
    fonte: BOGLE_CLASH_FONTE,
    ano: 2012,
    original:
      "Change the allocation only as your investment profile changes.",
    url: BOGLE_CLASH_URL,
  },
  {
    id: "soros-2008-dois-componentes-bolha",
    texto:
      "Segundo a minha teoria, toda bolha tem dois componentes: uma tendência baseada na realidade e um equívoco ou interpretação errada dessa tendência.",
    autor: "George Soros",
    fonte: GOVINFO_SOROS_2008_FONTE,
    ano: 2008,
    original:
      "According to my theory, every bubble has two components: a trend based on reality and a misconception or misinterpretation of that trend.",
    url: GOVINFO_SOROS_2008_URL,
  },
  {
    id: "soros-2008-gap-insustentavel",
    texto:
      "Equívocos podem gerar bolhas porque reforçam a tendência vigente e, com isso, reforçam o próprio equívoco até que a distância entre a realidade e a interpretação do mercado se torne insustentável.",
    autor: "George Soros",
    fonte: GOVINFO_SOROS_2008_FONTE,
    ano: 2008,
    original:
      "Occasionally misconceptions can lead to bubbles because they can reinforce the prevailing trend and by doing so they also reinforce the misconception until the gap between reality and the market's interpretation of reality becomes unsustainable.",
    url: GOVINFO_SOROS_2008_URL,
  },
  {
    id: "soros-2008-desilusao-inversao",
    texto:
      "O equívoco é reconhecido como equívoco, a desilusão se instala e a tendência se inverte.",
    autor: "George Soros",
    fonte: GOVINFO_SOROS_2008_FONTE,
    ano: 2008,
    original:
      "The misconception is recognized as a misconception, disillusionment sets in, and the trend is reversed.",
    url: GOVINFO_SOROS_2008_URL,
  },
  {
    id: "soros-2008-colapso-mais-curto",
    texto:
      "A queda no valor das garantias provoca chamadas de margem e vendas forçadas. E o colapso tende a ser mais curto e mais acentuado do que a euforia que o antecedeu.",
    autor: "George Soros",
    fonte: GOVINFO_SOROS_2008_FONTE,
    ano: 2008,
    original:
      "A decline in the value of collaterals provokes margin calls and distressed selling... And the bust tends to be shorter and sharper than the boom that preceded it.",
    url: GOVINFO_SOROS_2008_URL,
  },
  {
    id: "soros-2008-crenca-mercados-certos",
    texto:
      "Essa sequência contradiz a teoria prevalecente dos mercados financeiros, que se baseia na crença de que os mercados estão sempre certos e os desvios do equilíbrio ocorrem de forma aleatória.",
    autor: "George Soros",
    fonte: GOVINFO_SOROS_2008_FONTE,
    ano: 2008,
    original:
      "This sequence contradicts the prevailing theory of financial markets, which is based on the belief that markets are always right and deviations from equilibrium occur in a random manner.",
    url: GOVINFO_SOROS_2008_URL,
  },
  {
    id: "soros-2008-forma-parabolica-bolhas",
    texto:
      "Gráficos de preços assumiram um formato parabólico que é característico de bolhas em formação.",
    autor: "George Soros",
    fonte: GOVINFO_SOROS_2008_FONTE,
    ano: 2008,
    original:
      "Price charts have taken on a parabolic shape which are characteristic of bubbles in the making.",
    url: GOVINFO_SOROS_2008_URL,
  },
  {
    id: "griffin-2008-solucoes-privadas",
    texto:
      "Soluções de mercado privado podem resolver crises. E devemos manter em mente que queremos fomentar soluções de mercado privado antes de tudo.",
    autor: "Ken Griffin",
    fonte: GOVINFO_GRIFFIN_2008_FONTE,
    ano: 2008,
    original:
      "Private market solutions can address crises. And we should keep in the center of our mind that we want to foster private market solutions as the way to handle crises first and foremost.",
    url: GOVINFO_GRIFFIN_2008_URL,
  },
  {
    id: "buffett-1992-crescimento-e-valor",
    texto:
      "Em nossa opinião, as duas abordagens são unha e carne: o crescimento é sempre um componente no cálculo do valor, uma variável cuja importância pode ir de desprezível a enorme...",
    autor: "Warren Buffett",
    fonte: CARTA_BERKSHIRE,
    ano: 1992,
    original:
      "In our opinion, the two approaches are joined at the hip: Growth is always a component in the calculation of value, constituting a variable whose importance can range from negligible to enormous...",
    url: `${CARTAS_BERKSHIRE}/1992.html`,
  },
  {
    id: "buffett-1992-investimento-valor-redundante",
    texto:
      "Acreditamos que o próprio termo 'investimento em valor' seja redundante. O que é 'investir' senão o ato de buscar um valor no mínimo suficiente para justificar o montante pago?",
    autor: "Warren Buffett",
    fonte: CARTA_BERKSHIRE,
    ano: 1992,
    original:
      "we think the very term 'value investing' is redundant. What is 'investing' if it is not the act of seeking value at least sufficient to justify the amount paid?",
    url: `${CARTAS_BERKSHIRE}/1992.html`,
  },
  {
    id: "buffett-1993-puristas-do-beta",
    texto:
      "Ao avaliar o risco, um purista do beta desdenha examinar o que a empresa produz, o que os concorrentes fazem ou quanta dívida o negócio usa. O que ele valoriza é o histórico de preço da ação.",
    autor: "Warren Buffett",
    fonte: CARTA_BERKSHIRE,
    ano: 1993,
    original:
      "In assessing risk, a beta purist will disdain examining what a company produces, what its competitors are doing, or how much borrowed money the business employs... What he treasures is the price history of its stock.",
    url: `${CARTAS_BERKSHIRE}/1993.html`,
  },
  {
    id: "buffett-1994-previsoes-distracao-cara",
    texto:
      "Continuaremos a ignorar previsões políticas e econômicas, que são uma distração cara para muitos investidores e empresários.",
    autor: "Warren Buffett",
    fonte: CARTA_BERKSHIRE,
    ano: 1994,
    original:
      "We will continue to ignore political and economic forecasts, which are an expensive distraction for many investors and businessmen.",
    url: `${CARTAS_BERKSHIRE}/1994.html`,
  },
  {
    id: "buffett-2002-derivativos-destruicao-massa",
    texto:
      "Em nossa visão, no entanto, derivativos são armas financeiras de destruição em massa, carregando perigos que, embora agora latentes, são potencialmente letais.",
    autor: "Warren Buffett",
    fonte: CARTA_BERKSHIRE,
    ano: 2002,
    original:
      "In our view, however, derivatives are financial weapons of mass destruction, carrying dangers that, while now latent, are potentially lethal.",
    url: `${CARTAS_BERKSHIRE}/2002pdf.pdf`,
  },
  // ------------------------------------------------------ Warren Buffett (Superinvestors, 1984)
  {
    id: "buffett-1984-origem-intelectual",
    texto:
      "Além das origens geográficas, pode haver o que chamo de origem intelectual.",
    autor: "Warren Buffett",
    fonte: SUPERINVESTORS_FONTE,
    ano: 1984,
    original:
      "In addition to geographical origins, there can be what I call an intellectual origin.",
    url: SUPERINVESTORS_URL,
  },
  {
    id: "buffett-1984-menos-risco",
    texto:
      "É muito importante entender que esse grupo assumiu bem menos risco do que a média.",
    autor: "Warren Buffett",
    fonte: SUPERINVESTORS_FONTE,
    ano: 1984,
    original:
      "It's very important to understand that this group has assumed far less risk than average",
    url: SUPERINVESTORS_URL,
  },
  {
    id: "buffett-1984-comprando-negocio",
    texto:
      "Esses investidores estão, mentalmente, sempre comprando o negócio, não a ação.",
    autor: "Warren Buffett",
    fonte: SUPERINVESTORS_FONTE,
    ano: 1984,
    original:
      "these investors are, mentally, always buying the business, not buying the stock.",
    url: SUPERINVESTORS_URL,
  },
  {
    id: "buffett-1984-margem",
    texto:
      "Você não tenta comprar por 80 milhões um negócio que vale 83 milhões. Deixa para si mesmo uma margem enorme.",
    autor: "Warren Buffett",
    fonte: SUPERINVESTORS_FONTE,
    ano: 1984,
    original:
      "You don't try and buy businesses worth $83 million for $80 million. You leave yourself an enormous margin.",
    url: SUPERINVESTORS_URL,
  },
  {
    id: "buffett-1984-ponte",
    texto:
      "Quando se constrói uma ponte, exige-se que ela aguente 30 mil quilos, mas só se passam caminhões de 10 mil. O mesmo princípio vale no investimento.",
    autor: "Warren Buffett",
    fonte: SUPERINVESTORS_FONTE,
    ano: 1984,
    original:
      "When you build a bridge, you insist it can carry 30,000 pounds, but you only drive 10,000-pound trucks across it. And that same principle works in investing.",
    url: SUPERINVESTORS_URL,
  },
  {
    id: "buffett-1984-segredo",
    texto:
      "O segredo está à vista há 50 anos, desde que Graham e Dodd escreveram Security Analysis, e mesmo assim não vi tendência alguma rumo ao investimento em valor nos 35 anos em que o pratico.",
    autor: "Warren Buffett",
    fonte: SUPERINVESTORS_FONTE,
    ano: 1984,
    original:
      "the secret has been out for 50 years, ever since Ben Graham and Dave Dodd wrote Security Analysis, yet I have seen no trend toward value investing in the 35 years that I've practiced it.",
    url: SUPERINVESTORS_URL,
  },
  {
    id: "buffett-1984-perverso",
    texto:
      "Parece haver uma característica humana perversa que gosta de tornar difíceis as coisas fáceis.",
    autor: "Warren Buffett",
    fonte: SUPERINVESTORS_FONTE,
    ano: 1984,
    original:
      "There seems to be some perverse human characteristic that likes to make easy things difficult.",
    url: SUPERINVESTORS_URL,
  },
  // ------------------------------------------------------ Jim Simons (depoimento à Câmara, 2008)
  {
    id: "simons-2008-matematico",
    texto:
      "Nossa abordagem vem da minha formação de matemático. Administramos fundos cujas operações são determinadas por fórmulas matemáticas.",
    autor: "Jim Simons",
    fonte: GOVINFO_GRIFFIN_2008_FONTE,
    ano: 2008,
    original:
      "Our approach is driven by my background as a mathematician. We manage funds whose trading is determined by mathematical formulas.",
    url: GOVINFO_GRIFFIN_2008_URL,
  },
  {
    id: "simons-2008-contrarian",
    texto:
      "Nossos modelos de negociação tendem a ser contrários ao mercado: compram ações recentemente fora de moda e vendem as que acabaram de entrar na moda.",
    autor: "Jim Simons",
    fonte: GOVINFO_GRIFFIN_2008_FONTE,
    ano: 2008,
    original:
      "Our trading models actually tend to be contrarian buying stocks recently out of favor and selling those recently in favor.",
    url: GOVINFO_GRIFFIN_2008_URL,
  },
  {
    id: "simons-2008-agencias",
    texto:
      "As agências de classificação de risco, na prática, deixaram que orelhas de porca fossem vendidas como bolsas de seda.",
    autor: "Jim Simons",
    fonte: GOVINFO_GRIFFIN_2008_FONTE,
    ano: 2008,
    original:
      "the rating agencies, which in effect allowed sows' ears to be sold as silk purses.",
    url: GOVINFO_GRIFFIN_2008_URL,
  },
  {
    id: "soros-2008-mercado-distorcido",
    texto:
      "Os mercados financeiros não refletem com precisão as condições subjacentes. Oferecem um retrato sempre enviesado ou distorcido de algum modo.",
    autor: "George Soros",
    fonte: GOVINFO_GRIFFIN_2008_FONTE,
    ano: 2008,
    original:
      "financial markets don't reflect the underlying conditions accurately. They provide a picture that is always biased or distorted in some way or another.",
    url: GOVINFO_GRIFFIN_2008_URL,
  },
  {
    id: "soros-2008-humor",
    texto:
      "É preciso mudar os índices de tempos em tempos para contrabalançar o humor dominante dos mercados, porque os mercados têm humor.",
    autor: "George Soros",
    fonte: GOVINFO_GRIFFIN_2008_FONTE,
    ano: 2008,
    original:
      "the ratios need to be changed from time to time to counteract the prevailing mood of the markets because markets do have moods.",
    url: GOVINFO_GRIFFIN_2008_URL,
  },
  {
    id: "dalio-2017-consenso",
    texto:
      "Para ser um investidor eficiente, é preciso apostar contra o consenso e acertar, porque o consenso já está embutido no preço.",
    autor: "Ray Dalio",
    fonte: DALIO_TED_FONTE,
    ano: 2017,
    original:
      "In order to be an effective investor, one has to bet against the consensus and be right... because the consensus is built into the price.",
    url: DALIO_TED_URL,
  },
  {
    id: "dalio-2017-humildade",
    texto:
      "Em vez de pensar 'eu estou certo', passei a me perguntar: 'como sei que estou certo?' Ganhei a humildade necessária para equilibrar a minha audácia.",
    autor: "Ray Dalio",
    fonte: DALIO_TED_FONTE,
    ano: 2017,
    original:
      "Rather than thinking, 'I’m right,' I started to ask myself, 'How do I know I’m right?' I gained a humility that I needed in order to balance my audacity.",
    url: DALIO_TED_URL,
  },
  {
    id: "dalio-2017-enigmas",
    texto:
      "Passei a encarar os erros como quebra-cabeças. Se eu conseguisse resolvê-los, eles me dariam joias. E o quebra-cabeça era: o que eu faria de diferente no futuro para não repetir aquele erro doloroso?",
    autor: "Ray Dalio",
    fonte: DALIO_TED_FONTE,
    ano: 2017,
    original:
      "I began to think of them as puzzles. That if I could solve the puzzles, they would give me gems. And the puzzles were: What would I do differently in the future so I wouldn't make that painful mistake?",
    url: DALIO_TED_URL,
  },
  {
    id: "barsi-2020-jacare",
    texto:
      "As empresas continuam funcionando, com vírus ou com crise do petróleo. Estou comprando tudo o que é possível comprar. O jacaré está de boca aberta, esperando a passarinhada.",
    autor: "Luiz Barsi Filho",
    fonte: BARSI_EXAME_2020_FONTE,
    ano: 2020,
    original:
      "As empresas continuam funcionando com vírus ou com crise do petróleo. Eu estou comprando tudo aquilo que é possível comprar. O jacaré está de boca aberta esperando a passarinhada.",
    url: BARSI_EXAME_2020_URL,
  },
  {
    id: "gross-2024-siegel",
    texto:
      "As “ações para o longo prazo”, de Jeremy Siegel, fizeram exatamente isso!",
    autor: "William H. Gross",
    fonte: GROSS_TIME_TRAVELER_FONTE,
    ano: 2024,
    original:
      "Jeremy Siegel's 'stocks for the long run' have done just that!",
    url: GROSS_TIME_TRAVELER_URL,
  },
  {
    id: "griffin-2008-alocacao",
    texto:
      "O propósito dos mercados de capitais é alocar recursos com eficiência, permitindo que as empresas captem patrimônio, cresçam e se tornem mais competitivas.",
    autor: "Ken Griffin",
    fonte: GOVINFO_HEARING_HHRG110_FONTE,
    ano: 2008,
    original:
      "The point of our capital markets is to allocate capital efficiently, to allow corporate America to raise equity, to grow, and to allow America to be more competitive in the world markets.",
    url: GOVINFO_HEARING_HHRG110_URL,
  },
  {
    id: "buffett-1987-servir",
    texto:
      "O Sr. Mercado está lá para atendê-lo, não para orientá-lo. É o bolso dele, e não a sabedoria dele, que será útil para você.",
    autor: "Warren Buffett",
    fonte: CARTA_BERKSHIRE,
    ano: 1987,
    original:
      "Mr. Market is there to serve you, not to guide you. It is his pocketbook, not his wisdom, that you will find useful.",
    url: CARTAS_BERKSHIRE_1987_URL,
  },
  {
    id: "buffett-1990-pessimismo-precos",
    texto:
      "A causa mais comum de preços baixos é o pessimismo — às vezes generalizado, às vezes específico de uma empresa ou setor. Queremos fazer negócios em um ambiente assim não porque gostamos de pessimismo, mas porque gostamos dos preços que ele gera. O otimismo é que é o inimigo do comprador racional.",
    autor: "Warren Buffett",
    fonte: CARTA_BERKSHIRE,
    ano: 1990,
    original:
      "The most common cause of low prices is pessimism - sometimes pervasive, sometimes specific to a company or industry. We want to do business in such an environment, not because we like pessimism, but because we like the prices it produces. It's optimism that is the enemy of the rational buyer.",
    url: `${CARTAS_BERKSHIRE}/1990.html`,
  },
  {
    id: "icahn-2018-mudanca-lideranca",
    texto:
      "Esperamos que uma mudança na alta liderança leve a uma criação de valor semelhante na Xerox.",
    autor: "Carl Icahn",
    fonte: ICAHN_XEROX_2018_FONTE,
    ano: 2018,
    original:
      "We are hopeful that a change in senior leadership will lead to similar value creation at Xerox.",
    url: ICAHN_XEROX_2018_URL,
  },
  {
    id: "buffett-1992-previsoes-veneno",
    texto:
      "Charlie e eu continuamos achando que previsões de mercado de curto prazo são veneno e devem ficar trancadas num lugar seguro, longe das crianças e também dos adultos que se comportam no mercado como crianças.",
    autor: "Warren Buffett",
    fonte: CARTA_BERKSHIRE,
    ano: 1992,
    original:
      "Even now, Charlie and I continue to believe that short-term market forecasts are poison and should be kept locked up in a safe place, away from children and also from grown-ups who behave in the market like children.",
    url: `${CARTAS_BERKSHIRE}/1992.html`,
  },
  {
    id: "buffett-1992-especulacao",
    texto:
      "Pagar conscientemente por uma ação mais do que o seu valor calculado, na esperança de revendê-la logo por um preço ainda maior, deve ser chamado de especulação (que não é ilegal, nem imoral, nem, a nosso ver, engorda o patrimônio).",
    autor: "Warren Buffett",
    fonte: CARTA_BERKSHIRE,
    ano: 1992,
    original:
      "Consciously paying more for a stock than its calculated value - in the hope that it can soon be sold for a still-higher price - should be labeled speculation (which is neither illegal, immoral nor - in our view - financially fattening).",
    url: `${CARTAS_BERKSHIRE}/1992.html`,
  },
  {
    id: "buffett-1992-loucura-coletiva",
    texto:
      "O mercado secundário, que de tempos em tempos é dominado pela loucura coletiva, está sempre fixando um preço de \"liquidação\".",
    autor: "Warren Buffett",
    fonte: CARTA_BERKSHIRE,
    ano: 1992,
    original:
      "The secondary market, which is periodically ruled by mass folly, is constantly setting a \"clearing\" price.",
    url: `${CARTAS_BERKSHIRE}/1992.html`,
  },
  {
    id: "buffett-1995-vender-excelente",
    texto:
      "Mas, nos 20 anos seguintes, as ações da GEICO que vendi valorizaram até cerca de US$ 1,3 milhão, e isso me ensinou o quanto é desaconselhável vender uma participação numa empresa claramente excelente.",
    autor: "Warren Buffett",
    fonte: CARTA_BERKSHIRE,
    ano: 1995,
    original:
      "But in the next 20 years, the GEICO stock I sold grew in value to about $1.3 million, which taught me a lesson about the inadvisability of selling a stake in an identifiably-wonderful company.",
    url: `${CARTAS_BERKSHIRE}/1995.html`,
  },
  {
    id: "neff-2017-juizo-e-firmeza",
    texto:
      "O juízo aponta as oportunidades; a firmeza permite conviver com elas enquanto o resto do mundo corre em outra direção.",
    autor: "John Neff",
    fonte: NEFF_MORNINGSTAR_FONTE,
    ano: 2017,
    original:
      "Judgement singles out opportunities, fortitude enables you to live with them while the rest of the world scrambles in another direction.",
    url: NEFF_MORNINGSTAR_URL,
  },
  {
    id: "neff-2017-acoes-feias",
    texto:
      "Para nós, ações feias muitas vezes eram bonitas. Se a carteira do Windsor parecesse boa, não estávamos fazendo o nosso trabalho.",
    autor: "John Neff",
    fonte: NEFF_MORNINGSTAR_FONTE,
    ano: 2017,
    original:
      "To us, ugly stocks were often beautiful. If Windsor's portfolio looked good, we weren't doing our job.",
    url: NEFF_MORNINGSTAR_URL,
  },
  {
    id: "gates-2007-melhorar-chances",
    texto:
      "Foi aqui que aprendi a triste lição de que melhorar as suas chances não garante o sucesso.",
    autor: "Bill Gates",
    fonte: GATES_HARVARD_FONTE,
    ano: 2007,
    original:
      "This is where I learned the sad lesson that improving your odds doesn’t guarantee success.",
    url: GATES_HARVARD_URL,
  },
  {
    id: "gates-2007-fracassou-melhor",
    texto:
      "Fui o que se saiu melhor entre todos os que fracassaram.",
    autor: "Bill Gates",
    fonte: GATES_HARVARD_FONTE,
    ano: 2007,
    original:
      "I did the best of everyone who failed.",
    url: GATES_HARVARD_URL,
  },
  {
    id: "jobs-2005-tempo-limitado",
    texto:
      "Seu tempo é limitado, então não o desperdice vivendo a vida de outra pessoa.",
    autor: "Steve Jobs",
    fonte: JOBS_STANFORD_FONTE,
    ano: 2005,
    original:
      "Your time is limited, so don't waste it living someone else's life.",
    url: JOBS_STANFORD_URL,
  },
  {
    id: "jobs-2005-amar-o-que-faz",
    texto:
      "A única maneira de fazer um ótimo trabalho é amar o que você faz. Se ainda não encontrou, continue procurando e não se acomode.",
    autor: "Steve Jobs",
    fonte: JOBS_STANFORD_FONTE,
    ano: 2005,
    original:
      "the only way to do great work is to love what you do. If you haven't found it yet, keep looking and don't settle.",
    url: JOBS_STANFORD_URL,
  },
  {
    id: "jobs-2005-ligar-os-pontos",
    texto:
      "Você não consegue ligar os pontos olhando para a frente; só consegue ligá-los olhando para trás. Por isso, é preciso confiar que os pontos vão se ligar no seu futuro.",
    autor: "Steve Jobs",
    fonte: JOBS_STANFORD_FONTE,
    ano: 2005,
    original:
      "you can't connect the dots looking forward. You can only connect them looking backwards. So you have to trust that the dots will somehow connect in your future.",
    url: JOBS_STANFORD_URL,
  },
  {
    id: "tepper-2014-preservar-capital",
    texto:
      "Há momentos para ganhar dinheiro e momentos para não perder dinheiro. Provavelmente é hora de pensar em preservar parte do seu dinheiro... Acho que dá para continuar comprado, mas é preciso ter algum caixa agora.",
    autor: "David Tepper",
    fonte: TEPPER_SALT_2014_FONTE,
    ano: 2014,
    original:
      "there's times to make money and there's times not to lose money. This is probably you're supposed to think about preserving some of your money...I think you can still be long, but I think you're supposed to have some cash now.",
    url: TEPPER_SALT_2014_URL,
  },
  {
    id: "barsi-2013-torcendo-pela-crise",
    texto:
      "Estou torcendo para que a próxima crise chegue.",
    autor: "Luiz Barsi Filho",
    fonte: BARSI_EXAME_2013_FONTE,
    ano: 2013,
    original:
      "Estou torcendo para a próxima crise chegar.",
    url: BARSI_EXAME_2013_URL,
  },
  {
    id: "barsi-2022-perda-fixa",
    texto:
      "Não existe renda fixa, só perda fixa.",
    autor: "Luiz Barsi Filho",
    fonte: BARSI_ESTADAO_2022_FONTE,
    ano: 2022,
    original:
      "não existe renda fixa, só perda fixa",
    url: BARSI_ESTADAO_2022_URL,
  },
  {
    id: "buffett-2004-emocao-e-custos",
    texto:
      "Os investidores devem lembrar que a empolgação e os custos são seus inimigos.",
    autor: "Warren Buffett",
    fonte: CARTA_BERKSHIRE,
    ano: 2004,
    original:
      "Investors should remember that excitement and expenses are their enemies.",
    url: `${CARTAS_BERKSHIRE}/2004ltr.pdf`,
  },
  {
    id: "buffett-2009-tranquilidade-sem-sentido",
    texto:
      "Aqueles que só investem quando os comentaristas estão otimistas acabam pagando um preço alto por uma tranquilidade sem sentido.",
    autor: "Warren Buffett",
    fonte: CARTA_BERKSHIRE,
    ano: 2009,
    original:
      "Those who invest only when commentators are upbeat end up paying a heavy price for meaningless reassurance.",
    url: `${CARTAS_BERKSHIRE}/2009ltr.pdf`,
  },
  {
    id: "buffett-1981-negocio-maravilhoso",
    texto:
      "Independentemente do impacto nos lucros imediatamente reportáveis, preferimos comprar 10% de uma empresa maravilhosa a X por ação do que 100% dela a 2X por ação.",
    autor: "Warren Buffett",
    fonte: CARTA_BERKSHIRE,
    ano: 1981,
    original:
      "Regardless of the impact upon immediately reportable earnings, we would rather buy 10% of Wonderful Business T at X per share than 100% of T at 2X per share.",
    url: `${CARTAS_BERKSHIRE}/1981.html`,
  },
  {
    id: "graham-1963-preparado-para-oscilacoes",
    texto:
      "Minha conclusão básica é que tanto investidores quanto especuladores precisam estar preparados mental e financeiramente para grandes oscilações em qualquer direção. Não se iluda com frases suaves de que um investidor de verdade não precisa se preocupar com as oscilações do mercado.",
    autor: "Benjamin Graham",
    fonte: GRAHAM_1963_ZWEIG_FONTE,
    ano: 1963,
    original:
      "My basic conclusion is that investors as well as speculators must be prepared in their thinking and in their policy for wide price movements in either direction. They should not be taken in by soothing statements that a real investor doesn't have to worry about the fluctuations of the stock market.",
    url: GRAHAM_1963_ZWEIG_URL,
  },
  {
    id: "graham-1963-faixa-acoes",
    texto:
      "O investidor é obrigado pela própria incerteza do mundo a manter sempre alguma divisão dos seus recursos entre renda fixa e ações... Minha sugestão é que a fatia mínima em ações seja de 25% e a máxima de 75%.",
    autor: "Benjamin Graham",
    fonte: GRAHAM_1963_ZWEIG_FONTE,
    ano: 1963,
    original:
      "the investor is required by the very insecurity ruling in the world of today to maintain at all times some division of his funds between bonds and stocks... My suggestion is that the minimum position of this portfolio held in common stocks should be 25% and the maximum should be 75%.",
    url: GRAHAM_1963_ZWEIG_URL,
  },
  {
    id: "jobs-2005-lembrar-morte",
    texto:
      "Lembrar que você vai morrer é a melhor maneira que conheço de evitar a armadilha de pensar que tem algo a perder. Você já está nu. Não há razão para não seguir seu coração.",
    autor: "Steve Jobs",
    fonte: JOBS_STANFORD_2005_FONTE,
    ano: 2005,
    original:
      "Remembering that you are going to die is the best way I know to avoid the trap of thinking you have something to lose. You are already naked. There is no reason not to follow your heart.",
    url: JOBS_STANFORD_2005_URL,
  },
  {
    id: "jobs-2005-stay-hungry",
    texto:
      "Permaneça faminto. Permaneça ingênuo. E eu sempre desejei isso para mim. E agora, ao se formarem para recomeçar, desejo isso a vocês.",
    autor: "Steve Jobs",
    fonte: JOBS_STANFORD_2005_FONTE,
    ano: 2005,
    original:
      "Stay Hungry. Stay Foolish. And I have always wished that for myself. And now, as you graduate to begin anew, I wish that for you.",
    url: JOBS_STANFORD_2005_URL,
  },
  {
    id: "dalio-2017-pior-experiencia-melhor",
    texto:
      "Foi uma das experiências mais dolorosas da minha vida... mas acabou sendo uma das maiores, porque mudou minha atitude diante das decisões.",
    autor: "Ray Dalio",
    fonte: DALIO_TED_FONTE,
    ano: 2017,
    original:
      "It was one of the most painful experiences of my life ... but it turned out to be one of the greatest experiences of my life because it changed my attitude about decision-making.",
    url: DALIO_TED_URL,
  },
  {
    id: "dalio-2017-pessoas-que-discordam",
    texto:
      "Eu queria encontrar as pessoas mais inteligentes que discordassem de mim, para entender a perspectiva delas ou para que testassem a minha sob pressão.",
    autor: "Ray Dalio",
    fonte: DALIO_TED_FONTE,
    ano: 2017,
    original:
      "I wanted to find the smartest people who would disagree with me to try to understand their perspective or to have them stress test my perspective.",
    url: DALIO_TED_URL,
  },
  {
    id: "dalio-2017-meritocracia-ideias",
    texto:
      "Eu queria uma meritocracia de ideias: nem uma autocracia, em que eu mandasse e os outros seguissem, nem uma democracia, em que todos os pontos de vista valem igual, mas um lugar em que as melhores ideias vencem.",
    autor: "Ray Dalio",
    fonte: DALIO_TED_FONTE,
    ano: 2017,
    original:
      "not an autocracy in which I would lead and others would follow and not a democracy in which everybody's points of view were equally valued, but I wanted to have an idea meritocracy in which the best ideas would win out.",
    url: DALIO_TED_URL,
  },
  {
    id: "dalio-2017-jogo-facil-sorte",
    texto:
      "Eu triplicei meu dinheiro porque tive sorte... E pensei: “Esse jogo é fácil.” Com o tempo, aprendi que esse jogo é tudo, menos fácil.",
    autor: "Ray Dalio",
    fonte: DALIO_TED_FONTE,
    ano: 2017,
    original:
      "I tripled my money because I got lucky... And I thought, \"This game is easy.\" With time, I learned this game is anything but easy.",
    url: DALIO_TED_URL,
  },
  {
    id: "dalio-2017-feedback-preciso",
    texto:
      "Eu precisava de um retorno assim. Preciso de um retorno assim. E é ótimo, porque se eu não deixar o Jim, e pessoas como o Jim, expressarem seus pontos de vista, nossa relação não seria a mesma.",
    autor: "Ray Dalio",
    fonte: DALIO_TED_FONTE,
    ano: 2017,
    original:
      "I needed feedback like that. I need feedback like that. And it's great because if I don't let Jim, and people like Jim, to express their points of view, our relationship wouldn't be the same.",
    url: DALIO_TED_URL,
  },
  {
    id: "jobs-2005-demitido-melhor-coisa",
    texto:
      "Ser demitido da Apple acabou sendo a melhor coisa que poderia ter me acontecido. O peso de ser bem-sucedido foi substituído pela leveza de ser novamente um iniciante, menos seguro de tudo.",
    autor: "Steve Jobs",
    fonte: JOBS_STANFORD_2005_FONTE,
    ano: 2005,
    original:
      "getting fired from Apple was the best thing that could have ever happened to me. The heaviness of being successful was replaced by the lightness of being a beginner again, less sure about everything.",
    url: JOBS_STANFORD_2005_URL,
  },
  {
    id: "jobs-2005-voz-interior",
    texto:
      "Não deixe o ruído das opiniões alheias abafar a sua voz interior. E, o mais importante, tenha coragem de seguir o seu coração e a sua intuição. Eles de alguma forma já sabem o que você realmente quer se tornar.",
    autor: "Steve Jobs",
    fonte: JOBS_STANFORD_2005_FONTE,
    ano: 2005,
    original:
      "Don't let the noise of others' opinions drown out your own inner voice. And most important, have the courage to follow your heart and intuition. They somehow already know what you truly want to become.",
    url: JOBS_STANFORD_2005_URL,
  },
  {
    id: "jobs-2005-dogma",
    texto:
      "Não fique preso ao dogma, que é viver com os resultados do pensamento de outras pessoas.",
    autor: "Steve Jobs",
    fonte: JOBS_STANFORD_2005_FONTE,
    ano: 2005,
    original:
      "Don't be trapped by dogma, which is living with the results of other people's thinking.",
    url: JOBS_STANFORD_2005_URL,
  },
  {
    id: "gates-2007-reduzir-desigualdade",
    texto:
      "Os maiores avanços da humanidade não estão em suas descobertas, mas em como elas são aplicadas para reduzir a desigualdade.",
    autor: "Bill Gates",
    fonte: GATES_HARVARD_FONTE,
    ano: 2007,
    original:
      "humanity's greatest advances are not in its discoveries – but in how those discoveries are applied to reduce inequity.",
    url: GATES_HARVARD_URL,
  },
  {
    id: "gates-2007-maior-bem",
    texto:
      "O desafio é o mesmo: como fazer o máximo de bem para o maior número de pessoas com os recursos que temos.",
    autor: "Bill Gates",
    fonte: GATES_HARVARD_FONTE,
    ano: 2007,
    original:
      "the challenge is the same: how can we do the most good for the greatest number with the resources we have.",
    url: GATES_HARVARD_URL,
  },
  {
    id: "buffett-1991-retrovisor-para-brisa",
    texto:
      "No mundo dos negócios, infelizmente, o retrovisor é sempre mais nítido que o para-brisa: anos atrás ninguém ligado ao setor de mídia — nem credores, nem donos, nem analistas financeiros — enxergou a deterioração econômica que vinha pela frente.",
    autor: "Warren Buffett",
    fonte: CARTA_BERKSHIRE,
    ano: 1991,
    original:
      "In the business world, unfortunately, the rear-view mirror is always clearer than the windshield: A few years back no one linked to the media business - neither lenders, owners nor financial analysts - saw the economic deterioration that was in store for the industry.",
    url: `${CARTAS_BERKSHIRE}/1991.html`,
  },
  {
    id: "buffett-1997-consenso-alegre",
    texto:
      "Em 1979, quando as ações me pareciam baratas, escrevi: “Paga-se um preço muito alto na bolsa por um consenso animado.” O ceticismo e a decepção prevaleciam, e a minha ideia era que os investidores deviam se alegrar com isso, pois o pessimismo derruba os preços a níveis realmente atraentes. Agora, porém, temos um consenso muito animado.",
    autor: "Warren Buffett",
    fonte: CARTA_BERKSHIRE,
    ano: 1997,
    original:
      "In the summer of 1979, when equities looked cheap to me, I wrote a Forbes article entitled \"You pay a very high price in the stock market for a cheery consensus.\" At that time skepticism and disappointment prevailed, and my point was that investors should be glad of the fact, since pessimism drives down prices to truly attractive levels. Now, however, we have a very cheery consensus.",
    url: `${CARTAS_BERKSHIRE}/1997.html`,
  },
  {
    id: "buffett-1997-bola-perfeita",
    texto:
      "Esperar pelo arremesso perfeito leva ao Hall da Fama; rebater em tudo leva à liga menor.",
    autor: "Warren Buffett",
    fonte: CARTA_BERKSHIRE,
    ano: 1997,
    original:
      "waiting for the fat pitch would mean a trip to the Hall of Fame; swinging indiscriminately would mean a ticket to the minors.",
    url: `${CARTAS_BERKSHIRE}/1997.html`,
  },
  {
    id: "buffett-1997-margem-seguranca-erodida",
    texto:
      "Os preços de hoje corroeram a “margem de segurança” que Ben Graham identificou como a pedra angular do investimento inteligente.",
    autor: "Warren Buffett",
    fonte: CARTA_BERKSHIRE,
    ano: 1997,
    original:
      "Today's price levels, though, have materially eroded the \"margin of safety\" that Ben Graham identified as the cornerstone of intelligent investing.",
    url: `${CARTAS_BERKSHIRE}/1997.html`,
  },
  {
    id: "buffett-1989-revisar-erros",
    texto:
      "É uma boa ideia rever os erros do passado antes de cometer novos.",
    autor: "Warren Buffett",
    fonte: CARTA_BERKSHIRE,
    ano: 1989,
    original:
      "it's a good idea to review past mistakes before committing new ones.",
    url: `${CARTAS_BERKSHIRE}/1989.html`,
  },
  {
    id: "buffett-1989-primeiro-erro-barato",
    texto:
      "Meu primeiro erro foi comprar o controle da Berkshire. Eu sabia que o negócio, a produção têxtil, era pouco promissor, mas fui atraído porque o preço parecia barato.",
    autor: "Warren Buffett",
    fonte: CARTA_BERKSHIRE,
    ano: 1989,
    original:
      "My first mistake, of course, was in buying control of Berkshire. Though I knew its business - textile manufacturing - to be unpromising, I was enticed to buy because the price looked cheap.",
    url: `${CARTAS_BERKSHIRE}/1989.html`,
  },
  {
    id: "buffett-1988-mercado-eficiente-noite-dia",
    texto:
      "Observando corretamente que o mercado era com frequência eficiente, concluíram, erradamente, que ele era sempre eficiente. A diferença entre essas duas proposições é de noite para dia.",
    autor: "Warren Buffett",
    fonte: CARTA_BERKSHIRE,
    ano: 1988,
    original:
      "Observing correctly that the market was frequently efficient, they went on to conclude incorrectly that it was always efficient. The difference between these propositions is night and day.",
    url: `${CARTAS_BERKSHIRE}/1988.html`,
  },
  {
    id: "buffett-1988-sem-opiniao-mercado",
    texto:
      "Nós não temos, nunca tivemos e nunca teremos uma opinião sobre onde estarão a bolsa, os juros ou a atividade econômica daqui a um ano.",
    autor: "Warren Buffett",
    fonte: CARTA_BERKSHIRE,
    ano: 1988,
    original:
      "We do not have, never have had, and never will have an opinion about where the stock market, interest rates, or business activity will be a year from now.",
    url: `${CARTAS_BERKSHIRE}/1988.html`,
  },
  {
    id: "buffett-1985-reputacao-negocio",
    texto:
      "“Quando uma gestão com fama de brilhante enfrenta um negócio com fama de economia fundamental ruim, quem sai com a reputação intacta é o negócio.” Nada mudou desde então o meu ponto de vista.",
    autor: "Warren Buffett",
    fonte: CARTA_BERKSHIRE,
    ano: 1985,
    original:
      "When a management with a reputation for brilliance tackles a business with a reputation for poor fundamental economics, it is the reputation of the business that remains intact.\" Nothing has since changed my point of view on that matter.",
    url: `${CARTAS_BERKSHIRE}/1985.html`,
  },
  {
    id: "buffett-1985-barco-furado",
    texto:
      "Se você se encontrar num barco que vaza sem parar, a energia gasta em trocar de embarcação tende a ser mais produtiva do que a gasta em tapar vazamentos.",
    autor: "Warren Buffett",
    fonte: CARTA_BERKSHIRE,
    ano: 1985,
    original:
      "Should you find yourself in a chronically-leaking boat, energy devoted to changing vessels is likely to be more productive than energy devoted to patching leaks.",
    url: `${CARTAS_BERKSHIRE}/1985.html`,
  },
  {
    id: "buffett-1985-erro-e-o-ator",
    texto:
      "Quem diz sempre “exceto por isso” e relata as lições dos seus erros pode estar perdendo a única lição importante: o verdadeiro erro não é o ato, mas o ator.",
    autor: "Warren Buffett",
    fonte: CARTA_BERKSHIRE,
    ano: 1985,
    original:
      "Any manager who consistently says \"except for\" and then reports on the lessons he has learned from his mistakes may be missing the only important lesson - namely, that the real mistake is not the act, but the actor.",
    url: `${CARTAS_BERKSHIRE}/1985.html`,
  },
  {
    id: "buffett-1977-vento-a-favor",
    texto:
      "Uma das lições que a gestão aprendeu, e infelizmente por vezes reaprendeu, é a importância de estar em negócios onde sopra vento a favor e não vento contra.",
    autor: "Warren Buffett",
    fonte: CARTA_BERKSHIRE,
    ano: 1977,
    original:
      "One of the lessons your management has learned - and, unfortunately, sometimes re-learned - is the importance of being in businesses where tailwinds prevail rather than headwinds.",
    url: `${CARTAS_BERKSHIRE}/1977.html`,
  },
  {
    id: "buffett-1997-poupador-liquido",
    texto:
      "Se você espera ser um poupador líquido nos próximos cinco anos, deve torcer por uma bolsa em alta ou em baixa nesse período? Muitos investidores erram esta. Mesmo sendo compradores líquidos de ações por muitos anos, ficam animados quando os preços sobem e deprimidos quando caem. Na prática, comemoram porque subiu o preço dos “hambúrgueres” que logo estarão comprando. Essa reação não faz sentido. Só quem vai ser vendedor de ações em breve deveria ficar feliz ao ver a bolsa subir. Quem pretende comprar deveria preferir muito mais os preços em queda.",
    autor: "Warren Buffett",
    fonte: CARTA_BERKSHIRE,
    ano: 1997,
    original:
      "If you expect to be a net saver during the next five years, should you hope for a higher or lower stock market during that period? Many investors get this one wrong. Even though they are going to be net buyers of stocks for many years to come, they are elated when stock prices rise and depressed when they fall. In effect, they rejoice because prices have risen for the \"hamburgers\" they will soon be buying. This reaction makes no sense. Only those who will be sellers of equities in the near future should be happy at seeing stocks rise. Prospective purchasers should much prefer sinking prices.",
    url: `${CARTAS_BERKSHIRE}/1997.html`,
  },
  {
    id: "buffett-1997-melhor-julgamento",
    texto:
      "Vocês pagam a Charlie e a mim para usar nosso melhor julgamento, não para evitar constrangimento.",
    autor: "Warren Buffett",
    fonte: CARTA_BERKSHIRE,
    ano: 1997,
    original:
      "you pay Charlie and me to use our best judgment -- not to avoid embarrassment",
    url: `${CARTAS_BERKSHIRE}/1997.html`,
  },
  {
    id: "buffett-1988-patrimonio-eventual",
    texto:
      "Nossos critérios nada têm a ver com maximizar o lucro contábil imediato; nosso objetivo é maximizar o patrimônio líquido final.",
    autor: "Warren Buffett",
    fonte: CARTA_BERKSHIRE,
    ano: 1988,
    original:
      "Our criteria have nothing to do with maximizing immediately reportable earnings; our goal, rather, is to maximize eventual net worth.",
    url: `${CARTAS_BERKSHIRE}/1988.html`,
  },
  {
    id: "buffett-1978-nao-prever-bolsa",
    texto:
      "Não tentamos prever como os mercados vão se comportar; acertar movimentos de curto prazo das ações é algo que nem nós nem ninguém consegue fazer.",
    autor: "Warren Buffett",
    fonte: CARTA_BERKSHIRE,
    ano: 1978,
    original:
      "We make no attempt to predict how security markets will behave; successfully forecasting short term stock price movements is something we think neither we nor anyone else can do.",
    url: `${CARTAS_BERKSHIRE}/1978.html`,
  },
  {
    id: "templeton-2009-gastos-poupanca",
    texto:
      "Quem gasta demais acabará pertencendo àqueles que são econômicos.",
    autor: "John Templeton",
    fonte: TEMPLETON_ZWEIG_2009_FONTE,
    ano: 2009,
    original:
      "Those who spend too much will eventually be owned by those who are thrifty.",
    url: TEMPLETON_ZWEIG_2009_URL,
  },
  {
    id: "lynch-1997-cassino-vermelho-preto",
    texto:
      "Isso é como apostar no vermelho ou no preto no cassino. O que o mercado vai fazer em um ou dois anos, você não sabe.",
    autor: "Peter Lynch",
    fonte: FRONTLINE_BETTING_FONTE,
    ano: 1997,
    original:
      "That's just like betting on red or black at the casino. What the market's going to do in one or two years, you don't know.",
    url: `${FRONTLINE_BETTING_URL}/lynch.html`,
  },
  {
    id: "graham-1963-especulacao-limite",
    texto:
      "A especulação não é ruim em si mesma; a especulação excessiva é que é. É importante que o público tenha uma boa noção do quanto está especulando, não apenas ao comprar uma ação 'quente' a um preço totalmente tolo, mas até ao comprar uma empresa maravilhosa como a IBM a 70 vezes o seu lucro mais alto.",
    autor: "Benjamin Graham",
    fonte: GRAHAM_1963_ZWEIG_FONTE,
    ano: 1963,
    original:
      "Speculation is not bad in itself; overspeculation is. It is important that the public should have a fairly good idea of the extent to which it is speculating, not only when it buys a “hot issue” at a completely silly price, but even when it buys into a wonderful concern such as IBM at 70 times its highest recorded earnings.",
    url: GRAHAM_1963_ZWEIG_URL,
  },
  {
    id: "graham-1963-sucessao-altas-quedas",
    texto:
      "Todos sabemos que por muitas décadas a história típica do mercado de ações tem sido uma sucessão de grandes altas, em boa parte especulativas, seguidas inevitavelmente por quedas substanciais. Consequentemente, as grandes altas do passado sempre trouxeram consigo sinais de alerta para consequências infelizes no futuro.",
    autor: "Benjamin Graham",
    fonte: GRAHAM_1963_ZWEIG_FONTE,
    ano: 1963,
    original:
      "We all know that for many decades the typical history of the stock market has been a succession of large rises, in good part speculative, followed inevitably by substantial falls. Consequently, the substantial upsweeps of the past have always carried with them warning signals of unhappy consequences to come.",
    url: GRAHAM_1963_ZWEIG_URL,
  },
  {
    id: "gates-2007-esperar-de-nos",
    texto:
      "Quando você considera o que foi dado a nós aqui — em talento, privilégio e oportunidade —, quase não há limite para o que o mundo tem o direito de esperar de nós.",
    autor: "Bill Gates",
    fonte: GATES_HARVARD_FONTE,
    ano: 2007,
    original:
      "When you consider what those of us here in this Yard have been given – in talent, privilege, and opportunity – there is almost no limit to what the world has a right to expect from us.",
    url: GATES_HARVARD_URL,
  },
];
