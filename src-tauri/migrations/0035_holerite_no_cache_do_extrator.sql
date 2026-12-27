-- Líquido e mês de referência do holerite mensal ( item 5b): o extrator (schema 10)
-- já os lê, mas o cache `valores_extraidos` os descartava e a Caixa de entrada não tinha o que mostrar.
-- Só holerite da subpasta «Contracheques de Pagamento» preenche; as demais leituras ficam NULL.
ALTER TABLE valores_extraidos ADD COLUMN liquido_centavos INTEGER
    CHECK (liquido_centavos IS NULL OR (typeof(liquido_centavos) = 'integer' AND liquido_centavos > 0));
ALTER TABLE valores_extraidos ADD COLUMN mes_referencia TEXT
    CHECK (mes_referencia IS NULL OR (mes_referencia GLOB '[0-9][0-9]' AND mes_referencia BETWEEN '01' AND '12'));
ALTER TABLE valores_extraidos ADD COLUMN ano_referencia TEXT
    CHECK (ano_referencia IS NULL OR ano_referencia GLOB '[0-9][0-9][0-9][0-9]');
