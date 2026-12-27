/** As seis calculadoras, na ordem da Mesa. `id` é o valor de `?aba=`; `rotuloCurto` é o nome no rail; `pergunta` é o título do cartão e da calculadora aberta. */
export const ABAS = [
  { id: "juros-compostos", rotuloCurto: "Juros Compostos", pergunta: "Quanto meu dinheiro vira?" },
  { id: "sac-price", rotuloCurto: "SAC × Price", pergunta: "Qual financiamento sai mais barato?" },
  { id: "amortizar-investir", rotuloCurto: "Amortizar × Investir", pergunta: "Pago a dívida ou invisto?" },
  { id: "idade-do-milhao", rotuloCurto: "Idade do Milhão", pergunta: "Com que idade chego na meta?" },
  { id: "independencia-financeira", rotuloCurto: "Independência", pergunta: "Quando posso parar de trabalhar?" },
  { id: "conversor", rotuloCurto: "Conversor", pergunta: "Quanto vale em outra moeda?" },
] as const;

export type IdAba = (typeof ABAS)[number]["id"];

/** `null` = sem `?aba=` ou valor desconhecido: abre a Mesa. */
export function abaValida(valor: string | null): IdAba | null {
  return ABAS.find((a) => a.id === valor)?.id ?? null;
}
