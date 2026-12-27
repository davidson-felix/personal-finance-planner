-- Taxas de referência do Banco Central (SGS) usadas na comparação de Juros
-- Compostos: CDI (4389), poupança (195) e Selic meta (432, só conferência
-- da regra da poupança). A tela lê o cache `taxas_referencia_v1.json`
-- (validade de 6 h); aqui fica a proveniência de cada valor oficial lido,
-- append-only, no mesmo padrão de `conversor_cotacoes` (0014).
-- .
--
-- Unidade: `valor_micro_pct` = milionésimos de ponto percentual (1e-6 %).
-- 13,65% = 13.650.000; 0,6654% = 665.400. Pontos-base (1e-2 %) não bastam
-- para a poupança, publicada com 4 casas; 6 casas cobrem as três séries
-- sem arredondar — valor com mais casas é recusado no Rust, não cortado.

CREATE TABLE taxas_referencia (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    serie TEXT NOT NULL CHECK (serie IN ('cdi', 'poupanca', 'selic_meta')),
    codigo_sgs INTEGER NOT NULL CHECK (typeof(codigo_sgs) = 'integer' AND codigo_sgs > 0),
    data_referencia TEXT NOT NULL
        -- `IS`, não `=`: date() de data impossível dá NULL, e CHECK com NULL passaria.
        CHECK (data_referencia GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]'
               AND date(data_referencia) IS data_referencia),
    valor_micro_pct INTEGER NOT NULL
        CHECK (typeof(valor_micro_pct) = 'integer' AND valor_micro_pct >= 0),
    -- URL exata consultada (série, formato e janela de datas).
    fonte_url TEXT NOT NULL CHECK (fonte_url GLOB 'https://api.bcb.gov.br/*'),
    obtido_em TEXT NOT NULL
        CHECK (obtido_em GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]T[0-2][0-9]:[0-5][0-9]:[0-5][0-9]*Z'),
    UNIQUE (codigo_sgs, data_referencia)
);
CREATE INDEX idx_taxas_referencia_serie_data ON taxas_referencia(serie, data_referencia);

CREATE TRIGGER trg_taxas_referencia_sem_update
BEFORE UPDATE ON taxas_referencia
BEGIN
    SELECT RAISE(ABORT, 'taxas_referencia é append-only');
END;

CREATE TRIGGER trg_taxas_referencia_sem_delete
BEFORE DELETE ON taxas_referencia
BEGIN
    SELECT RAISE(ABORT, 'taxas_referencia é append-only');
END;

-- Uma linha por série e data de referência, com a unidade legível e a
-- primeira leitura gravada (a chave única já impede a segunda).
-- `periodicidade`: CDI e Selic são taxas ao ano; a poupança, do mês
-- (rentabilidade de um aniversário ao seguinte).
CREATE VIEW vw_taxas_referencia AS
SELECT
    serie,
    codigo_sgs,
    data_referencia,
    substr(data_referencia, 1, 7) || '-01' AS competencia,
    CASE serie WHEN 'poupanca' THEN 'ao_mes' ELSE 'ao_ano' END AS periodicidade,
    valor_micro_pct,
    -- Texto com 6 casas para conferência (0,6654% → '0.665400'), sem float.
    (valor_micro_pct / 1000000) || '.' || substr('000000' || (valor_micro_pct % 1000000), -6) AS valor_pct_texto,
    fonte_url,
    obtido_em
FROM taxas_referencia;
