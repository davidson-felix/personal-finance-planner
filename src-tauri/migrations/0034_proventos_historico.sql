-- Histórico de proventos pelos holerites ( .
-- Uma linha por mês confirmado (holerite, comprovante anual ou correção manual).
-- Desfazer é soft-delete (desfeito_em): nunca DELETE, preserva a proveniência.
CREATE TABLE proventos_historico (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ano TEXT NOT NULL CHECK (ano GLOB '[0-9][0-9][0-9][0-9]'),
    mes TEXT NOT NULL CHECK (mes GLOB '[0-9][0-9]' AND mes BETWEEN '01' AND '12'),
    valor_liquido_centavos INTEGER NOT NULL CHECK (valor_liquido_centavos > 0 AND valor_liquido_centavos <= 1000000000000),
    origem TEXT NOT NULL CHECK (origem IN ('holerite', 'comprovante_anual', 'manual')),
    caminho_documento TEXT,
    hash_sha256 TEXT CHECK (hash_sha256 IS NULL OR length(hash_sha256) = 64),
    confirmado_em TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    desfeito_em TEXT,
    CHECK ((origem = 'manual') = (caminho_documento IS NULL AND hash_sha256 IS NULL))
);

-- No máximo uma linha ATIVA (desfeito_em IS NULL) por mês/ano: confirmar de
-- novo exige desfazer a anterior primeiro.
CREATE UNIQUE INDEX idx_proventos_historico_mes_ativo ON proventos_historico(ano, mes) WHERE desfeito_em IS NULL;

-- Linha confirmada é imutável, exceto para desfazer (desfeito_em): corrigir um
-- valor errado é desfazer + inserir de novo, nunca sobrescrever a linha.
CREATE TRIGGER trg_proventos_historico_so_desfaz
BEFORE UPDATE ON proventos_historico
WHEN NEW.ano != OLD.ano OR NEW.mes != OLD.mes
  OR NEW.valor_liquido_centavos != OLD.valor_liquido_centavos
  OR NEW.origem != OLD.origem
  OR NEW.caminho_documento IS NOT OLD.caminho_documento
  OR NEW.hash_sha256 IS NOT OLD.hash_sha256
BEGIN
    SELECT RAISE(ABORT, 'proventos_historico: só desfeito_em pode mudar numa linha já confirmada');
END;
