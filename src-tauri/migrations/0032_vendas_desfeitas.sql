-- 0032_vendas_desfeitas.sql
-- Tabela de inclusão para vendas desfeitas e recriação da view de vendas
-- ignorando as vendas desfeitas. A venda original continua gravada e imutável.

CREATE TABLE portfolio_vendas_desfeitas (
    venda_id INTEGER PRIMARY KEY REFERENCES portfolio_vendas(id),
    desfeita_em TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TRIGGER trg_portfolio_vendas_desfeitas_sem_update
BEFORE UPDATE ON portfolio_vendas_desfeitas
BEGIN
    SELECT RAISE(ABORT, 'portfolio_vendas_desfeitas é append-only');
END;

CREATE TRIGGER trg_portfolio_vendas_desfeitas_sem_delete
BEFORE DELETE ON portfolio_vendas_desfeitas
BEGIN
    SELECT RAISE(ABORT, 'portfolio_vendas_desfeitas é append-only');
END;

-- Recria vw_carteira_vendas ignorando as vendas desfeitas.
DROP VIEW IF EXISTS vw_carteira_vendas;

CREATE VIEW vw_carteira_vendas AS
WITH brl AS (
    SELECT v.*, d.classe,
        CASE v.moeda WHEN 'BRL' THEN v.valor_venda_centavos
            ELSE v.valor_venda_centavos * v.cambio_micros / 1000000 END AS valor_venda_brl_centavos,
        CASE v.moeda WHEN 'BRL' THEN v.custo_baixado_centavos
            ELSE v.custo_baixado_centavos * v.cambio_micros / 1000000 END AS custo_baixado_brl_centavos
    FROM portfolio_vendas v
    LEFT JOIN vw_dim_tipo_ativo d ON d.tipo = v.tipo
    WHERE NOT EXISTS (SELECT 1 FROM portfolio_vendas_desfeitas d WHERE d.venda_id = v.id)
)
SELECT
    id AS venda_id,
    substr(vendido_em, 1, 7) || '-01' AS competencia,
    CAST(substr(vendido_em, 1, 4) AS INTEGER) AS ano,
    CAST(substr(vendido_em, 6, 2) AS INTEGER) AS mes,
    ativo_id, tipo, classe, ticker, moeda,
    quantidade_micros, preco_venda_centavos, preco_medio_centavos,
    valor_venda_centavos, custo_baixado_centavos,
    valor_venda_centavos - custo_baixado_centavos AS resultado_realizado_centavos,
    cambio_micros, cambio_em,
    valor_venda_brl_centavos, custo_baixado_brl_centavos,
    valor_venda_brl_centavos - custo_baixado_brl_centavos AS resultado_realizado_brl_centavos,
    zerou_posicao, vendido_em
FROM brl;

-- Preserva ticker_global no log append-only de portfolio_ativos para restauração.
ALTER TABLE portfolio_ativos_log ADD COLUMN ticker_global TEXT;

DROP TRIGGER IF EXISTS trg_portfolio_ativos_log_ins;
CREATE TRIGGER trg_portfolio_ativos_log_ins
AFTER INSERT ON portfolio_ativos
BEGIN
    INSERT INTO portfolio_ativos_log
        (ativo_id, operacao, tipo, ticker, ticker_global, moeda, quantidade_micros, preco_medio_centavos, ativo_criado_em)
    VALUES (NEW.id, 'insert', NEW.tipo, NEW.ticker, NEW.ticker_global, NEW.moeda, NEW.quantidade_micros,
            NEW.preco_medio_centavos, NEW.criado_em);
END;

DROP TRIGGER IF EXISTS trg_portfolio_ativos_log_upd;
CREATE TRIGGER trg_portfolio_ativos_log_upd
AFTER UPDATE ON portfolio_ativos
WHEN OLD.quantidade_micros IS NOT NEW.quantidade_micros
  OR OLD.preco_medio_centavos IS NOT NEW.preco_medio_centavos
  OR OLD.tipo IS NOT NEW.tipo OR OLD.ticker IS NOT NEW.ticker OR OLD.moeda IS NOT NEW.moeda
  OR OLD.ticker_global IS NOT NEW.ticker_global
BEGIN
    INSERT INTO portfolio_ativos_log
        (ativo_id, operacao, tipo, ticker, ticker_global, moeda, quantidade_micros, preco_medio_centavos, ativo_criado_em)
    VALUES (NEW.id, 'update', NEW.tipo, NEW.ticker, NEW.ticker_global, NEW.moeda, NEW.quantidade_micros,
            NEW.preco_medio_centavos, NEW.criado_em);
END;

DROP TRIGGER IF EXISTS trg_portfolio_ativos_log_del;
CREATE TRIGGER trg_portfolio_ativos_log_del
AFTER DELETE ON portfolio_ativos
BEGIN
    INSERT INTO portfolio_ativos_log
        (ativo_id, operacao, tipo, ticker, ticker_global, moeda, quantidade_micros, preco_medio_centavos, ativo_criado_em)
    VALUES (OLD.id, 'delete', OLD.tipo, OLD.ticker, OLD.ticker_global, OLD.moeda, OLD.quantidade_micros,
            OLD.preco_medio_centavos, OLD.criado_em);
END;

