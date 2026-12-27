-- Bruto, descontos por categoria e rubricas do contracheque de pagamento no cache do extrator (schema 15): o extrator já os
-- lê, mas o cache `valores_extraidos` os descartava. Um JSON só, como `meses_informe`: objeto com
-- brutoCentavos, descontosCentavos, saudeCentavos, emprestimoCentavos, previdenciaCentavos, impostoCentavos e rubricas.
-- NULL = não é contracheque, não foi lido ou o schema é anterior ao 15 (a Caixa relê o arquivo). Valor sensível: só banco e tela.
ALTER TABLE valores_extraidos ADD COLUMN decomposicao_json TEXT
    CHECK (decomposicao_json IS NULL OR json_valid(decomposicao_json));
