-- Receitas extras do mês ( : freelance, venda na OLX etc.
-- Somam na receita do mês junto do contracheque de pagamento. Desfazer é soft-delete (desfeito_em): nunca DELETE.
CREATE TABLE receitas_extras (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    -- Dia em que o dinheiro entrou, AAAA-MM-DD de calendário real. `IS` e não `=`: date() devolve NULL
    -- para mês 13, e um CHECK com NULL passa.
    data_recebimento TEXT NOT NULL CHECK (
        data_recebimento GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND date(data_recebimento) IS data_recebimento
    ),
    valor_centavos INTEGER NOT NULL CHECK (
        typeof(valor_centavos) = 'integer' AND valor_centavos > 0 AND valor_centavos <= 1000000000000
    ),
    descricao TEXT NOT NULL CHECK (length(trim(descricao)) BETWEEN 1 AND 80),
    tipo TEXT NOT NULL CHECK (tipo IN ('freelance', 'venda', 'outro')),
    criado_em TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    desfeito_em TEXT
);

-- A soma do mês só olha as linhas ativas.
CREATE INDEX idx_receitas_extras_data_ativas ON receitas_extras(data_recebimento) WHERE desfeito_em IS NULL;

-- Linha gravada só muda para desfeita, uma vez: corrigir ou relançar é desfazer e inserir linha nova.
CREATE TRIGGER trg_receitas_extras_so_desfaz
BEFORE UPDATE ON receitas_extras
WHEN NEW.data_recebimento != OLD.data_recebimento
  OR NEW.valor_centavos != OLD.valor_centavos
  OR NEW.descricao != OLD.descricao
  OR NEW.tipo != OLD.tipo
  OR NEW.criado_em != OLD.criado_em
  OR (OLD.desfeito_em IS NOT NULL AND NEW.desfeito_em IS NOT OLD.desfeito_em)
BEGIN
    SELECT RAISE(ABORT, 'receitas_extras: só desfeito_em pode mudar, e só uma vez');
END;
