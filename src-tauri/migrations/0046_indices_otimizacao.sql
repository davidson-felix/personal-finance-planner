-- Índice parcial para acelerar a leitura anual de decomposição de holerites (contracheque_do_ano).
CREATE INDEX IF NOT EXISTS idx_valores_extraidos_contracheque_ano
    ON valores_extraidos(ano_referencia, mes_referencia, liquido_centavos)
    WHERE decomposicao_json IS NOT NULL
      AND mes_referencia IS NOT NULL
      AND liquido_centavos IS NOT NULL;
