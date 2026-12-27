/**
 * Base da frase do dia, parte 2: economia, comportamento, dinheiro no dia a
 * dia e gestores/especuladores. Mesma regra da parte 1 (`frasesValor.ts`):
 * trecho original conferido em 23/09/2026 e fonte primária quando pública.
 */
import type { FraseInvestidor } from "./frasesInvestidor";

// Texto integral de domínio público (Projeto Gutenberg), conferido em 05/11/2026.
const LEFEVRE_GUTENBERG = "https://www.gutenberg.org/cache/epub/60979/pg60979-images.html";

export const FRASES_MERCADO: FraseInvestidor[] = [
  // ------------------------------------------------------ Economia e comportamento
  {
    id: "keynes-1936-concurso",
    texto:
      "O investimento profissional lembra os concursos de jornal em que é preciso escolher os seis rostos mais bonitos entre cem fotografias: cada um escolhe não os que acha mais bonitos, mas os que imagina que vão agradar aos outros concorrentes.",
    autor: "John Maynard Keynes",
    fonte: "Teoria Geral do Emprego, do Juro e da Moeda, capítulo 12",
    ano: 1936,
    original:
      "Professional investment may be likened to those newspaper competitions in which the competitors have to pick out the six prettiest faces from a hundred photographs, the prize being awarded to the competitor whose choice most nearly corresponds to the average preferences of the competitors as a whole.",
    url: "https://www.marxists.org/reference/subject/economics/keynes/general-theory/ch12.htm",
  },
  {
    id: "kahneman-2011-confianca",
    texto:
      "A confiança que as pessoas têm em suas crenças depende sobretudo da qualidade da história que conseguem contar sobre o que veem, mesmo que vejam pouco.",
    autor: "Daniel Kahneman",
    fonte: "Rápido e Devagar: Duas Formas de Pensar",
    ano: 2011,
    original:
      "The confidence that individuals have in their beliefs depends mostly on the quality of the story they can tell about what they see, even if they see little.",
    url: "https://archive.org/details/daniel-kahneman-thinking-fast-and-slow_202605",
  },
  {
    id: "smith-1776-mao-invisivel",
    texto:
      "Ele visa apenas o próprio ganho e, nisso, como em tantos outros casos, é levado por uma mão invisível a promover um fim que não fazia parte de sua intenção.",
    autor: "Adam Smith",
    fonte: "A Riqueza das Nações, livro IV, capítulo 2",
    ano: 1776,
    original:
      "He intends only his own gain, and he is in this, as in many other cases, led by an invisible hand to promote an end which was no part of his intention.",
    url: "https://oll.libertyfund.org/quotes/adam-smith-on-the-natural-ordering-tendency-of-free-markets-or-what-he-called-the-invisible-hand-1776",
  },
  {
    id: "franklin-1758-centavo",
    texto: "Cuidado com as pequenas despesas: um pequeno furo afunda um grande navio.",
    autor: "Benjamin Franklin",
    fonte: "The Way to Wealth",
    ano: 1758,
    original: "Beware of little expenses; a small leak will sink a great ship.",
    url: "https://monadnock.net/franklin/wealth.html",
  },
  {
    id: "taleb-2001-sorte",
    texto:
      "Este livro trata da sorte disfarçada e percebida como não sorte — isto é, como habilidade — e, de modo mais geral, do acaso disfarçado e percebido como determinismo.",
    autor: "Nassim Nicholas Taleb",
    fonte: "Iludido pelo Acaso",
    ano: 2001,
    original:
      "This book is about luck disguised and perceived as nonluck (that is, skills) and, more generally, randomness disguised and perceived as non-randomness (that is, determinism).",
    url: "https://archive.org/details/5FooledByRandomnessNassimTaleb",
  },
  {
    id: "taleb-2007-cisne",
    texto:
      "Antes da descoberta da Austrália, as pessoas do Velho Mundo estavam convencidas de que todos os cisnes eram brancos. Uma única observação invalidou uma afirmação geral derivada de milênios de avistamentos de milhões de cisnes brancos.",
    autor: "Nassim Nicholas Taleb",
    fonte: "A Lógica do Cisne Negro, prólogo",
    ano: 2007,
    original:
      "Before the discovery of Australia, people in the Old World were convinced that all swans were white, an unassailable belief as it seemed completely confirmed by empirical evidence. And then a black swan was sighted. One single observation invalidated a general statement derived from millennia of confirmatory sightings of millions of white swans.",
    url: "https://mathshistory.st-andrews.ac.uk/Extras/Taleb_black_swan/",
  },
  {
    id: "taleb-2007-historia",
    texto: "A história é opaca. Você vê o que sai, não o roteiro que produz os acontecimentos.",
    autor: "Nassim Nicholas Taleb",
    fonte: "A Lógica do Cisne Negro, capítulo 1",
    ano: 2007,
    original: "History is opaque. You see what comes out, not the script that produces events, the generator of history.",
    url: "https://archive.org/details/the-black-swan-the-impact-of-the-highly-improbable-nassim-nicholas-taleb",
  },
  {
    id: "duke-2018-sorte",
    texto:
      "Existem exatamente duas coisas que determinam como a nossa vida se desenrola: a qualidade das nossas decisões e a sorte. Aprender a diferença entre as duas é do que se trata pensar em apostas.",
    autor: "Annie Duke",
    fonte: "Thinking in Bets",
    ano: 2018,
    original:
      "There are exactly two things that determine how our lives turn out: the quality of our decisions and luck. Learning to recognize the difference between the two is what thinking in bets is all about.",
    url: "https://archive.org/details/thinking-in-bets-making-smarter-decision",
  },
  // ------------------------------------------------------ Dinheiro no dia a dia
  {
    id: "housel-2020-riqueza",
    texto:
      "Riqueza é o que você não vê. Riqueza são os carros bonitos não comprados, os diamantes não adquiridos, os relógios não usados. Riqueza são ativos financeiros que ainda não foram convertidos nas coisas que você vê.",
    autor: "Morgan Housel",
    fonte: "A Psicologia Financeira",
    ano: 2020,
    original:
      "But the truth is that wealth is what you don't see. Wealth is the nice cars not purchased. The diamonds not bought. The watches not worn, the clothes forgone and the first-class upgrade declined. Wealth is financial assets that haven't yet been converted into the stuff you see.",
    url: "https://archive.org/details/the-Psychology-of-money_full",
  },
  {
    id: "housel-2020-carvalho",
    texto:
      "É como plantar carvalhos: um ano de crescimento nunca mostra muito progresso, 10 anos podem fazer uma diferença significativa e 50 anos podem criar algo absolutamente extraordinário.",
    autor: "Morgan Housel",
    fonte: "A Psicologia Financeira",
    ano: 2020,
    original:
      "It's like planting oak trees: A year of growth will never show much progress, 10 years can make a meaningful difference, and 50 years can create something absolutely extraordinary.",
    url: "https://archive.org/details/the-Psychology-of-money_full",
  },
  {
    id: "kiyosaki-1997-dinheiro-trabalha",
    texto: "Os pobres e a classe média trabalham por dinheiro. Os ricos fazem o dinheiro trabalhar para eles.",
    autor: "Robert Kiyosaki",
    fonte: "Pai Rico, Pai Pobre",
    ano: 1997,
    original: "The poor and the middle class work for money. The rich have money work for them.",
    url: "https://archive.org/details/epdf.pub_rich-dad-poor-dad",
  },
  {
    id: "naval-2020-riqueza-dormindo",
    texto:
      "Busque riqueza, não dinheiro ou status. Riqueza é ter ativos que rendem enquanto você dorme. Dinheiro é como transferimos tempo e riqueza. Status é o seu lugar na hierarquia social.",
    autor: "Naval Ravikant",
    fonte: "The Almanack of Naval Ravikant, compilado por Eric Jorgenson",
    ano: 2020,
    original:
      "Seek wealth, not money or status. Wealth is having assets that earn while you sleep. Money is how we transfer time and wealth. Status is your place in the social hierarchy.",
    url: "https://www.navalmanack.com/",
  },
  {
    id: "dalio-2017-dor",
    texto: "Dor + Reflexão = Progresso.",
    autor: "Ray Dalio",
    fonte: "Princípios",
    ano: 2017,
    original: "Pain + Reflection = Progress",
    url: "https://www.principles.com/principles/4a903526-2db6-4a0a-9b71-889868f0f475/",
  },
  {
    id: "thiel-2014-monopolio-competicao",
    texto:
      "Todas as empresas felizes são diferentes: cada uma conquista um monopólio ao resolver um problema único. Todas as empresas fracassadas são iguais: falharam em escapar da competição.",
    autor: "Peter Thiel",
    fonte: "Zero to One",
    ano: 2014,
    original:
      "All happy companies are different: each one earns a monopoly by solving a unique problem. All failed companies are the same: they failed to escape competition.",
    url: "https://archive.org/details/peter-thiel-zero-to-one-libgen.li",
  },
  // ------------------------------------------------------ Gestores e especuladores
  {
    id: "lefevre-1923-espera",
    texto: "Nunca foi o meu raciocínio que me fez ganhar muito dinheiro. Foi sempre ficar sentado. Entendeu? Ficar firme, sentado!",
    autor: "Jesse Livermore",
    fonte: "Reminiscências de um Especulador Financeiro, de Edwin Lefèvre",
    ano: 1923,
    original: "It never was my thinking that made the big money for me. It was always my sitting. Got that? My sitting tight!",
    url: LEFEVRE_GUTENBERG,
  },
  {
    id: "lefevre-1923-caro",
    texto: "As ações nunca estão altas demais para você começar a comprar, nem baixas demais para começar a vender.",
    autor: "Jesse Livermore",
    fonte: "Reminiscências de um Especulador Financeiro, de Edwin Lefèvre",
    ano: 1923,
    original: "Remember that stocks are never too high for you to begin buying or too low to begin selling.",
    url: LEFEVRE_GUTENBERG,
  },
  {
    id: "lefevre-1923-novo",
    texto: "Outra lição que aprendi cedo é que não há nada de novo em Wall Street. … O que acontece hoje no mercado de ações já aconteceu antes e vai acontecer de novo.",
    autor: "Jesse Livermore",
    fonte: "Reminiscências de um Especulador Financeiro, de Edwin Lefèvre",
    ano: 1923,
    original:
      "Another lesson I learned early is that there is nothing new in Wall Street. … Whatever happens in the stock market to-day has happened before and will happen again.",
    url: LEFEVRE_GUTENBERG,
  },
  {
    id: "oneil-1988-perder-pouco",
    texto:
      "Todo o segredo para ganhar muito na bolsa não é acertar sempre, mas perder o mínimo possível quando você erra.",
    autor: "William J. O'Neil",
    fonte: "How to Make Money in Stocks",
    ano: 1988,
    original:
      "The whole secret to winning big in the stock market is not to be right all the time, but to lose the least amount possible when you're wrong.",
    url: "https://archive.org/details/how-to-make-money-in-stocks-william-j-o-neil-4-edition",
  },
  {
    id: "rogers-1989-dinheiro-no-canto",
    texto:
      "Eu só espero até haver dinheiro largado no canto, e tudo que preciso fazer é ir até lá e pegá-lo. Não faço nada enquanto isso.",
    autor: "Jim Rogers",
    fonte: "Market Wizards, de Jack D. Schwager",
    ano: 1989,
    original:
      "I just wait until there is money lying in the corner, and all I have to do is go over there and pick it up. I do nothing in the meantime.",
    url: "https://archive.org/details/the-market-wizards-intervies-with-top-traders-by-jack-schwager-1986-1_202412",
  },
  {
    id: "seykota-1989-todo-mundo-ganha",
    texto: "Ganhando ou perdendo, todo mundo consegue o que quer do mercado.",
    autor: "Ed Seykota",
    fonte: "Market Wizards, de Jack D. Schwager",
    ano: 1989,
    original: "Win or lose, everybody gets what they want out of the market.",
    url: "https://archive.org/details/the-market-wizards-intervies-with-top-traders-by-jack-schwager-1986-1_202412",
  },
  {
    id: "templeton-1993-multidao",
    texto:
      "É extremamente difícil ir contra a multidão: comprar quando todos estão vendendo ou já venderam, comprar quando tudo parece mais sombrio.",
    autor: "John Templeton",
    fonte: "Artigo “16 Rules for Investment Success”, revista World Monitor",
    ano: 1993,
    original:
      "It is extremely difficult to go against the crowd—to buy when everyone else is selling or has sold, to buy when things look darkest.",
    url: "https://www.franklintempleton.com/forms-literature/download/TL-R16",
  },
  {
    id: "pabrai-2007-cara-coroa",
    texto: "Cara, eu ganho; coroa, não perco muito!",
    autor: "Mohnish Pabrai",
    fonte: "The Dhandho Investor",
    ano: 2007,
    original: "Heads, I win; tails, I don't lose much!",
    url: "https://archive.org/details/the-dhandho-investor_202406",
  },
];
