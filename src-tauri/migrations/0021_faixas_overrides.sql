-- Adiciona faixas_json aos overrides manuais de contas (conta_overrides)
-- e à trilha de auditoria (conta_overrides_log).
ALTER TABLE conta_overrides
    ADD COLUMN faixas_json TEXT CHECK (faixas_json IS NULL OR json_valid(faixas_json));

ALTER TABLE conta_overrides_log
    ADD COLUMN faixas_json TEXT;

DROP TRIGGER IF EXISTS trg_conta_overrides_log_ins;
CREATE TRIGGER trg_conta_overrides_log_ins
AFTER INSERT ON conta_overrides
BEGIN
    INSERT INTO conta_overrides_log
        (conta_id, operacao, valor_centavos, previsto_centavos, status, observacao, vencimento, faixas_json, registrado_em)
    VALUES (NEW.id, 'insert', NEW.valor_centavos, NEW.previsto_centavos, NEW.status, NEW.observacao,
            NEW.vencimento, NEW.faixas_json, NEW.atualizado_em);
END;

DROP TRIGGER IF EXISTS trg_conta_overrides_log_upd;
CREATE TRIGGER trg_conta_overrides_log_upd
AFTER UPDATE ON conta_overrides
BEGIN
    INSERT INTO conta_overrides_log
        (conta_id, operacao, valor_centavos, previsto_centavos, status, observacao, vencimento, faixas_json, registrado_em)
    VALUES (NEW.id, 'update', NEW.valor_centavos, NEW.previsto_centavos, NEW.status, NEW.observacao,
            NEW.vencimento, NEW.faixas_json, NEW.atualizado_em);
END;

DROP TRIGGER IF EXISTS trg_conta_overrides_log_del;
CREATE TRIGGER trg_conta_overrides_log_del
AFTER DELETE ON conta_overrides
BEGIN
    INSERT INTO conta_overrides_log
        (conta_id, operacao, valor_centavos, previsto_centavos, status, observacao, vencimento, faixas_json)
    VALUES (OLD.id, 'delete', OLD.valor_centavos, OLD.previsto_centavos, OLD.status, OLD.observacao,
            OLD.vencimento, OLD.faixas_json);
END;
