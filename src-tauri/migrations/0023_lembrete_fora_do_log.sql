-- 0023_lembrete_fora_do_log.sql
-- Remove lembrete_permanente do log append-only analítico para evitar poluição a cada tecla

DROP TRIGGER IF EXISTS trg_app_config_log_ins;
DROP TRIGGER IF EXISTS trg_app_config_log_upd;
DROP TRIGGER IF EXISTS trg_app_config_log_del;

CREATE TRIGGER trg_app_config_log_ins
AFTER INSERT ON app_config
WHEN NEW.chave <> 'lembrete_permanente'
BEGIN
    INSERT INTO app_config_log (chave, operacao, valor)
    VALUES (NEW.chave, 'insert', NEW.valor);
END;

CREATE TRIGGER trg_app_config_log_upd
AFTER UPDATE ON app_config
WHEN OLD.valor IS NOT NEW.valor AND NEW.chave <> 'lembrete_permanente'
BEGIN
    INSERT INTO app_config_log (chave, operacao, valor)
    VALUES (NEW.chave, 'update', NEW.valor);
END;

CREATE TRIGGER trg_app_config_log_del
AFTER DELETE ON app_config
WHEN OLD.chave <> 'lembrete_permanente'
BEGIN
    INSERT INTO app_config_log (chave, operacao, valor)
    VALUES (OLD.chave, 'delete', OLD.valor);
END;
