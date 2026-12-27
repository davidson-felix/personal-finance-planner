-- Orçamento só guarda centavos inteiros e não negativos, garantido pelo
-- próprio banco. A receita mensal prevista morava em `app_config` como TEXT
-- ('565000'); passa para uma tabela de uma linha com INTEGER de verdade.
-- `typeof(...) = 'integer'` recusa REAL: a afinidade INTEGER da coluna
-- sozinha aceitaria 1.5 e guardaria float.

CREATE TABLE orcamento_metas_nova (
    categoria TEXT PRIMARY KEY,
    valor_centavos INTEGER NOT NULL CHECK (typeof(valor_centavos) = 'integer' AND valor_centavos >= 0)
);
-- A interface nunca aceitou meta negativa; se existir alguma, não é meta.
INSERT INTO orcamento_metas_nova (categoria, valor_centavos)
    SELECT categoria, CAST(round(valor_centavos) AS INTEGER) FROM orcamento_metas WHERE valor_centavos >= 0;
DROP TABLE orcamento_metas;
ALTER TABLE orcamento_metas_nova RENAME TO orcamento_metas;

CREATE TABLE orcamento_receita (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    valor_centavos INTEGER NOT NULL CHECK (typeof(valor_centavos) = 'integer' AND valor_centavos >= 0)
);
-- Só texto feito apenas de dígitos vira número; lixo é descartado, como o
-- `parse::<i64>().ok()` antigo já fazia na leitura.
INSERT INTO orcamento_receita (id, valor_centavos)
    SELECT 1, CAST(valor AS INTEGER) FROM app_config
    WHERE chave = 'receita_mensal_prevista' AND valor <> '' AND valor NOT GLOB '*[^0-9]*';
DELETE FROM app_config WHERE chave = 'receita_mensal_prevista';
