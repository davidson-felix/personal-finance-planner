-- 0033_seguranca_tentativas.sql
-- Contador de tentativas do PIN, interruptores e chave de recuperação.
-- Só ADD COLUMN: nenhum dado existente muda de valor nem de lugar, e a chave do banco (Cofre do Windows)
-- não depende do PIN. O gatilho `trg_seguranca_log_upd` só olha ativo, minutos, iterações e hash do PIN,
-- então gravar tentativas não enche o log.

-- Erros seguidos e, quando houver bloqueio, até quando (UTC, ISO 8601). Gravados: reiniciar o app não zera.
ALTER TABLE seguranca ADD COLUMN falhas INTEGER NOT NULL DEFAULT 0 CHECK (falhas >= 0);
ALTER TABLE seguranca ADD COLUMN bloqueado_ate TEXT;
-- 1 = limite de tentativas ligado (padrão). Desligar volta ao freio de 1 s por erro.
ALTER TABLE seguranca ADD COLUMN limite_ativo INTEGER NOT NULL DEFAULT 1 CHECK (limite_ativo IN (0, 1));

-- 1 = exportar dados pede o PIN de novo (padrão). Ainda sem uso nesta migração; entra no.
ALTER TABLE seguranca ADD COLUMN exportar_pede_pin INTEGER NOT NULL DEFAULT 1 CHECK (exportar_pede_pin IN (0, 1));

-- Chave de recuperação do PIN: só o hash, mesma rotina do PIN. Sem uso nesta migração; entra no.
ALTER TABLE seguranca ADD COLUMN recuperacao_ativa INTEGER NOT NULL DEFAULT 1 CHECK (recuperacao_ativa IN (0, 1));
ALTER TABLE seguranca ADD COLUMN recuperacao_salt_hex TEXT;
ALTER TABLE seguranca ADD COLUMN recuperacao_hash_hex TEXT;
ALTER TABLE seguranca ADD COLUMN recuperacao_iteracoes INTEGER;
