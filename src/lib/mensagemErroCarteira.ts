/**
 * Tradução das mensagens de erro do backend (Rust) da Carteira para português claro.
 */
const ERROS_CONHECIDOS: Record<string, string> = {
  // ativos.rs
  "ticker ausente": "Digite ou escolha o ativo.",
  "ticker longo demais": "Código do ativo longo demais. Confira o código digitado.",
  "ticker com caractere inválido": "Código do ativo com caractere inválido. Use apenas letras e números.",
  "tipo de ativo inválido": "Tipo de ativo inválido. Escolha um tipo da lista.",
  "moeda inválida": "Moeda inválida. Escolha uma moeda suportada.",
  "moeda não combina com o tipo": "Esse tipo de ativo usa outra moeda. Escolha o tipo de novo.",
  "quantidade precisa ser maior que zero": "A quantidade precisa ser maior que zero.",
  "quantidade acima do limite": "Valor acima do limite. Confira os zeros.",
  "preço médio não pode ser negativo": "O preço médio não pode ser negativo. Use 0 se não souber.",
  "preço médio acima do limite": "Valor acima do limite. Confira os zeros.",
  "ativo não encontrado": "Esse ativo já foi removido. Feche e atualize a tela.",
  "o ativo não está removido": "Esse ativo não está removido. Atualize a tela.",
  "já existe um ativo com esse ticker": "Já existe um ativo com esse código. Confira a carteira.",
  "o ativo está vinculado à b3": "Esse ativo está ligado à B3. Para corrigir, importe a planilha da B3 de novo.",
  "a posição foi zerada por uma venda; desfaça a venda": "A posição foi zerada por uma venda. Desfaça a venda.",
  // vendas.rs
  "preço de venda não pode ser negativo": "O preço de venda não pode ser negativo. Use 0 se não souber.",
  "preço de venda acima do limite": "Valor acima do limite. Confira os zeros.",
  "quantidade vendida maior que a posição": "A quantidade vendida é maior que a posição. Diminua e tente de novo.",
  "data da venda inválida": "A data da venda não é válida. Confira o dia e a hora.",
  "venda não encontrada": "Venda não encontrada. Atualize a tela.",
  "venda já foi desfeita": "Essa venda já foi desfeita. Atualize a tela.",
  "não é a última venda não desfeita": "Só é possível desfazer a última venda do ativo. Desfaça as vendas mais recentes primeiro.",
  "posição mudou depois da venda": "A posição mudou depois da venda. Ajuste a quantidade na edição do ativo.",
  // metas.rs
  "informe uma meta para cada classe": "Informe uma meta para cada classe. Preencha todos os campos.",
  "cada meta precisa ficar entre 0% e 100%": "Cada meta precisa ficar entre 0% e 100%.",
  "as metas precisam somar 100%": "As metas precisam somar 100%. Ajuste os percentuais.",
};

export function traduzirErroCarteira(erro: string): string | null {
  const chave = erro.trim().toLowerCase();
  return ERROS_CONHECIDOS[chave] ?? null;
}

export function mensagemErroCarteira(erro: string): string {
  return traduzirErroCarteira(erro) ?? "Não foi possível salvar. Tente de novo.";
}
