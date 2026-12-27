-- A conciliação bancária saiu do app. O log nunca foi fonte de verdade de
-- "está pago" (isso é `conta_overrides.status`, intocado aqui), então apagar
-- a tabela não muda nenhuma conta. A 0003 fica como está: migration aplicada
-- não se edita (o sqlx confere o checksum).
DROP INDEX IF EXISTS idx_conciliacoes_log_conta_id;
DROP TABLE IF EXISTS conciliacoes_log;
