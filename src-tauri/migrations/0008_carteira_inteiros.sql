-- Carteira só guarda inteiros, garantido pelo próprio banco: centavos,
-- micro-unidades e pontos-base (10000 = 100%). `typeof(...) = 'integer'`
-- recusa REAL — a afinidade INTEGER da coluna sozinha aceitaria 1.5.
-- Também entra o tipo 'cripto' e a tabela operacional do preço atual.

CREATE TABLE portfolio_ativos_nova (
    id TEXT PRIMARY KEY,
    tipo TEXT NOT NULL CHECK (tipo IN ('acao','fii','bdr','etf_global','acao_us','etf_us','tesouro_direto','cripto')),
    ticker TEXT NOT NULL,
    ticker_global TEXT,
    quantidade_micros INTEGER NOT NULL CHECK (typeof(quantidade_micros) = 'integer' AND quantidade_micros > 0),
    preco_medio_centavos INTEGER NOT NULL DEFAULT 0
        CHECK (typeof(preco_medio_centavos) = 'integer' AND preco_medio_centavos >= 0),
    moeda TEXT NOT NULL CHECK (moeda IN ('BRL','USD')),
    criado_em TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    atualizado_em TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
-- Nenhum ativo some na reconstrução: a quantidade já tinha CHECK > 0 e um
-- preço médio negativo (a interface nunca aceitou) vira 0.
INSERT INTO portfolio_ativos_nova
    SELECT id, tipo, ticker, ticker_global, CAST(round(quantidade_micros) AS INTEGER),
           MAX(0, CAST(round(preco_medio_centavos) AS INTEGER)), moeda, criado_em, atualizado_em
    FROM portfolio_ativos;
DROP TABLE portfolio_ativos;
ALTER TABLE portfolio_ativos_nova RENAME TO portfolio_ativos;

-- Log append-only (histórico): alimenta só a evolução patrimonial. Preço ou
-- taxa <= 0 não é leitura de mercado (o parser nunca gravou um) e sai.
CREATE TABLE portfolio_cotacoes_nova (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ticker TEXT NOT NULL,
    preco_centavos INTEGER NOT NULL CHECK (typeof(preco_centavos) = 'integer' AND preco_centavos > 0),
    moeda TEXT NOT NULL CHECK (moeda IN ('BRL','USD')),
    data_hora_consulta TEXT NOT NULL,
    fonte_nome TEXT NOT NULL,
    fonte_url TEXT NOT NULL
);
INSERT INTO portfolio_cotacoes_nova
    SELECT id, ticker, CAST(round(preco_centavos) AS INTEGER), moeda, data_hora_consulta, fonte_nome, fonte_url
    FROM portfolio_cotacoes WHERE preco_centavos > 0;
DROP TABLE portfolio_cotacoes;
ALTER TABLE portfolio_cotacoes_nova RENAME TO portfolio_cotacoes;
CREATE INDEX idx_portfolio_cotacoes_ticker_data ON portfolio_cotacoes(ticker, data_hora_consulta DESC);

-- Estado operacional: uma linha por ticker com o último preço. A tela lê
-- daqui com um JOIN, em vez de varrer o log a cada abertura.
CREATE TABLE portfolio_cotacao_atual (
    ticker TEXT PRIMARY KEY,
    preco_centavos INTEGER NOT NULL CHECK (typeof(preco_centavos) = 'integer' AND preco_centavos > 0),
    moeda TEXT NOT NULL CHECK (moeda IN ('BRL','USD')),
    data_hora_consulta TEXT NOT NULL,
    fonte_nome TEXT NOT NULL,
    fonte_url TEXT NOT NULL
);
INSERT INTO portfolio_cotacao_atual (ticker, preco_centavos, moeda, data_hora_consulta, fonte_nome, fonte_url)
    SELECT ticker, preco_centavos, moeda, data_hora_consulta, fonte_nome, fonte_url FROM (
        SELECT *, ROW_NUMBER() OVER (PARTITION BY ticker ORDER BY data_hora_consulta DESC, id DESC) AS ordem
        FROM portfolio_cotacoes
    ) WHERE ordem = 1;

CREATE TABLE taxas_cambio_nova (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    moeda_origem TEXT NOT NULL,
    moeda_destino TEXT NOT NULL,
    taxa_micros INTEGER NOT NULL CHECK (typeof(taxa_micros) = 'integer' AND taxa_micros > 0),
    data_hora TEXT NOT NULL,
    fonte_nome TEXT NOT NULL,
    fonte_url TEXT NOT NULL
);
INSERT INTO taxas_cambio_nova
    SELECT id, moeda_origem, moeda_destino, CAST(round(taxa_micros) AS INTEGER), data_hora, fonte_nome, fonte_url
    FROM taxas_cambio WHERE taxa_micros > 0;
DROP TABLE taxas_cambio;
ALTER TABLE taxas_cambio_nova RENAME TO taxas_cambio;
CREATE INDEX idx_taxas_cambio_par_data ON taxas_cambio(moeda_origem, moeda_destino, data_hora DESC);

-- Meta de alocação em pontos-base. 'Internacional/Cripto' vira
-- 'Internacional' e cripto ganha classe própria, começando em 0%.
CREATE TABLE portfolio_metas_nova (
    classe TEXT PRIMARY KEY,
    alvo_bp INTEGER NOT NULL CHECK (typeof(alvo_bp) = 'integer' AND alvo_bp BETWEEN 0 AND 10000),
    atualizado_em TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
INSERT INTO portfolio_metas_nova (classe, alvo_bp, atualizado_em)
    SELECT CASE classe WHEN 'Internacional/Cripto' THEN 'Internacional' ELSE classe END,
           CAST(round(percentual_alvo * 100) AS INTEGER), atualizado_em
    FROM portfolio_metas;
INSERT OR IGNORE INTO portfolio_metas_nova (classe, alvo_bp) VALUES ('Cripto', 0);
DROP TABLE portfolio_metas;
ALTER TABLE portfolio_metas_nova RENAME TO portfolio_metas;
