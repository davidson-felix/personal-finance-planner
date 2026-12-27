/**
 * Base da frase do dia, parte 1: investidores de valor (Buffett, Munger,
 * Graham, Lynch, Bogle, Fisher, Marks, Klarman). Cada entrada foi conferida
 * contra o texto original em 23/09/2026: `original` é o trecho como está na
 * obra, `texto` é tradução livre dele, e `url` aponta para o documento
 * primário quando ele é público. Frase sem obra confirmada ou sem redação
 * original localizável ficou de fora.
 */
import type { FraseInvestidor } from "./frasesInvestidor";

const CARTAS_BERKSHIRE = "https://www.berkshirehathaway.com/letters";
// Cópias abertas no Internet Archive (envio não oficial das obras), texto conferido em 05/11/2026.
const GRAHAM_INVESTIDOR_INTELIGENTE = "https://archive.org/details/the-intelligent-investor-benjamin-graham_202508";
const LYNCH_UM_PASSO_A_FRENTE = "https://archive.org/details/peter-lynch-one-up-on-wall-street";
const CARTA_BERKSHIRE = "Carta anual aos acionistas da Berkshire Hathaway";
const MUNGER_USC_2007 = "https://mungerarchive.com/recordings/usc-law-2007/";
const INVESTIDOR_INTELIGENTE = "O Investidor Inteligente";

export const FRASES_VALOR: FraseInvestidor[] = [
  // ------------------------------------------------------ Warren Buffett
  {
    id: "buffett-1986-medo",
    texto: "Nosso objetivo é mais modesto: simplesmente tentamos ser medrosos quando os outros são gananciosos e gananciosos apenas quando os outros têm medo.",
    autor: "Warren Buffett",
    fonte: CARTA_BERKSHIRE,
    ano: 1986,
    original:
      "Our goal is more modest: we simply attempt to be fearful when others are greedy and to be greedy only when others are fearful.",
    url: `${CARTAS_BERKSHIRE}/1986.html`,
  },
  {
    id: "buffett-1989-empresa",
    texto: "É muito melhor comprar uma empresa maravilhosa a um preço justo do que uma empresa justa a um preço maravilhoso.",
    autor: "Warren Buffett",
    fonte: CARTA_BERKSHIRE,
    ano: 1989,
    original: "It's far better to buy a wonderful company at a fair price than a fair company at a wonderful price.",
    url: `${CARTAS_BERKSHIRE}/1989.html`,
  },
  {
    id: "buffett-1989-tempo",
    texto: "O tempo é amigo do negócio maravilhoso e inimigo do medíocre.",
    autor: "Warren Buffett",
    fonte: CARTA_BERKSHIRE,
    ano: 1989,
    original: "Time is the friend of the wonderful business, the enemy of the mediocre.",
    url: `${CARTAS_BERKSHIRE}/1989.html`,
  },
  {
    id: "buffett-1988-sempre",
    texto:
      "Quando temos participação em negócios excepcionais com gestões excepcionais, nosso prazo de permanência favorito é para sempre.",
    autor: "Warren Buffett",
    fonte: CARTA_BERKSHIRE,
    ano: 1988,
    original:
      "In fact, when we own portions of outstanding businesses with outstanding managements, our favorite holding period is forever.",
    url: `${CARTAS_BERKSHIRE}/1988.html`,
  },
  {
    id: "buffett-2001-mare",
    texto: "Afinal, só quando a maré baixa é que se descobre quem estava nadando pelado.",
    autor: "Warren Buffett",
    fonte: CARTA_BERKSHIRE,
    ano: 2001,
    original: "After all, you only find out who is swimming naked when the tide goes out.",
    url: "https://www.berkshirehathaway.com/2001ar/2001letter.html",
  },
  {
    id: "buffett-2001-arca",
    texto: "Prever chuva não conta; construir arcas, sim.",
    autor: "Warren Buffett",
    fonte: CARTA_BERKSHIRE,
    ano: 2001,
    original: "Predicting rain doesn't count; building arks does.",
    url: "https://www.berkshirehathaway.com/2001ar/2001letter.html",
  },
  {
    id: "buffett-1996-objetivo",
    texto:
      "Seu objetivo como investidor deve ser simplesmente comprar, a um preço racional, uma participação num negócio fácil de entender cujos lucros sejam quase certamente maiores daqui a cinco, dez e vinte anos.",
    autor: "Warren Buffett",
    fonte: CARTA_BERKSHIRE,
    ano: 1996,
    original:
      "Your goal as an investor should simply be to purchase, at a rational price, a part interest in an easily-understandable business whose earnings are virtually certain to be materially higher five, ten and twenty years from now.",
    url: `${CARTAS_BERKSHIRE}/1996.html`,
  },
  {
    id: "buffett-1996-dezanos",
    texto: "Se você não está disposto a ficar com uma ação por dez anos, nem pense em ficar com ela por dez minutos.",
    autor: "Warren Buffett",
    fonte: CARTA_BERKSHIRE,
    ano: 1996,
    original: "If you aren't willing to own a stock for ten years, don't even think about owning it for ten minutes.",
    url: `${CARTAS_BERKSHIRE}/1996.html`,
  },
  {
    id: "buffett-1985-reputacao",
    texto:
      "Quando uma gestão com fama de brilhante encara um negócio com fama de economia fundamentalmente ruim, é a fama do negócio que permanece intacta.",
    autor: "Warren Buffett",
    fonte: CARTA_BERKSHIRE,
    ano: 1985,
    original:
      "When a management with a reputation for brilliance tackles a business with a reputation for poor fundamental economics, it is the reputation of the business that remains intact.",
    url: `${CARTAS_BERKSHIRE}/1985.html`,
  },
  {
    id: "buffett-1992-valor",
    texto:
      "Em nossa opinião, as duas abordagens são unha e carne: o crescimento é sempre um componente do cálculo do valor, uma variável cuja importância pode ir de desprezível a enorme e cujo impacto pode ser negativo, além de positivo.",
    autor: "Warren Buffett",
    fonte: CARTA_BERKSHIRE,
    ano: 1992,
    original:
      "In our opinion, the two approaches are joined at the hip: Growth is always a component in the calculation of value, constituting a variable whose importance can range from negligible to enormous and whose impact can be negative as well as positive.",
    url: `${CARTAS_BERKSHIRE}/1992.html`,
  },
  {
    id: "buffett-1997-hamburguer",
    texto:
      "Se você pretende comer hambúrguer a vida inteira e não cria gado, deveria torcer por preços mais altos ou mais baixos para a carne?",
    autor: "Warren Buffett",
    fonte: CARTA_BERKSHIRE,
    ano: 1997,
    original:
      "If you plan to eat hamburgers throughout your life and are not a cattle producer, should you wish for higher or lower prices for beef?",
    url: `${CARTAS_BERKSHIRE}/1997.html`,
  },
  {
    id: "buffett-2013-testamento",
    texto:
      "Minha orientação ao administrador da herança não poderia ser mais simples: ponha 10% do dinheiro em títulos públicos de curto prazo e 90% num fundo de índice S&P 500 de custo muito baixo.",
    autor: "Warren Buffett",
    fonte: CARTA_BERKSHIRE,
    ano: 2013,
    original:
      "My advice to the trustee could not be more simple: Put 10% of the cash in short-term government bonds and 90% in a very low-cost S&P 500 index fund.",
    url: `${CARTAS_BERKSHIRE}/2013ltr.pdf`,
  },
  {
    id: "buffett-2008-preco-valor",
    texto: "Há muito tempo, Ben Graham me ensinou: preço é o que você paga; valor é o que você leva.",
    autor: "Warren Buffett",
    fonte: CARTA_BERKSHIRE,
    ano: 2008,
    original: "Long ago, Ben Graham taught me that “Price is what you pay; value is what you get.”",
    url: `${CARTAS_BERKSHIRE}/2008ltr.pdf`,
  },
  {
    id: "buffett-1977-avaliar",
    texto:
      "Selecionamos nossas ações negociáveis quase do mesmo jeito que avaliaríamos um negócio para comprá-lo por inteiro.",
    autor: "Warren Buffett",
    fonte: CARTA_BERKSHIRE,
    ano: 1977,
    original:
      "We select our marketable equity securities in much the same way we would evaluate a business for acquisition in its entirety.",
    url: `${CARTAS_BERKSHIRE}/1977.html`,
  },
  {
    id: "buffett-1994-risco-fazendo",
    texto: "O risco vem de não saber o que você está fazendo.",
    autor: "Warren Buffett",
    fonte: "Fala a estudantes da Columbia Business School, relatada no Omaha World-Herald",
    ano: 1994,
    original: "Risk comes from not knowing what you're doing.",
    url: "https://quoteinvestigator.com/2018/03/18/risk/",
  },
  {
    id: "buffett-2008-noticias",
    texto:
      "No longo prazo, as notícias do mercado de ações serão boas. No século 20, os Estados Unidos enfrentaram duas guerras mundiais e outros conflitos militares traumáticos e caros; a Depressão; uma dúzia de recessões e pânicos financeiros; choques do petróleo; uma epidemia de gripe; e a renúncia de um presidente desonrado. Mesmo assim, o Dow subiu de 66 para 11.497.",
    autor: "Warren Buffett",
    fonte: "Artigo “Buy American. I Am.” no The New York Times",
    ano: 2008,
    original:
      "Over the long term, the stock market news will be good. In the 20th century, the United States endured two world wars and other traumatic and expensive military conflicts; the Depression; a dozen or so recessions and financial panics; oil shocks; a flu epidemic; and the resignation of a disgraced president. Yet the Dow rose from 66 to 11,497.",
    url: "https://www.nytimes.com/2008/10/17/opinion/17buffett.html",
  },
  // ------------------------------------------------------ Charlie Munger
  {
    id: "munger-2005-inverta",
    texto: "Inverta, sempre inverta — como ensinava o matemático Jacobi.",
    autor: "Charlie Munger",
    fonte: "Poor Charlie's Almanack",
    ano: 2005,
    original: "Invert, always invert.",
    url: "https://archive.org/details/poor-charlies-almanack-the-wit-and-wisdom-of-charles-t.-munger-pdfdrive",
  },
  {
    id: "munger-2007-sabedoria",
    texto:
      "Adquirir sabedoria é um dever moral. E há um corolário muito importante: significa que você está preso a aprender pela vida inteira.",
    autor: "Charlie Munger",
    fonte: "Discurso de formatura na USC Law School",
    ano: 2007,
    original:
      "Wisdom acquisition is a moral duty. It's not something you do just to advance in life. Wisdom acquisition is a moral duty. And there's a corollary to that proposition which is very important. It means that you're hooked for lifetime learning.",
    url: MUNGER_USC_2007,
  },
  {
    id: "munger-2007-merecer",
    texto: "A forma mais segura de tentar conseguir o que você quer é tentar merecer o que você quer.",
    autor: "Charlie Munger",
    fonte: "Discurso de formatura na USC Law School",
    ano: 2007,
    original:
      "Well, luckily, I got at a very early age the idea that the safest way to try and get what you want is to try and deserve what you want.",
    url: MUNGER_USC_2007,
  },
  {
    id: "munger-2015-facil",
    texto: "Não é para ser fácil. Quem acha fácil é burro.",
    autor: "Charlie Munger",
    fonte: "Relatado por Howard Marks no memorando “It's Not Easy” aos clientes da Oaktree",
    ano: 2015,
    original: "It's not supposed to be easy. Anyone who finds it easy is stupid.",
    url: "https://www.oaktreecapital.com/docs/default-source/memos/2015-09-09-its-not-easy.pdf",
  },
  // ------------------------------------------------------ Benjamin Graham
  {
    id: "graham-1934-votacao",
    texto:
      "O mercado não é uma balança, em que o valor de cada papel é registrado por um mecanismo exato e impessoal. É, antes, uma máquina de votação, em que incontáveis pessoas registram escolhas que são em parte fruto da razão e em parte da emoção.",
    autor: "Benjamin Graham",
    fonte: "Security Analysis, com David Dodd",
    ano: 1934,
    original:
      "The market is not a weighing machine, on which the value of each issue is recorded by an exact and impersonal mechanism, in accordance with its specific qualities. Rather should we say that the market is a voting machine, whereon countless individuals register choices which are the product partly of reason and partly of emotion.",
    url: "https://quoteinvestigator.com/2020/01/09/market/",
  },
  {
    id: "graham-1949-inimigo",
    texto: "O principal problema do investidor — e até seu pior inimigo — provavelmente é ele mesmo.",
    autor: "Benjamin Graham",
    fonte: INVESTIDOR_INTELIGENTE,
    ano: 1949,
    original: "The investor's chief problem—and even his worst enemy—is likely to be himself.",
    url: GRAHAM_INVESTIDOR_INTELIGENTE,
  },
  {
    id: "graham-1949-margem",
    texto:
      "Desafiados a destilar o segredo do investimento sólido em três palavras, arriscamos o lema: margem de segurança.",
    autor: "Benjamin Graham",
    fonte: `${INVESTIDOR_INTELIGENTE}, capítulo 20`,
    ano: 1949,
    original:
      "Confronted with a like challenge to distill the secret of sound investment into three words, we venture the motto, MARGIN OF SAFETY.",
    url: GRAHAM_INVESTIDOR_INTELIGENTE,
  },
  {
    id: "graham-1949-oscilacoes",
    texto:
      "As oscilações de preço têm um único significado relevante para o verdadeiro investidor: dão a ele a oportunidade de comprar bem quando os preços caem muito e de vender bem quando sobem demais.",
    autor: "Benjamin Graham",
    fonte: `${INVESTIDOR_INTELIGENTE}, capítulo 8`,
    ano: 1949,
    original:
      "Basically, price fluctuations have only one significant meaning for the true investor. They provide him with an opportunity to buy wisely when prices fall sharply and to sell wisely when they advance a great deal.",
    url: GRAHAM_INVESTIDOR_INTELIGENTE,
  },
  {
    id: "graham-1949-multidao",
    texto:
      "Você não está certo nem errado porque a multidão discorda de você. Está certo porque seus dados e seu raciocínio estão certos.",
    autor: "Benjamin Graham",
    fonte: `${INVESTIDOR_INTELIGENTE}, capítulo 20`,
    ano: 1949,
    original:
      "You are neither right nor wrong because the crowd disagrees with you. You are right because your data and reasoning are right.",
    url: GRAHAM_INVESTIDOR_INTELIGENTE,
  },
  {
    id: "graham-1949-funcao-margem",
    texto: "A função da margem de segurança é, em essência, tornar desnecessária uma estimativa precisa do futuro.",
    autor: "Benjamin Graham",
    fonte: `${INVESTIDOR_INTELIGENTE}, capítulo 20`,
    ano: 1949,
    original:
      "The function of the margin of safety is, in essence, that of rendering unnecessary an accurate estimate of the future.",
    url: GRAHAM_INVESTIDOR_INTELIGENTE,
  },
  {
    id: "graham-1949-preco-pago",
    texto:
      "A margem de segurança depende sempre do preço pago. Será grande a um preço, pequena a um preço mais alto, e inexistente a um preço ainda mais alto.",
    autor: "Benjamin Graham",
    fonte: `${INVESTIDOR_INTELIGENTE}, capítulo 20`,
    ano: 1949,
    original:
      "The margin of safety is always dependent on the price paid. It will be large at one price, small at some higher price, nonexistent at some still higher price.",
    url: GRAHAM_INVESTIDOR_INTELIGENTE,
  },
  {
    id: "zweig-2003-realista",
    texto: "O investidor inteligente é um realista que vende para otimistas e compra de pessimistas.",
    autor: "Jason Zweig",
    fonte: `Comentários à edição revista de ${INVESTIDOR_INTELIGENTE}, de Benjamin Graham`,
    ano: 2003,
    original: "The intelligent investor is a realist who sells to optimists and buys from pessimists.",
    url: "https://archive.org/details/the-intelligent-investor-benjamin-graham_202508",
  },
  // ------------------------------------------------------ Peter Lynch
  {
    id: "lynch-1989-poker",
    texto: "Investir sem pesquisar é como jogar pôquer sem nunca olhar as cartas.",
    autor: "Peter Lynch",
    fonte: "One Up on Wall Street",
    ano: 1989,
    original: "Investing without research is like playing stud poker and never looking at the cards.",
    url: LYNCH_UM_PASSO_A_FRENTE,
  },
  {
    id: "lynch-1997-pedras",
    texto: "Quem vira mais pedras vence o jogo. Essa sempre foi a minha filosofia.",
    autor: "Peter Lynch",
    fonte: "Entrevista ao programa Frontline (PBS), “Betting on the Market”",
    ano: 1997,
    original: "The person that turns over the most rocks wins the game. And that's always been my philosophy.",
    url: "https://www.pbs.org/wgbh/pages/frontline/shows/betting/pros/lynch.html",
  },
  // ------------------------------------------------------ John C. Bogle
  {
    id: "bogle-2012-tempo",
    texto: "O tempo é seu amigo; o impulso é seu inimigo.",
    autor: "John C. Bogle",
    fonte: "The Clash of the Cultures: Investment vs. Speculation, capítulo 9 (Regra 2)",
    ano: 2012,
    original: "Time Is Your Friend, Impulse Is Your Enemy",
    url: "https://johncbogle.com/wordpress/wp-content/uploads/2013/05/c09.pdf",
  },
  // ------------------------------------------------------ Philip Fisher
  // ------------------------------------------------------ Howard Marks
  {
    id: "marks-2001-preparar",
    texto: "Você não consegue prever. Mas consegue se preparar.",
    autor: "Howard Marks",
    fonte: "Memorando “You Can't Predict. You Can Prepare.” aos clientes da Oaktree",
    ano: 2001,
    original: "You can't predict. You can prepare.",
    url: "https://www.oaktreecapital.com/docs/default-source/memos/2001-11-20-you-cant-predict-you-can-prepare.pdf",
  },
  {
    id: "marks-2011-preco",
    texto: "Risco alto, em outras palavras, vem principalmente com preços altos.",
    autor: "Howard Marks",
    fonte: "The Most Important Thing",
    ano: 2011,
    original: "High risk, in other words, comes primarily with high prices.",
    url: "https://archive.org/details/howard-marks-the-most-important-thing-uncommon",
  },
  {
    id: "marks-2011-comprar-bem",
    texto: "O sucesso no investimento não vem de “comprar coisas boas”, e sim de “comprar bem”.",
    autor: "Howard Marks",
    fonte: "The Most Important Thing",
    ano: 2011,
    original: "Investment success doesn't come from “buying good things,” but rather from “buying things well.”",
    url: "https://archive.org/details/howard-marks-the-most-important-thing-uncommon",
  },
  {
    id: "marks-2011-onde-estamos",
    texto: "Talvez nunca saibamos para onde vamos, mas é melhor termos uma boa ideia de onde estamos.",
    autor: "Howard Marks",
    fonte: "The Most Important Thing",
    ano: 2011,
    original: "We may never know where we're going, but we'd better have a good idea where we are.",
    url: "https://archive.org/details/howard-marks-the-most-important-thing-uncommon",
  },
  // ------------------------------------------------------ Seth Klarman
];
