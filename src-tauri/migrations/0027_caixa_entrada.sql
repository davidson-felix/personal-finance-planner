-- Caixa de entrada do celular (spec-caixa-entrada.md, 11/10/2026).
-- Quem recebeu o pagamento, lido pelo extrator (schema 9). Só comprovante.
ALTER TABLE valores_extraidos ADD COLUMN destinatario TEXT;

-- O que a triagem aprendeu: destinatário -> gasto (com categoria) ou não é gasto.
-- A categoria vira nome de pasta: nada de separador, caractere proibido no
-- Windows, "." ou "..".
CREATE TABLE caixa_regras (
    destinatario_chave TEXT PRIMARY KEY CHECK (length(destinatario_chave) > 0),
    destinatario_nome TEXT NOT NULL,
    tipo TEXT NOT NULL CHECK (tipo IN ('gasto', 'nao_gasto')),
    categoria TEXT,
    criada_em TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    alterada_em TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    CHECK ((tipo = 'gasto' AND categoria IS NOT NULL AND length(trim(categoria)) > 0)
        OR (tipo = 'nao_gasto' AND categoria IS NULL)),
    CHECK (categoria IS NULL OR (
        instr(categoria, '/') = 0 AND instr(categoria, '\') = 0 AND instr(categoria, ':') = 0
        AND instr(categoria, '*') = 0 AND instr(categoria, '?') = 0 AND instr(categoria, '"') = 0
        AND instr(categoria, '<') = 0 AND instr(categoria, '>') = 0 AND instr(categoria, '|') = 0
        AND categoria NOT IN ('.', '..')))
);

INSERT INTO caixa_regras (destinatario_chave, destinatario_nome, tipo) VALUES
    ('titular', 'Titular (conta própria)', 'nao_gasto'),
    ('credito imobiliario exemplo', 'Crédito Imobiliário Exemplo', 'nao_gasto'),
    ('financiamento imobiliario exemplo', 'Crédito Imobiliário Exemplo', 'nao_gasto'),
    ('poupanca programada exemplo', 'Poupança Programada Exemplo', 'nao_gasto'),
    ('corretora exemplo distribuidora', 'Corretora Exemplo', 'nao_gasto'),
    ('corretora exemplo dtvm', 'Corretora Exemplo', 'nao_gasto');

-- Registro de tudo o que a triagem moveu. Só acrescenta linhas.
-- registrado_em em UTC, como os outros logs do banco; a tela converte para
-- hora local na exibição.
CREATE TABLE caixa_movimentos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    operacao TEXT NOT NULL CHECK (operacao IN ('mover', 'desfazer', 'lixeira')),
    movimento_desfeito_id INTEGER REFERENCES caixa_movimentos(id),
    origem TEXT NOT NULL,
    destino TEXT NOT NULL,
    hash_sha256 TEXT NOT NULL CHECK (length(hash_sha256) = 64),
    valor_centavos INTEGER CHECK (valor_centavos IS NULL OR (typeof(valor_centavos) = 'integer' AND valor_centavos >= 0)),
    data_pagamento TEXT CHECK (data_pagamento IS NULL OR data_pagamento GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
    destinatario_chave TEXT,
    tipo TEXT CHECK (tipo IS NULL OR tipo IN ('gasto', 'nao_gasto')),
    categoria TEXT,
    motivo TEXT NOT NULL,
    automatico INTEGER NOT NULL CHECK (automatico IN (0, 1)),
    registrado_em TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    CHECK ((operacao = 'desfazer') = (movimento_desfeito_id IS NOT NULL))
);

CREATE INDEX idx_caixa_movimentos_hash ON caixa_movimentos(hash_sha256);
CREATE INDEX idx_caixa_movimentos_destinatario ON caixa_movimentos(destinatario_chave, valor_centavos);

CREATE TRIGGER trg_caixa_movimentos_imutavel_upd
BEFORE UPDATE ON caixa_movimentos
BEGIN
    SELECT RAISE(ABORT, 'caixa_movimentos é append-only');
END;

CREATE TRIGGER trg_caixa_movimentos_imutavel_del
BEFORE DELETE ON caixa_movimentos
BEGIN
    SELECT RAISE(ABORT, 'caixa_movimentos é append-only');
END;
