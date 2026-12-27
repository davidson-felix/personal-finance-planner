-- 0026: livro de movimentações da B3 (só inclusão), registro de cada
-- importação, vínculos entre o nome da B3 e o ativo da carteira, e quais
-- saídas do livro já viraram venda. Spec:

CREATE TABLE portfolio_movimentacoes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    data TEXT NOT NULL CHECK (data GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
    sentido TEXT NOT NULL CHECK (sentido IN ('credito', 'debito')),
    evento TEXT NOT NULL CHECK (evento IN ('compra', 'resgate', 'vencimento', 'amortizacao', 'juros', 'abertura', 'desconhecido')),
    movimento_b3 TEXT,
    produto_b3 TEXT NOT NULL,
    instituicao TEXT,
    ativo_chave TEXT NOT NULL CHECK (length(ativo_chave) > 0),
    classe_b3 TEXT NOT NULL CHECK (classe_b3 IN ('tesouro', 'renda_fixa', 'renda_variavel')),
    quantidade_micros INTEGER NOT NULL CHECK (typeof(quantidade_micros) = 'integer' AND quantidade_micros >= 0),
    valor_centavos INTEGER NOT NULL CHECK (typeof(valor_centavos) = 'integer' AND valor_centavos >= 0),
    preco_unitario_texto TEXT,
    origem TEXT NOT NULL CHECK (origem IN ('b3_xlsx', 'manual')),
    arquivo_nome TEXT,
    arquivo_sha256 TEXT,
    linha_arquivo INTEGER,
    hash_linha TEXT NOT NULL UNIQUE,
    importado_em TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    CHECK ((origem = 'b3_xlsx') = (arquivo_sha256 IS NOT NULL))
);
CREATE INDEX idx_portfolio_movimentacoes_chave_data ON portfolio_movimentacoes (ativo_chave, data, id);

CREATE TRIGGER trg_portfolio_movimentacoes_sem_update BEFORE UPDATE ON portfolio_movimentacoes
BEGIN SELECT RAISE(ABORT, 'portfolio_movimentacoes é só de inclusão'); END;
CREATE TRIGGER trg_portfolio_movimentacoes_sem_delete BEFORE DELETE ON portfolio_movimentacoes
BEGIN SELECT RAISE(ABORT, 'portfolio_movimentacoes é só de inclusão'); END;

-- Cada vez que um arquivo passa pela importação (botão ou vigia), mesmo sem
-- linha nova: é daqui que saem a "última importação" e o aviso do dia 5.
CREATE TABLE portfolio_importacoes_b3 (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    arquivo_nome TEXT NOT NULL,
    arquivo_sha256 TEXT NOT NULL,
    novas INTEGER NOT NULL CHECK (typeof(novas) = 'integer' AND novas >= 0),
    ja_existiam INTEGER NOT NULL CHECK (typeof(ja_existiam) = 'integer' AND ja_existiam >= 0),
    importado_em TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX idx_portfolio_importacoes_b3_sha ON portfolio_importacoes_b3 (arquivo_sha256);
CREATE INDEX idx_portfolio_importacoes_b3_em ON portfolio_importacoes_b3 (importado_em);

CREATE TRIGGER trg_portfolio_importacoes_b3_sem_update BEFORE UPDATE ON portfolio_importacoes_b3
BEGIN SELECT RAISE(ABORT, 'portfolio_importacoes_b3 é só de inclusão'); END;
CREATE TRIGGER trg_portfolio_importacoes_b3_sem_delete BEFORE DELETE ON portfolio_importacoes_b3
BEGIN SELECT RAISE(ABORT, 'portfolio_importacoes_b3 é só de inclusão'); END;

-- ativo_id NULL = "Não mostrar na Carteira".
CREATE TABLE portfolio_vinculos (
    ativo_chave TEXT PRIMARY KEY,
    ativo_id TEXT,
    decidido_em TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE TABLE portfolio_vinculos_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ativo_chave TEXT NOT NULL,
    operacao TEXT NOT NULL CHECK (operacao IN ('insert', 'update', 'delete')),
    ativo_id TEXT,
    registrado_em TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE TRIGGER trg_portfolio_vinculos_log_insert AFTER INSERT ON portfolio_vinculos
BEGIN INSERT INTO portfolio_vinculos_log (ativo_chave, operacao, ativo_id) VALUES (NEW.ativo_chave, 'insert', NEW.ativo_id); END;
CREATE TRIGGER trg_portfolio_vinculos_log_update AFTER UPDATE ON portfolio_vinculos
WHEN OLD.ativo_id IS NOT NEW.ativo_id
BEGIN INSERT INTO portfolio_vinculos_log (ativo_chave, operacao, ativo_id) VALUES (NEW.ativo_chave, 'update', NEW.ativo_id); END;
CREATE TRIGGER trg_portfolio_vinculos_log_delete AFTER DELETE ON portfolio_vinculos
BEGIN INSERT INTO portfolio_vinculos_log (ativo_chave, operacao, ativo_id) VALUES (OLD.ativo_chave, 'delete', OLD.ativo_id); END;

-- Saídas do livro já tratadas: venda_id NULL = "já refletida no cadastro
-- manual" (saída anterior ao vínculo) ou ativo já inexistente.
CREATE TABLE portfolio_movimentacoes_vendas (
    movimentacao_id INTEGER PRIMARY KEY REFERENCES portfolio_movimentacoes (id),
    venda_id INTEGER REFERENCES portfolio_vendas (id),
    projetada_em TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
