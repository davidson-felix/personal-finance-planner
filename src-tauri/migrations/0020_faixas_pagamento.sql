-- Faixas de pagamento e data de pagamento de comprovante (extrator schema 5).
-- Uma linha de `valores_extraidos` por arquivo, então as faixas moram na
-- própria linha como JSON (já em centavos, formato camelCase da UI:
-- [{ate, valorCentavos, tipo, regra?}]) em vez de numa tabela filha — mesmo
-- padrão das colunas planas de desconto. As colunas antigas
-- (vencimento, desconto_valor_centavos, desconto_ate) continuam gravadas,
-- derivadas das faixas pelo extrator, por compatibilidade.
ALTER TABLE valores_extraidos
    ADD COLUMN faixas_json TEXT CHECK (faixas_json IS NULL OR json_valid(faixas_json));
-- 'aaaa-mm-dd'; só comprovante (nome com pago/paga/comprovante...).
ALTER TABLE valores_extraidos ADD COLUMN data_pagamento TEXT;
