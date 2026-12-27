-- Camada analítica da Aba Orçamentos (Capacidade de Aporte + Orçado ×
-- Realizado). Nenhum caminho ao vivo lê daqui: a tela continua em
-- `orcamento_read` + `scan_month`..
-- Dinheiro sempre em centavos INTEGER; competência sempre data ISO.

-- ---------------------------------------------------------------------------
-- 1. Categoria canônica. `orcamento_save` já apara e recusa vazio; o gatilho
--    é a segunda barreira ("Mercado" e " Mercado" seriam duas metas e duas
--    linhas no Power BI). O banco real foi conferido antes: 0 violações.
-- ---------------------------------------------------------------------------
CREATE TRIGGER trg_orcamento_metas_categoria_ins
BEFORE INSERT ON orcamento_metas
WHEN NEW.categoria IS NULL OR NEW.categoria = '' OR NEW.categoria <> trim(NEW.categoria)
BEGIN
    SELECT RAISE(ABORT, 'orcamento_metas: categoria vazia ou com espaço nas pontas');
END;

CREATE TRIGGER trg_orcamento_metas_categoria_upd
BEFORE UPDATE OF categoria ON orcamento_metas
WHEN NEW.categoria IS NULL OR NEW.categoria = '' OR NEW.categoria <> trim(NEW.categoria)
BEGIN
    SELECT RAISE(ABORT, 'orcamento_metas: categoria vazia ou com espaço nas pontas');
END;

-- ---------------------------------------------------------------------------
-- 2. Trilha imutável. Meta e receita são upsert sem data: trocar a meta de
--    Mercado apagava a anterior, e um mês passado passava a ser comparado
--    com a meta de hoje. Os logs guardam cada versão com o instante, por
--    gatilho, e recusam UPDATE/DELETE.
-- ---------------------------------------------------------------------------
CREATE TABLE orcamento_metas_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    categoria TEXT NOT NULL,
    operacao TEXT NOT NULL CHECK (operacao IN ('snapshot_inicial','insert','update','delete')),
    valor_centavos INTEGER NOT NULL CHECK (typeof(valor_centavos) = 'integer' AND valor_centavos >= 0),
    registrado_em TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_orcamento_metas_log_categoria ON orcamento_metas_log(categoria, registrado_em);

CREATE TABLE orcamento_receita_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    operacao TEXT NOT NULL CHECK (operacao IN ('snapshot_inicial','insert','update','delete')),
    valor_centavos INTEGER NOT NULL CHECK (typeof(valor_centavos) = 'integer' AND valor_centavos >= 0),
    registrado_em TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_orcamento_receita_log_registrado ON orcamento_receita_log(registrado_em);

-- As tabelas não têm data: o estado de hoje entra como `snapshot_inicial`,
-- datado da migração. As views o marcam como retroativo nos meses anteriores.
INSERT INTO orcamento_metas_log (categoria, operacao, valor_centavos)
SELECT categoria, 'snapshot_inicial', valor_centavos FROM orcamento_metas ORDER BY categoria;

INSERT INTO orcamento_receita_log (operacao, valor_centavos)
SELECT 'snapshot_inicial', valor_centavos FROM orcamento_receita;

CREATE TRIGGER trg_orcamento_metas_log_ins
AFTER INSERT ON orcamento_metas
BEGIN
    INSERT INTO orcamento_metas_log (categoria, operacao, valor_centavos)
    VALUES (NEW.categoria, 'insert', NEW.valor_centavos);
END;

-- Regravar o mesmo valor não é versão nova.
CREATE TRIGGER trg_orcamento_metas_log_upd
AFTER UPDATE ON orcamento_metas
WHEN OLD.valor_centavos IS NOT NEW.valor_centavos OR OLD.categoria IS NOT NEW.categoria
BEGIN
    INSERT INTO orcamento_metas_log (categoria, operacao, valor_centavos)
    VALUES (NEW.categoria, 'update', NEW.valor_centavos);
END;

CREATE TRIGGER trg_orcamento_metas_log_del
AFTER DELETE ON orcamento_metas
BEGIN
    INSERT INTO orcamento_metas_log (categoria, operacao, valor_centavos)
    VALUES (OLD.categoria, 'delete', OLD.valor_centavos);
END;

CREATE TRIGGER trg_orcamento_metas_log_imutavel_upd
BEFORE UPDATE ON orcamento_metas_log
BEGIN
    SELECT RAISE(ABORT, 'orcamento_metas_log é append-only');
END;

CREATE TRIGGER trg_orcamento_metas_log_imutavel_del
BEFORE DELETE ON orcamento_metas_log
BEGIN
    SELECT RAISE(ABORT, 'orcamento_metas_log é append-only');
END;

CREATE TRIGGER trg_orcamento_receita_log_ins
AFTER INSERT ON orcamento_receita
BEGIN
    INSERT INTO orcamento_receita_log (operacao, valor_centavos) VALUES ('insert', NEW.valor_centavos);
END;

CREATE TRIGGER trg_orcamento_receita_log_upd
AFTER UPDATE ON orcamento_receita
WHEN OLD.valor_centavos IS NOT NEW.valor_centavos
BEGIN
    INSERT INTO orcamento_receita_log (operacao, valor_centavos) VALUES ('update', NEW.valor_centavos);
END;

CREATE TRIGGER trg_orcamento_receita_log_del
AFTER DELETE ON orcamento_receita
BEGIN
    INSERT INTO orcamento_receita_log (operacao, valor_centavos) VALUES ('delete', OLD.valor_centavos);
END;

CREATE TRIGGER trg_orcamento_receita_log_imutavel_upd
BEFORE UPDATE ON orcamento_receita_log
BEGIN
    SELECT RAISE(ABORT, 'orcamento_receita_log é append-only');
END;

CREATE TRIGGER trg_orcamento_receita_log_imutavel_del
BEFORE DELETE ON orcamento_receita_log
BEGIN
    SELECT RAISE(ABORT, 'orcamento_receita_log é append-only');
END;

-- ---------------------------------------------------------------------------
-- 3. Views.
-- ---------------------------------------------------------------------------

-- Uma linha por versão de meta, com o intervalo em que valeu. `delete` fecha
-- a vigência: `valor_centavos` vira NULL (sem meta), o valor apagado fica no log.
CREATE VIEW vw_orcamento_metas_versoes AS
SELECT
    id,
    categoria,
    operacao,
    CASE WHEN operacao = 'delete' THEN NULL ELSE valor_centavos END AS valor_centavos,
    registrado_em AS vigente_de,
    LEAD(registrado_em) OVER (PARTITION BY categoria ORDER BY registrado_em, id) AS vigente_ate
FROM orcamento_metas_log;

CREATE VIEW vw_orcamento_receita_versoes AS
SELECT
    id,
    operacao,
    CASE WHEN operacao = 'delete' THEN NULL ELSE valor_centavos END AS valor_centavos,
    registrado_em AS vigente_de,
    LEAD(registrado_em) OVER (ORDER BY registrado_em, id) AS vigente_ate
FROM orcamento_receita_log;

-- Orçado × Realizado por competência e categoria, a TabelaOrcamento em SQL.
-- A meta de cada mês é a última versão gravada ATÉ o fim dele. Mês anterior
-- a qualquer versão usa o `snapshot_inicial` (o que a tela faz hoje) com
-- `meta_retroativa = 1`; nunca inventa data. Realizado vem do snapshot
-- `contas_historico`, categoria vazia vira 'Outros' (mesma regra da tela), e
-- `status` repete `statusDe` de `lib/orcamento.ts` em aritmética inteira.
CREATE VIEW vw_orcamento_competencia AS
WITH competencias AS (
    SELECT competencia, ano, mes, date(competencia, '+1 month') AS fim FROM vw_gastos_mensais
),
realizado AS (
    SELECT
        competencia,
        COALESCE(NULLIF(trim(categoria), ''), 'Outros') AS categoria,
        SUM(valor_centavos) AS realizado_centavos,
        MAX(materializado_em) AS materializado_em
    FROM vw_contas_competencia
    GROUP BY 1, 2
    HAVING COUNT(valor_centavos) > 0
),
versao AS (
    SELECT
        c.competencia,
        c.fim,
        k.categoria,
        COALESCE(
            (SELECT l.id FROM orcamento_metas_log l
              WHERE l.categoria = k.categoria AND l.registrado_em < c.fim
              ORDER BY l.registrado_em DESC, l.id DESC LIMIT 1),
            (SELECT l.id FROM orcamento_metas_log l
              WHERE l.categoria = k.categoria AND l.operacao = 'snapshot_inicial'
              ORDER BY l.id LIMIT 1)
        ) AS versao_id
    FROM competencias c
    CROSS JOIN (SELECT DISTINCT categoria FROM orcamento_metas_log) k
),
meta AS (
    SELECT
        v.competencia,
        v.categoria,
        l.valor_centavos AS orcado_centavos,
        l.registrado_em AS meta_registrada_em,
        CASE WHEN l.registrado_em >= v.fim THEN 1 ELSE 0 END AS meta_retroativa
    FROM versao v
    JOIN orcamento_metas_log l ON l.id = v.versao_id
    WHERE l.operacao <> 'delete'
),
chaves AS (
    SELECT competencia, categoria FROM meta
    UNION
    SELECT competencia, categoria FROM realizado
),
linhas AS (
    SELECT
        ch.competencia,
        ch.categoria,
        m.orcado_centavos,
        COALESCE(r.realizado_centavos, 0) AS realizado_centavos,
        m.meta_retroativa,
        m.meta_registrada_em,
        r.materializado_em
    FROM chaves ch
    LEFT JOIN meta m ON m.competencia = ch.competencia AND m.categoria = ch.categoria
    LEFT JOIN realizado r ON r.competencia = ch.competencia AND r.categoria = ch.categoria
)
SELECT
    competencia,
    CAST(substr(competencia, 1, 4) AS INTEGER) AS ano,
    CAST(substr(competencia, 6, 2) AS INTEGER) AS mes,
    categoria,
    orcado_centavos,
    realizado_centavos,
    CASE WHEN orcado_centavos IS NULL THEN NULL ELSE orcado_centavos - realizado_centavos END AS saldo_centavos,
    CASE WHEN orcado_centavos > 0 THEN (realizado_centavos * 100) / orcado_centavos END AS percentual,
    CASE
        WHEN orcado_centavos IS NULL THEN 'sem'
        WHEN realizado_centavos <= 0 THEN 'ok'
        WHEN realizado_centavos >= orcado_centavos THEN 'estourou'
        WHEN realizado_centavos * 5 >= orcado_centavos * 4 THEN 'alerta'
        ELSE 'ok'
    END AS status,
    meta_retroativa,
    meta_registrada_em,
    materializado_em
FROM linhas;

-- Capacidade de Aporte por competência: receita vigente no mês − tudo o que
-- o mês gastou (pago + pendente), a mesma conta do card. Resumo do status
-- das categorias para série temporal de disciplina de orçamento.
CREATE VIEW vw_orcamento_mensal AS
WITH receita AS (
    SELECT
        g.competencia,
        COALESCE(
            (SELECT l.id FROM orcamento_receita_log l
              WHERE l.registrado_em < date(g.competencia, '+1 month')
              ORDER BY l.registrado_em DESC, l.id DESC LIMIT 1),
            (SELECT l.id FROM orcamento_receita_log l
              WHERE l.operacao = 'snapshot_inicial' ORDER BY l.id LIMIT 1)
        ) AS versao_id
    FROM vw_gastos_mensais g
)
SELECT
    g.competencia,
    g.ano,
    g.mes,
    CASE WHEN l.operacao = 'delete' THEN NULL ELSE l.valor_centavos END AS receita_prevista_centavos,
    CASE WHEN l.registrado_em >= date(g.competencia, '+1 month') THEN 1 ELSE 0 END AS receita_retroativa,
    g.total_centavos AS realizado_centavos,
    CASE WHEN l.operacao = 'delete' THEN NULL ELSE l.valor_centavos - g.total_centavos END AS capacidade_aporte_centavos,
    (SELECT SUM(o.orcado_centavos) FROM vw_orcamento_competencia o WHERE o.competencia = g.competencia)
        AS orcado_total_centavos,
    (SELECT COUNT(*) FROM vw_orcamento_competencia o
      WHERE o.competencia = g.competencia AND o.status = 'estourou') AS categorias_estouradas,
    (SELECT COUNT(*) FROM vw_orcamento_competencia o
      WHERE o.competencia = g.competencia AND o.status = 'alerta') AS categorias_alerta,
    (SELECT COUNT(*) FROM vw_orcamento_competencia o
      WHERE o.competencia = g.competencia AND o.status = 'sem') AS categorias_sem_meta,
    g.materializado_em
FROM vw_gastos_mensais g
LEFT JOIN receita r ON r.competencia = g.competencia
LEFT JOIN orcamento_receita_log l ON l.id = r.versao_id;
