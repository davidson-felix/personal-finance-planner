CREATE TABLE portfolio_ativos (
    id TEXT PRIMARY KEY,
    tipo TEXT NOT NULL CHECK (tipo IN ('acao','fii','bdr','etf_global','acao_us','etf_us','tesouro_direto')),
    ticker TEXT NOT NULL,
    ticker_global TEXT,
    quantidade_micros INTEGER NOT NULL CHECK (quantidade_micros > 0),
    preco_medio_centavos INTEGER NOT NULL DEFAULT 0,
    moeda TEXT NOT NULL CHECK (moeda IN ('BRL','USD')),
    criado_em TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    atualizado_em TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- Log append-only: cada busca de cotação grava uma linha nova (nunca
-- sobrescreve). "Preço atual" = linha mais recente por ticker. Dá o
-- rastro de auditoria (fonte + URL + hora) e histórico de preço de
-- brinde, sem esforço extra.
CREATE TABLE portfolio_cotacoes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ticker TEXT NOT NULL,
    preco_centavos INTEGER NOT NULL,
    moeda TEXT NOT NULL CHECK (moeda IN ('BRL','USD')),
    data_hora_consulta TEXT NOT NULL,
    fonte_nome TEXT NOT NULL,
    fonte_url TEXT NOT NULL
);
CREATE INDEX idx_portfolio_cotacoes_ticker_data ON portfolio_cotacoes(ticker, data_hora_consulta DESC);

-- Mesmo padrão de log da tabela acima, para a taxa PTAX.
CREATE TABLE taxas_cambio (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    moeda_origem TEXT NOT NULL,
    moeda_destino TEXT NOT NULL,
    taxa_micros INTEGER NOT NULL,
    data_hora TEXT NOT NULL,
    fonte_nome TEXT NOT NULL,
    fonte_url TEXT NOT NULL
);
CREATE INDEX idx_taxas_cambio_par_data ON taxas_cambio(moeda_origem, moeda_destino, data_hora DESC);
