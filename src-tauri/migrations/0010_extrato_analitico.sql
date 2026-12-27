-- Camada analítica da Aba Extrato (sub-abas Extrato, Visão do Ano e
-- Anotações). Mesma regra da 0009: só acrescenta — nenhum dado é reescrito e
-- nenhuma tela lê daqui. Dinheiro sai em centavos INTEGER e competência como
-- data ISO 'AAAA-MM-01'.

-- ---------------------------------------------------------------------------
-- 1. Centavos inteiros nas tabelas operacionais da 0001 (anteriores à regra
--    typeof da 0007/0008). SQLite não tem ADD CONSTRAINT; o gatilho dá a
--    mesma garantia sem recriar tabela.
-- ---------------------------------------------------------------------------
CREATE TRIGGER trg_conta_overrides_centavos_ins
BEFORE INSERT ON conta_overrides
WHEN (NEW.valor_centavos IS NOT NULL AND typeof(NEW.valor_centavos) <> 'integer')
  OR (NEW.previsto_centavos IS NOT NULL AND typeof(NEW.previsto_centavos) <> 'integer')
BEGIN
    SELECT RAISE(ABORT, 'conta_overrides: centavos precisam ser inteiros');
END;

CREATE TRIGGER trg_conta_overrides_centavos_upd
BEFORE UPDATE ON conta_overrides
WHEN (NEW.valor_centavos IS NOT NULL AND typeof(NEW.valor_centavos) <> 'integer')
  OR (NEW.previsto_centavos IS NOT NULL AND typeof(NEW.previsto_centavos) <> 'integer')
BEGIN
    SELECT RAISE(ABORT, 'conta_overrides: centavos precisam ser inteiros');
END;

CREATE TRIGGER trg_lancamentos_avulsos_centavos_ins
BEFORE INSERT ON lancamentos_avulsos
WHEN typeof(NEW.valor_centavos) <> 'integer'
BEGIN
    SELECT RAISE(ABORT, 'lancamentos_avulsos: centavos precisam ser inteiros');
END;

CREATE TRIGGER trg_lancamentos_avulsos_centavos_upd
BEFORE UPDATE ON lancamentos_avulsos
WHEN typeof(NEW.valor_centavos) <> 'integer'
BEGIN
    SELECT RAISE(ABORT, 'lancamentos_avulsos: centavos precisam ser inteiros');
END;

CREATE TRIGGER trg_valores_extraidos_centavos_ins
BEFORE INSERT ON valores_extraidos
WHEN (NEW.valor_centavos IS NOT NULL AND typeof(NEW.valor_centavos) <> 'integer')
  OR (NEW.desconto_valor_centavos IS NOT NULL AND typeof(NEW.desconto_valor_centavos) <> 'integer')
BEGIN
    SELECT RAISE(ABORT, 'valores_extraidos: centavos precisam ser inteiros');
END;

CREATE TRIGGER trg_valores_extraidos_centavos_upd
BEFORE UPDATE ON valores_extraidos
WHEN (NEW.valor_centavos IS NOT NULL AND typeof(NEW.valor_centavos) <> 'integer')
  OR (NEW.desconto_valor_centavos IS NOT NULL AND typeof(NEW.desconto_valor_centavos) <> 'integer')
BEGIN
    SELECT RAISE(ABORT, 'valores_extraidos: centavos precisam ser inteiros');
END;

-- ---------------------------------------------------------------------------
-- 2. Trilha imutável. `data_save` faz upsert e sobrescreve o valor anterior;
--    remover um avulso apaga a linha. Os logs abaixo guardam toda versão,
--    alimentados por gatilho (nenhum comando Rust precisa lembrar de gravar)
--    e recusam UPDATE/DELETE.
-- ---------------------------------------------------------------------------
CREATE TABLE conta_overrides_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    conta_id TEXT NOT NULL,
    operacao TEXT NOT NULL CHECK (operacao IN ('snapshot_inicial','insert','update','delete')),
    valor_centavos INTEGER CHECK (valor_centavos IS NULL OR typeof(valor_centavos) = 'integer'),
    previsto_centavos INTEGER CHECK (previsto_centavos IS NULL OR typeof(previsto_centavos) = 'integer'),
    status TEXT,
    observacao TEXT,
    vencimento TEXT,
    registrado_em TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_conta_overrides_log_conta ON conta_overrides_log(conta_id, registrado_em);

-- Estado de hoje vira a primeira versão, datada de quando foi gravado.
INSERT INTO conta_overrides_log
    (conta_id, operacao, valor_centavos, previsto_centavos, status, observacao, vencimento, registrado_em)
SELECT id, 'snapshot_inicial', valor_centavos, previsto_centavos, status, observacao, vencimento, atualizado_em
FROM conta_overrides
ORDER BY atualizado_em, id;

CREATE TRIGGER trg_conta_overrides_log_ins
AFTER INSERT ON conta_overrides
BEGIN
    INSERT INTO conta_overrides_log
        (conta_id, operacao, valor_centavos, previsto_centavos, status, observacao, vencimento, registrado_em)
    VALUES (NEW.id, 'insert', NEW.valor_centavos, NEW.previsto_centavos, NEW.status, NEW.observacao,
            NEW.vencimento, NEW.atualizado_em);
END;

CREATE TRIGGER trg_conta_overrides_log_upd
AFTER UPDATE ON conta_overrides
BEGIN
    INSERT INTO conta_overrides_log
        (conta_id, operacao, valor_centavos, previsto_centavos, status, observacao, vencimento, registrado_em)
    VALUES (NEW.id, 'update', NEW.valor_centavos, NEW.previsto_centavos, NEW.status, NEW.observacao,
            NEW.vencimento, NEW.atualizado_em);
END;

CREATE TRIGGER trg_conta_overrides_log_del
AFTER DELETE ON conta_overrides
BEGIN
    INSERT INTO conta_overrides_log
        (conta_id, operacao, valor_centavos, previsto_centavos, status, observacao, vencimento)
    VALUES (OLD.id, 'delete', OLD.valor_centavos, OLD.previsto_centavos, OLD.status, OLD.observacao,
            OLD.vencimento);
END;

CREATE TRIGGER trg_conta_overrides_log_imutavel_upd
BEFORE UPDATE ON conta_overrides_log
BEGIN
    SELECT RAISE(ABORT, 'conta_overrides_log é append-only');
END;

CREATE TRIGGER trg_conta_overrides_log_imutavel_del
BEFORE DELETE ON conta_overrides_log
BEGIN
    SELECT RAISE(ABORT, 'conta_overrides_log é append-only');
END;

CREATE TABLE lancamentos_avulsos_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    avulso_id TEXT NOT NULL,
    operacao TEXT NOT NULL CHECK (operacao IN ('snapshot_inicial','insert','update','delete')),
    categoria TEXT NOT NULL,
    valor_centavos INTEGER NOT NULL CHECK (typeof(valor_centavos) = 'integer'),
    ano TEXT NOT NULL,
    mes TEXT NOT NULL,
    descricao TEXT,
    criado_em TEXT NOT NULL,
    registrado_em TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_lancamentos_avulsos_log_avulso ON lancamentos_avulsos_log(avulso_id, registrado_em);

INSERT INTO lancamentos_avulsos_log
    (avulso_id, operacao, categoria, valor_centavos, ano, mes, descricao, criado_em, registrado_em)
SELECT id, 'snapshot_inicial', categoria, valor_centavos, ano, mes, descricao, criado_em, criado_em
FROM lancamentos_avulsos
ORDER BY criado_em, id;

CREATE TRIGGER trg_lancamentos_avulsos_log_ins
AFTER INSERT ON lancamentos_avulsos
BEGIN
    INSERT INTO lancamentos_avulsos_log
        (avulso_id, operacao, categoria, valor_centavos, ano, mes, descricao, criado_em)
    VALUES (NEW.id, 'insert', NEW.categoria, NEW.valor_centavos, NEW.ano, NEW.mes, NEW.descricao, NEW.criado_em);
END;

CREATE TRIGGER trg_lancamentos_avulsos_log_upd
AFTER UPDATE ON lancamentos_avulsos
BEGIN
    INSERT INTO lancamentos_avulsos_log
        (avulso_id, operacao, categoria, valor_centavos, ano, mes, descricao, criado_em)
    VALUES (NEW.id, 'update', NEW.categoria, NEW.valor_centavos, NEW.ano, NEW.mes, NEW.descricao, NEW.criado_em);
END;

CREATE TRIGGER trg_lancamentos_avulsos_log_del
AFTER DELETE ON lancamentos_avulsos
BEGIN
    INSERT INTO lancamentos_avulsos_log
        (avulso_id, operacao, categoria, valor_centavos, ano, mes, descricao, criado_em)
    VALUES (OLD.id, 'delete', OLD.categoria, OLD.valor_centavos, OLD.ano, OLD.mes, OLD.descricao, OLD.criado_em);
END;

CREATE TRIGGER trg_lancamentos_avulsos_log_imutavel_upd
BEFORE UPDATE ON lancamentos_avulsos_log
BEGIN
    SELECT RAISE(ABORT, 'lancamentos_avulsos_log é append-only');
END;

CREATE TRIGGER trg_lancamentos_avulsos_log_imutavel_del
BEFORE DELETE ON lancamentos_avulsos_log
BEGIN
    SELECT RAISE(ABORT, 'lancamentos_avulsos_log é append-only');
END;

-- ---------------------------------------------------------------------------
-- 3. Views. Competência fora do padrão sai NULL — nunca inventada.
-- ---------------------------------------------------------------------------

-- Dimensão de mês: 'MAR' ↔ 3, reaproveitável como tabela de junção no Power BI.
CREATE VIEW vw_dim_mes AS
SELECT column1 AS sigla, column2 AS mes FROM (VALUES
    ('JAN',1),('FEV',2),('MAR',3),('ABR',4),('MAI',5),('JUN',6),
    ('JUL',7),('AGO',8),('SET',9),('OUT',10),('NOV',11),('DEZ',12));

-- Avulsos com competência ISO e o ajuste manual (data_save) já aplicado.
CREATE VIEW vw_avulsos_competencia AS
SELECT
    a.id,
    a.categoria,
    a.descricao,
    CAST(a.ano AS INTEGER) AS ano,
    m.mes,
    printf('%04d-%02d-01', CAST(a.ano AS INTEGER), m.mes) AS competencia,
    a.valor_centavos,
    COALESCE(o.valor_centavos, a.valor_centavos) AS valor_ajustado_centavos,
    o.status,
    CASE WHEN lower(trim(COALESCE(o.status, ''))) = 'pago' THEN 1 ELSE 0 END AS pago,
    a.criado_em
FROM lancamentos_avulsos a
JOIN vw_dim_mes m ON m.sigla = a.mes
LEFT JOIN conta_overrides o ON o.id = a.id;

CREATE VIEW vw_avulsos_mensais AS
SELECT
    competencia,
    ano,
    mes,
    categoria,
    COUNT(*) AS lancamentos,
    SUM(valor_ajustado_centavos) AS total_centavos
FROM vw_avulsos_competencia
GROUP BY competencia, ano, mes, categoria;

-- Ajustes manuais do Extrato. O id é polimórfico (chave_grupo ou avulso), por
-- isso não há FK: a competência é lida do próprio id ('chave|AAAA-MM|pN') ou,
-- no avulso, da tabela de avulsos. Override de avulso removido é mantido de
-- propósito (avulso_restaurar o reaproveita) e aparece com avulso_existe = 0.
CREATE VIEW vw_extrato_ajustes AS
WITH base AS (
    SELECT
        o.*,
        CASE
            WHEN o.id LIKE 'avulso:%' THEN 'avulso'
            WHEN o.id LIKE 'nao-classificado|%' THEN 'nao_classificado'
            WHEN o.id LIKE 'outros:%' THEN 'outros'
            ELSE 'conta'
        END AS tipo,
        CASE WHEN instr(o.id, '|') > 0 THEN substr(o.id, instr(o.id, '|') + 1) END AS resto
    FROM conta_overrides o
),
comp AS (
    SELECT
        b.*,
        CASE
            WHEN b.tipo IN ('conta', 'outros')
             AND substr(b.resto, 1, 7) GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]'
             AND CAST(substr(b.resto, 6, 2) AS INTEGER) BETWEEN 1 AND 12
            THEN substr(b.resto, 1, 7)
        END AS aaaa_mm
    FROM base b
),
resolvido AS (
    SELECT
        c.*,
        COALESCE(CAST(substr(c.aaaa_mm, 1, 4) AS INTEGER), av.ano) AS ano_n,
        COALESCE(CAST(substr(c.aaaa_mm, 6, 2) AS INTEGER), av.mes) AS mes_n,
        av.id AS avulso_encontrado
    FROM comp c
    LEFT JOIN vw_avulsos_competencia av ON c.tipo = 'avulso' AND av.id = c.id
)
SELECT
    r.id AS conta_id,
    r.tipo,
    CASE WHEN r.tipo = 'conta' THEN substr(r.id, 1, instr(r.id, '|') - 1) END AS entidade_chave,
    r.ano_n AS ano,
    r.mes_n AS mes,
    CASE WHEN r.ano_n IS NOT NULL AND r.mes_n IS NOT NULL
         THEN printf('%04d-%02d-01', r.ano_n, r.mes_n) END AS competencia,
    CASE WHEN r.aaaa_mm IS NOT NULL AND substr(r.resto, 8, 2) = '|p'
         THEN CAST(substr(r.resto, 10) AS INTEGER) END AS parcela,
    r.valor_centavos,
    r.previsto_centavos,
    r.status,
    CASE WHEN lower(trim(COALESCE(r.status, ''))) = 'pago' THEN 1 ELSE 0 END AS pago,
    r.vencimento,
    r.observacao,
    CASE WHEN r.tipo = 'avulso' THEN (r.avulso_encontrado IS NOT NULL) END AS avulso_existe,
    r.atualizado_em
FROM resolvido r;

-- Cache do extrator com competência lida do caminho 'aaaa/contas/mmm/...'
-- (a mesma pasta física que define a competência no scanner).
CREATE VIEW vw_extracao_arquivos AS
SELECT
    v.chave_relativa,
    v.arquivo,
    CASE WHEN m.mes IS NOT NULL THEN CAST(substr(v.chave_relativa, 1, 4) AS INTEGER) END AS ano,
    m.mes,
    CASE WHEN m.mes IS NOT NULL
         THEN printf('%04d-%02d-01', CAST(substr(v.chave_relativa, 1, 4) AS INTEGER), m.mes) END AS competencia,
    v.valor_centavos,
    v.confianca,
    v.motivo,
    v.vencimento,
    v.desconto_valor_centavos,
    v.desconto_ate,
    v.tamanho_bytes,
    v.schema_extrator,
    v.atualizado_em
FROM valores_extraidos v
LEFT JOIN vw_dim_mes m
       ON substr(v.chave_relativa, 1, 4) GLOB '[0-9][0-9][0-9][0-9]'
      AND substr(v.chave_relativa, 5, 8) = '/contas/'
      AND substr(v.chave_relativa, 16, 1) = '/'
      AND m.sigla = upper(substr(v.chave_relativa, 13, 3));

-- Qualidade da leitura de PDF por competência: quanto veio com confiança alta.
CREATE VIEW vw_extracao_qualidade_mensal AS
SELECT
    competencia,
    ano,
    mes,
    COUNT(*) AS arquivos,
    SUM(CASE WHEN confianca = 'alta' THEN 1 ELSE 0 END) AS confianca_alta,
    SUM(CASE WHEN confianca = 'baixa' THEN 1 ELSE 0 END) AS confianca_baixa,
    SUM(CASE WHEN confianca = 'nenhuma' THEN 1 ELSE 0 END) AS confianca_nenhuma,
    SUM(CASE WHEN valor_centavos IS NULL THEN 1 ELSE 0 END) AS sem_valor,
    MAX(atualizado_em) AS ultima_extracao
FROM vw_extracao_arquivos
WHERE competencia IS NOT NULL
GROUP BY competencia, ano, mes;

-- Visão do Ano analítica: pago × pendente por competência, sobre o snapshot.
-- `sem_valor` segue TotalMes.pendentes (conta sem valor, não conta não paga).
CREATE VIEW vw_status_pagamento_mensal AS
SELECT
    competencia,
    ano,
    mes,
    COUNT(*) AS contas,
    SUM(pago) AS pagas,
    COUNT(*) - SUM(pago) AS pendentes,
    SUM(CASE WHEN valor_centavos IS NULL THEN 1 ELSE 0 END) AS sem_valor,
    COALESCE(SUM(valor_centavos), 0) AS total_centavos,
    COALESCE(SUM(CASE WHEN pago = 1 THEN valor_centavos END), 0) AS pago_centavos,
    MAX(materializado_em) AS materializado_em
FROM (
    SELECT c.*, CASE WHEN lower(trim(COALESCE(c.status, ''))) = 'pago' THEN 1 ELSE 0 END AS pago
    FROM vw_contas_competencia c
)
GROUP BY competencia, ano, mes;
