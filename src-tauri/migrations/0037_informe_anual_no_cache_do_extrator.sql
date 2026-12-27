-- Meses do informe anual de rendimentos ( item 6): o extrator (schema 11) lê até 12 meses do
-- informe da pasta «Comprovantes de Rendimento Anual» e o cache `valores_extraidos` os guarda como JSON
-- ([{mesReferencia, anoReferencia, liquidoCentavos}]). NULL = arquivo que não é informe ou ainda não lido;
-- '[]' = informe lido sem nenhum mês legível. Valor de renda: só fixture sintética em teste.
ALTER TABLE valores_extraidos ADD COLUMN meses_informe TEXT
    CHECK (meses_informe IS NULL OR json_valid(meses_informe));
