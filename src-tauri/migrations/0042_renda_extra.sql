-- Renda extra do mês (L8,: comprovantes na pasta Renda Extra e entrada manual.
-- Somam na receita do Orçamento daquele mês. Várias linhas no mesmo mês são permitidas.
-- Desfazer é soft-delete (desfeito_em): nunca DELETE, preserva a proveniência.
CREATE TABLE renda_extra (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ano TEXT NOT NULL CHECK (ano GLOB '[0-9][0-9][0-9][0-9]'),
    mes TEXT NOT NULL CHECK (mes GLOB '[0-9][0-9]' AND mes BETWEEN '01' AND '12'),
    valor_liquido_centavos INTEGER NOT NULL CHECK (valor_liquido_centavos > 0 AND valor_liquido_centavos <= 1000000000000),
    descricao TEXT NOT NULL CHECK (length(trim(descricao)) BETWEEN 1 AND 80),
    origem TEXT NOT NULL CHECK (origem IN ('comprovante', 'manual')),
    caminho_documento TEXT,
    hash_sha256 TEXT CHECK (hash_sha256 IS NULL OR length(hash_sha256) = 64),
    confirmado_em TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    desfeito_em TEXT,
    CHECK (
        (origem = 'manual' AND caminho_documento IS NULL AND hash_sha256 IS NULL) OR
        (origem = 'comprovante' AND caminho_documento IS NOT NULL AND hash_sha256 IS NOT NULL)
    )
);

-- O mesmo comprovante não entra duas vezes enquanto ativo:
CREATE UNIQUE INDEX idx_renda_extra_hash_ativo ON renda_extra(hash_sha256) WHERE desfeito_em IS NULL AND hash_sha256 IS NOT NULL;

-- Busca rápida de rendas ativas de um mês/ano:
CREATE INDEX idx_renda_extra_ano_mes_ativo ON renda_extra(ano, mes) WHERE desfeito_em IS NULL;

-- Linha confirmada é imutável, exceto para desfazer (desfeito_em):
CREATE TRIGGER trg_renda_extra_so_desfaz
BEFORE UPDATE ON renda_extra
WHEN NEW.ano != OLD.ano OR NEW.mes != OLD.mes
  OR NEW.valor_liquido_centavos != OLD.valor_liquido_centavos
  OR NEW.descricao != OLD.descricao
  OR NEW.origem != OLD.origem
  OR NEW.caminho_documento IS NOT OLD.caminho_documento
  OR NEW.hash_sha256 IS NOT OLD.hash_sha256
  OR NEW.confirmado_em != OLD.confirmado_em
BEGIN
    SELECT RAISE(ABORT, 'renda_extra: só desfeito_em pode mudar numa linha já confirmada');
END;
