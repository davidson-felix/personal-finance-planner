-- 0029_cotacao_atual_por_moeda.sql
-- Recria portfolio_cotacao_atual com chave primária composta (ticker, moeda),
-- permitindo que ativos com o mesmo código em moedas diferentes (ex.: BRL e USD)
-- guardem cada um sua cotação operacional sem sobrescrita.

DROP VIEW IF EXISTS vw_carteira_posicao_atual;

CREATE TABLE portfolio_cotacao_atual_nova (
    ticker TEXT NOT NULL,
    preco_centavos INTEGER NOT NULL CHECK (typeof(preco_centavos) = 'integer' AND preco_centavos > 0),
    moeda TEXT NOT NULL CHECK (moeda IN ('BRL','USD')),
    data_hora_consulta TEXT NOT NULL,
    fonte_nome TEXT NOT NULL,
    fonte_url TEXT NOT NULL,
    PRIMARY KEY (ticker, moeda)
);

INSERT INTO portfolio_cotacao_atual_nova (ticker, preco_centavos, moeda, data_hora_consulta, fonte_nome, fonte_url)
    SELECT ticker, preco_centavos, moeda, data_hora_consulta, fonte_nome, fonte_url
    FROM portfolio_cotacao_atual;

DROP TABLE portfolio_cotacao_atual;

ALTER TABLE portfolio_cotacao_atual_nova RENAME TO portfolio_cotacao_atual;

-- Recria vw_carteira_posicao_atual com a definição de 0012_carteira_analitico.sql
CREATE VIEW vw_carteira_posicao_atual AS
WITH ptax AS (
    SELECT taxa_micros, data_hora, fonte_nome, fonte_url FROM taxas_cambio
    WHERE moeda_origem = 'USD' AND moeda_destino = 'BRL'
    ORDER BY data_hora DESC, id DESC LIMIT 1
),
base AS (
    SELECT
        a.id AS ativo_id, a.tipo, d.classe, a.ticker, a.ticker_global, a.moeda,
        a.quantidade_micros, a.preco_medio_centavos,
        a.preco_medio_centavos * a.quantidade_micros / 1000000 AS custo_centavos,
        c.preco_centavos AS preco_atual_centavos,
        c.preco_centavos * a.quantidade_micros / 1000000 AS valor_atual_centavos,
        c.data_hora_consulta AS cotacao_em, c.fonte_nome AS cotacao_fonte, c.fonte_url AS cotacao_url,
        CASE WHEN a.moeda = 'USD' THEN p.taxa_micros END AS cambio_micros,
        CASE WHEN a.moeda = 'USD' THEN p.data_hora END AS cambio_em,
        CASE WHEN a.moeda = 'USD' THEN p.fonte_nome END AS cambio_fonte,
        a.criado_em, a.atualizado_em
    FROM portfolio_ativos a
    LEFT JOIN vw_dim_tipo_ativo d ON d.tipo = a.tipo
    LEFT JOIN portfolio_cotacao_atual c ON c.ticker = a.ticker AND c.moeda = a.moeda
    LEFT JOIN ptax p ON 1 = 1
),
brl AS (
    SELECT base.*,
        CASE moeda WHEN 'BRL' THEN custo_centavos ELSE custo_centavos * cambio_micros / 1000000 END
            AS custo_brl_centavos,
        CASE moeda WHEN 'BRL' THEN valor_atual_centavos ELSE valor_atual_centavos * cambio_micros / 1000000 END
            AS valor_atual_brl_centavos
    FROM base
)
SELECT brl.*, valor_atual_brl_centavos - custo_brl_centavos AS resultado_brl_centavos,
       strftime('%Y-%m-%dT%H:%M:%fZ','now') AS materializado_em
FROM brl;
