-- Camada analítica da Aba Configurações (todas as seções: Pastas, Backup,
-- Segurança, Preferências, Notificações, etc.) e snapshot imutável de
-- materializações.ções.md.

-- ---------------------------------------------------------------------------
-- 1. Gatilhos de validação de domínio (C2, C4).
--    Disparam antes de qualquer carga para barrar inconsistências.
-- ---------------------------------------------------------------------------

CREATE TRIGGER trg_app_config_validacao_ins
BEFORE INSERT ON app_config
BEGIN
    SELECT CASE
        WHEN NEW.chave IN ('ticker_visivel', 'frase_visivel', 'atalho_global_ativo', 'interface_compacto', 'interface_essencial')
             AND NEW.valor NOT IN ('true', 'false')
        THEN RAISE(ABORT, 'app_config: booleano deve ser true ou false')

        WHEN NEW.chave = 'notificacoes_ligadas'
             AND NEW.valor NOT IN ('true', 'false', 'on', 'off')
        THEN RAISE(ABORT, 'app_config: notificacoes_ligadas deve ser on, off, true ou false')

        WHEN NEW.chave = 'ultimo_backup'
             AND datetime(NEW.valor) IS NULL
        THEN RAISE(ABORT, 'app_config: ultimo_backup deve ser data/hora ISO válida')

        WHEN NEW.chave = 'ultimo_aviso_vencimento'
             AND (date(NEW.valor) IS NULL AND datetime(NEW.valor) IS NULL)
        THEN RAISE(ABORT, 'app_config: ultimo_aviso_vencimento deve ser data ISO válida')
    END;
END;

CREATE TRIGGER trg_app_config_validacao_upd
BEFORE UPDATE ON app_config
BEGIN
    SELECT CASE
        WHEN NEW.chave IN ('ticker_visivel', 'frase_visivel', 'atalho_global_ativo', 'interface_compacto', 'interface_essencial')
             AND NEW.valor NOT IN ('true', 'false')
        THEN RAISE(ABORT, 'app_config: booleano deve ser true ou false')

        WHEN NEW.chave = 'notificacoes_ligadas'
             AND NEW.valor NOT IN ('true', 'false', 'on', 'off')
        THEN RAISE(ABORT, 'app_config: notificacoes_ligadas deve ser on, off, true ou false')

        WHEN NEW.chave = 'ultimo_backup'
             AND datetime(NEW.valor) IS NULL
        THEN RAISE(ABORT, 'app_config: ultimo_backup deve ser data/hora ISO válida')

        WHEN NEW.chave = 'ultimo_aviso_vencimento'
             AND (date(NEW.valor) IS NULL AND datetime(NEW.valor) IS NULL)
        THEN RAISE(ABORT, 'app_config: ultimo_aviso_vencimento deve ser data ISO válida')
    END;
END;

CREATE TRIGGER trg_seguranca_validacao_ins
BEFORE INSERT ON seguranca
WHEN NEW.ativo NOT IN (0, 1)
  OR NEW.iteracoes < 1000
  OR NEW.minutos_auto_trava < 1
  OR NEW.minutos_auto_trava > 1440
BEGIN
    SELECT RAISE(ABORT, 'seguranca: ativo deve ser 0 ou 1, iteracoes >= 1000 e minutos_auto_trava entre 1 e 1440');
END;

CREATE TRIGGER trg_seguranca_validacao_upd
BEFORE UPDATE ON seguranca
WHEN NEW.ativo NOT IN (0, 1)
  OR NEW.iteracoes < 1000
  OR NEW.minutos_auto_trava < 1
  OR NEW.minutos_auto_trava > 1440
BEGIN
    SELECT RAISE(ABORT, 'seguranca: ativo deve ser 0 ou 1, iteracoes >= 1000 e minutos_auto_trava entre 1 e 1440');
END;

-- ---------------------------------------------------------------------------
-- 2. Tabelas de log append-only e snapshots iniciais (C1, C3, C5).
-- ---------------------------------------------------------------------------

-- 2.1 app_config_log
CREATE TABLE app_config_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    chave TEXT NOT NULL,
    operacao TEXT NOT NULL CHECK (operacao IN ('snapshot_inicial','insert','update','delete')),
    valor TEXT,
    registrado_em TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_app_config_log_chave_registrado ON app_config_log(chave, registrado_em);

INSERT INTO app_config_log (chave, operacao, valor)
SELECT chave, 'snapshot_inicial', valor FROM app_config ORDER BY chave;

CREATE TRIGGER trg_app_config_log_ins
AFTER INSERT ON app_config
BEGIN
    INSERT INTO app_config_log (chave, operacao, valor)
    VALUES (NEW.chave, 'insert', NEW.valor);
END;

CREATE TRIGGER trg_app_config_log_upd
AFTER UPDATE ON app_config
WHEN OLD.valor IS NOT NEW.valor
BEGIN
    INSERT INTO app_config_log (chave, operacao, valor)
    VALUES (NEW.chave, 'update', NEW.valor);
END;

CREATE TRIGGER trg_app_config_log_del
AFTER DELETE ON app_config
BEGIN
    INSERT INTO app_config_log (chave, operacao, valor)
    VALUES (OLD.chave, 'delete', OLD.valor);
END;

CREATE TRIGGER trg_app_config_log_sem_update
BEFORE UPDATE ON app_config_log
BEGIN
    SELECT RAISE(ABORT, 'app_config_log é append-only');
END;

CREATE TRIGGER trg_app_config_log_sem_delete
BEFORE DELETE ON app_config_log
BEGIN
    SELECT RAISE(ABORT, 'app_config_log é append-only');
END;

-- 2.2 seguranca_log (NUNCA armazena salt_hex nem hash_hex)
CREATE TABLE seguranca_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    operacao TEXT NOT NULL CHECK (operacao IN ('snapshot_inicial','insert','update','delete')),
    ativo INTEGER NOT NULL CHECK (ativo IN (0, 1)),
    iteracoes INTEGER NOT NULL CHECK (iteracoes >= 1000),
    minutos_auto_trava INTEGER NOT NULL CHECK (minutos_auto_trava BETWEEN 1 AND 1440),
    senha_trocada INTEGER NOT NULL CHECK (senha_trocada IN (0, 1)),
    registrado_em TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_seguranca_log_registrado ON seguranca_log(registrado_em);

INSERT INTO seguranca_log (operacao, ativo, iteracoes, minutos_auto_trava, senha_trocada)
SELECT 'snapshot_inicial', ativo, iteracoes, minutos_auto_trava, 0 FROM seguranca;

CREATE TRIGGER trg_seguranca_log_ins
AFTER INSERT ON seguranca
BEGIN
    INSERT INTO seguranca_log (operacao, ativo, iteracoes, minutos_auto_trava, senha_trocada)
    VALUES ('insert', NEW.ativo, NEW.iteracoes, NEW.minutos_auto_trava, 1);
END;

CREATE TRIGGER trg_seguranca_log_upd
AFTER UPDATE ON seguranca
WHEN OLD.ativo IS NOT NEW.ativo
  OR OLD.minutos_auto_trava IS NOT NEW.minutos_auto_trava
  OR OLD.iteracoes IS NOT NEW.iteracoes
  OR OLD.hash_hex IS NOT NEW.hash_hex
BEGIN
    INSERT INTO seguranca_log (operacao, ativo, iteracoes, minutos_auto_trava, senha_trocada)
    VALUES (
        'update',
        NEW.ativo,
        NEW.iteracoes,
        NEW.minutos_auto_trava,
        CASE WHEN OLD.hash_hex IS NOT NEW.hash_hex THEN 1 ELSE 0 END
    );
END;

CREATE TRIGGER trg_seguranca_log_del
AFTER DELETE ON seguranca
BEGIN
    INSERT INTO seguranca_log (operacao, ativo, iteracoes, minutos_auto_trava, senha_trocada)
    VALUES ('delete', OLD.ativo, OLD.iteracoes, OLD.minutos_auto_trava, 0);
END;

CREATE TRIGGER trg_seguranca_log_sem_update
BEFORE UPDATE ON seguranca_log
BEGIN
    SELECT RAISE(ABORT, 'seguranca_log é append-only');
END;

CREATE TRIGGER trg_seguranca_log_sem_delete
BEFORE DELETE ON seguranca_log
BEGIN
    SELECT RAISE(ABORT, 'seguranca_log é append-only');
END;

-- 2.3 contas_historico_log
CREATE TABLE contas_historico_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    historico_id INTEGER,
    operacao TEXT NOT NULL CHECK (operacao IN ('snapshot_inicial','insert','update','delete')),
    entidade_chave TEXT,
    entidade_nome TEXT NOT NULL,
    categoria TEXT NOT NULL,
    competencia_ano TEXT NOT NULL CHECK (competencia_ano GLOB '[0-9][0-9][0-9][0-9]'),
    competencia_mes TEXT NOT NULL CHECK (competencia_mes IN
      ('JAN','FEV','MAR','ABR','MAI','JUN','JUL','AGO','SET','OUT','NOV','DEZ')),
    parcela INTEGER,
    valor_centavos INTEGER,
    previsto_centavos INTEGER,
    vencimento TEXT,
    status TEXT,
    origem TEXT,
    avulso INTEGER NOT NULL,
    materializado_em TEXT NOT NULL,
    registrado_em TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_contas_historico_log_competencia
    ON contas_historico_log(competencia_ano, competencia_mes, materializado_em);
CREATE INDEX idx_contas_historico_log_registrado
    ON contas_historico_log(registrado_em);

INSERT INTO contas_historico_log (
    historico_id, operacao, entidade_chave, entidade_nome, categoria,
    competencia_ano, competencia_mes, parcela, valor_centavos,
    previsto_centavos, vencimento, status, origem, avulso, materializado_em
)
SELECT
    id, 'snapshot_inicial', entidade_chave, entidade_nome, categoria,
    competencia_ano, competencia_mes, parcela, valor_centavos,
    previsto_centavos, vencimento, status, origem, avulso, materializado_em
FROM contas_historico
ORDER BY id;

CREATE TRIGGER trg_contas_historico_log_ins
AFTER INSERT ON contas_historico
BEGIN
    INSERT INTO contas_historico_log (
        historico_id, operacao, entidade_chave, entidade_nome, categoria,
        competencia_ano, competencia_mes, parcela, valor_centavos,
        previsto_centavos, vencimento, status, origem, avulso, materializado_em
    ) VALUES (
        NEW.id, 'insert', NEW.entidade_chave, NEW.entidade_nome, NEW.categoria,
        NEW.competencia_ano, NEW.competencia_mes, NEW.parcela, NEW.valor_centavos,
        NEW.previsto_centavos, NEW.vencimento, NEW.status, NEW.origem, NEW.avulso,
        NEW.materializado_em
    );
END;

CREATE TRIGGER trg_contas_historico_log_upd
AFTER UPDATE ON contas_historico
BEGIN
    INSERT INTO contas_historico_log (
        historico_id, operacao, entidade_chave, entidade_nome, categoria,
        competencia_ano, competencia_mes, parcela, valor_centavos,
        previsto_centavos, vencimento, status, origem, avulso, materializado_em
    ) VALUES (
        NEW.id, 'update', NEW.entidade_chave, NEW.entidade_nome, NEW.categoria,
        NEW.competencia_ano, NEW.competencia_mes, NEW.parcela, NEW.valor_centavos,
        NEW.previsto_centavos, NEW.vencimento, NEW.status, NEW.origem, NEW.avulso,
        NEW.materializado_em
    );
END;

CREATE TRIGGER trg_contas_historico_log_del
AFTER DELETE ON contas_historico
BEGIN
    INSERT INTO contas_historico_log (
        historico_id, operacao, entidade_chave, entidade_nome, categoria,
        competencia_ano, competencia_mes, parcela, valor_centavos,
        previsto_centavos, vencimento, status, origem, avulso, materializado_em
    ) VALUES (
        OLD.id, 'delete', OLD.entidade_chave, OLD.entidade_nome, OLD.categoria,
        OLD.competencia_ano, OLD.competencia_mes, OLD.parcela, OLD.valor_centavos,
        OLD.previsto_centavos, OLD.vencimento, OLD.status, OLD.origem, OLD.avulso,
        OLD.materializado_em
    );
END;

CREATE TRIGGER trg_contas_historico_log_sem_update
BEFORE UPDATE ON contas_historico_log
BEGIN
    SELECT RAISE(ABORT, 'contas_historico_log é append-only');
END;

CREATE TRIGGER trg_contas_historico_log_sem_delete
BEFORE DELETE ON contas_historico_log
BEGIN
    SELECT RAISE(ABORT, 'contas_historico_log é append-only');
END;

-- ---------------------------------------------------------------------------
-- 3. Views analíticas de Configurações
-- ---------------------------------------------------------------------------

-- 3.1 vw_config_atual
CREATE VIEW vw_config_atual AS
SELECT
    c.chave,
    c.valor,
    CASE
        WHEN c.chave IN ('raiz_documentos', 'destino_versoes', 'arquivo_anotacoes') THEN 'caminho'
        WHEN c.chave IN ('ticker_visivel', 'frase_visivel', 'atalho_global_ativo', 'interface_compacto', 'interface_essencial', 'notificacoes_ligadas') THEN 'booleano'
        WHEN c.chave IN ('ultimo_backup', 'ultimo_aviso_vencimento') THEN 'data'
        ELSE 'texto'
    END AS tipo,
    COALESCE(
        (
            SELECT l.registrado_em
            FROM app_config_log l
            WHERE l.chave = c.chave
            ORDER BY l.registrado_em DESC, l.id DESC
            LIMIT 1
        ),
        strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    ) AS atualizado_em
FROM app_config c;

-- 3.2 vw_config_versoes
CREATE VIEW vw_config_versoes AS
SELECT
    id,
    chave,
    operacao,
    CASE WHEN operacao = 'delete' THEN NULL ELSE valor END AS valor,
    registrado_em AS vigente_de,
    LEAD(registrado_em) OVER (PARTITION BY chave ORDER BY registrado_em, id) AS vigente_ate
FROM app_config_log;

-- 3.3 vw_config_alteracoes_mensal
CREATE VIEW vw_config_alteracoes_mensal AS
SELECT
    substr(registrado_em, 1, 7) || '-01' AS competencia,
    chave,
    CAST(COUNT(*) AS INTEGER) AS alteracoes
FROM app_config_log
WHERE operacao <> 'snapshot_inicial'
GROUP BY substr(registrado_em, 1, 7) || '-01', chave;

-- 3.4 vw_backups_mensal
CREATE VIEW vw_backups_mensal AS
WITH backups AS (
    SELECT
        id,
        COALESCE(strftime('%Y-%m-%dT%H:%M:%fZ', valor), valor) AS bkp_em,
        substr(COALESCE(strftime('%Y-%m-%dT%H:%M:%fZ', valor), valor), 1, 7) || '-01' AS competencia
    FROM app_config_log
    WHERE chave = 'ultimo_backup'
      AND operacao <> 'delete'
      AND valor IS NOT NULL
      AND valor <> ''
),
com_lag AS (
    SELECT
        competencia,
        bkp_em,
        CAST(julianday(bkp_em) - julianday(LAG(bkp_em) OVER (PARTITION BY competencia ORDER BY bkp_em, id)) AS INTEGER) AS intervalo_dias
    FROM backups
)
SELECT
    competencia,
    CAST(COUNT(*) AS INTEGER) AS backups,
    MIN(bkp_em) AS primeiro_em,
    MAX(bkp_em) AS ultimo_em,
    MAX(intervalo_dias) AS maior_intervalo_dias
FROM com_lag
GROUP BY competencia;

-- 3.5 vw_seguranca_versoes
CREATE VIEW vw_seguranca_versoes AS
SELECT
    id,
    operacao,
    ativo,
    iteracoes,
    minutos_auto_trava,
    senha_trocada,
    registrado_em AS vigente_de,
    LEAD(registrado_em) OVER (ORDER BY registrado_em, id) AS vigente_ate
FROM seguranca_log;

-- 3.6 vw_materializacoes
CREATE VIEW vw_materializacoes AS
WITH lotes AS (
    SELECT
        materializado_em,
        competencia_ano,
        competencia_mes,
        MIN(id) AS min_id,
        MAX(id) AS max_id,
        COUNT(*) AS contas,
        COALESCE(SUM(valor_centavos), 0) AS total_centavos,
        COALESCE(SUM(previsto_centavos), 0) AS previsto_centavos
    FROM contas_historico_log
    WHERE operacao IN ('snapshot_inicial', 'insert')
    GROUP BY materializado_em, competencia_ano, competencia_mes
),
com_prev AS (
    SELECT
        l.*,
        COALESCE(
            LAG(l.max_id) OVER (
                PARTITION BY l.competencia_ano, l.competencia_mes
                ORDER BY l.min_id
            ),
            0
        ) AS prev_max_id
    FROM lotes l
),
com_substituicoes AS (
    SELECT
        cp.materializado_em,
        cp.competencia_ano,
        cp.competencia_mes,
        cp.contas,
        cp.total_centavos,
        cp.previsto_centavos,
        (
            SELECT COUNT(*)
            FROM contas_historico_log d
            WHERE d.operacao = 'delete'
              AND d.competencia_ano = cp.competencia_ano
              AND d.competencia_mes = cp.competencia_mes
              AND d.id > cp.prev_max_id
              AND d.id < cp.min_id
        ) AS substituiu_contas
    FROM com_prev cp
)
SELECT
    s.materializado_em,
    printf('%04d-%02d-01', CAST(s.competencia_ano AS INTEGER), m.mes) AS competencia,
    CAST(s.competencia_ano AS INTEGER) AS ano,
    m.mes,
    CAST(s.contas AS INTEGER) AS contas,
    CAST(s.total_centavos AS INTEGER) AS total_centavos,
    CAST(s.previsto_centavos AS INTEGER) AS previsto_centavos,
    CAST(s.substituiu_contas AS INTEGER) AS substituiu_contas
FROM com_substituicoes s
JOIN vw_dim_mes m ON m.sigla = s.competencia_mes;
