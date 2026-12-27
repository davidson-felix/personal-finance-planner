-- 0039_seguranca_log_opcoes.sql
-- O log de segurança passa a registrar quando alguém liga ou desliga o limite de tentativas, o PIN ao exportar e a
-- chave de recuperação, ou troca a chave de recuperação. Antes só o PIN, a trava por inatividade
-- e o ativo/inativo deixavam rastro. O contador (`falhas`, `bloqueado_ate`) continua de fora de propósito: errar o
-- PIN não é mudança de segurança e encheria o log. Nunca guarda salt nem hash, só se a chave de recuperação mudou.
-- Linhas antigas ficam com as colunas novas em NULL («não era registrado»). O log segue append-only.

ALTER TABLE seguranca_log ADD COLUMN limite_ativo INTEGER CHECK (limite_ativo IS NULL OR limite_ativo IN (0, 1));
ALTER TABLE seguranca_log ADD COLUMN exportar_pede_pin INTEGER CHECK (exportar_pede_pin IS NULL OR exportar_pede_pin IN (0, 1));
ALTER TABLE seguranca_log ADD COLUMN recuperacao_ativa INTEGER CHECK (recuperacao_ativa IS NULL OR recuperacao_ativa IN (0, 1));
ALTER TABLE seguranca_log ADD COLUMN recuperacao_trocada INTEGER CHECK (recuperacao_trocada IS NULL OR recuperacao_trocada IN (0, 1));

DROP TRIGGER trg_seguranca_log_ins;
CREATE TRIGGER trg_seguranca_log_ins
AFTER INSERT ON seguranca
BEGIN
    INSERT INTO seguranca_log (
        operacao, ativo, iteracoes, minutos_auto_trava, senha_trocada,
        limite_ativo, exportar_pede_pin, recuperacao_ativa, recuperacao_trocada
    )
    VALUES (
        'insert', NEW.ativo, NEW.iteracoes, NEW.minutos_auto_trava, 1,
        NEW.limite_ativo, NEW.exportar_pede_pin, NEW.recuperacao_ativa, 0
    );
END;

DROP TRIGGER trg_seguranca_log_upd;
CREATE TRIGGER trg_seguranca_log_upd
AFTER UPDATE ON seguranca
WHEN OLD.ativo IS NOT NEW.ativo
  OR OLD.minutos_auto_trava IS NOT NEW.minutos_auto_trava
  OR OLD.iteracoes IS NOT NEW.iteracoes
  OR OLD.hash_hex IS NOT NEW.hash_hex
  OR OLD.limite_ativo IS NOT NEW.limite_ativo
  OR OLD.exportar_pede_pin IS NOT NEW.exportar_pede_pin
  OR OLD.recuperacao_ativa IS NOT NEW.recuperacao_ativa
  OR OLD.recuperacao_hash_hex IS NOT NEW.recuperacao_hash_hex
BEGIN
    INSERT INTO seguranca_log (
        operacao, ativo, iteracoes, minutos_auto_trava, senha_trocada,
        limite_ativo, exportar_pede_pin, recuperacao_ativa, recuperacao_trocada
    )
    VALUES (
        'update',
        NEW.ativo,
        NEW.iteracoes,
        NEW.minutos_auto_trava,
        CASE WHEN OLD.hash_hex IS NOT NEW.hash_hex THEN 1 ELSE 0 END,
        NEW.limite_ativo,
        NEW.exportar_pede_pin,
        NEW.recuperacao_ativa,
        CASE WHEN OLD.recuperacao_hash_hex IS NOT NEW.recuperacao_hash_hex THEN 1 ELSE 0 END
    );
END;
