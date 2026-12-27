-- 0028: Painel de Metas — alvos, ciclos de viagem, destinos das posições da
-- carteira, cobertura do CDI diário e histórico da Focus (IPCA 12m).
-- Spec:

-- 1. Alvos e premissas (uma linha fixa). O aporte é preferência de tela: fica fora do log.
CREATE TABLE painel_alvos (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    casa_alvo_centavos INTEGER
        CHECK (casa_alvo_centavos IS NULL OR (typeof(casa_alvo_centavos) = 'integer' AND casa_alvo_centavos BETWEEN 1 AND 1000000000000)),
    milhao_meta_centavos INTEGER NOT NULL DEFAULT 100000000
        CHECK (typeof(milhao_meta_centavos) = 'integer' AND milhao_meta_centavos BETWEEN 1 AND 1000000000000),
    aporte_mensal_centavos INTEGER NOT NULL DEFAULT 500000
        CHECK (typeof(aporte_mensal_centavos) = 'integer' AND aporte_mensal_centavos BETWEEN 0 AND 1000000000000),
    idade_anos INTEGER NOT NULL DEFAULT 30
        CHECK (typeof(idade_anos) = 'integer' AND idade_anos BETWEEN 0 AND 120),
    projecao_cdi_bp INTEGER NOT NULL DEFAULT 10000
        CHECK (typeof(projecao_cdi_bp) = 'integer' AND projecao_cdi_bp BETWEEN 1 AND 30000),
    atualizado_em TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
INSERT INTO painel_alvos (id) VALUES (1);

CREATE TRIGGER trg_painel_alvos_sem_delete BEFORE DELETE ON painel_alvos
BEGIN SELECT RAISE(ABORT, 'painel_alvos tem sempre uma linha'); END;

CREATE TABLE painel_alvos_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    operacao TEXT NOT NULL CHECK (operacao IN ('snapshot_inicial','update')),
    casa_alvo_centavos INTEGER CHECK (casa_alvo_centavos IS NULL OR typeof(casa_alvo_centavos) = 'integer'),
    milhao_meta_centavos INTEGER NOT NULL CHECK (typeof(milhao_meta_centavos) = 'integer'),
    idade_anos INTEGER NOT NULL CHECK (typeof(idade_anos) = 'integer'),
    projecao_cdi_bp INTEGER NOT NULL CHECK (typeof(projecao_cdi_bp) = 'integer'),
    registrado_em TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
INSERT INTO painel_alvos_log (operacao, casa_alvo_centavos, milhao_meta_centavos, idade_anos, projecao_cdi_bp)
SELECT 'snapshot_inicial', casa_alvo_centavos, milhao_meta_centavos, idade_anos, projecao_cdi_bp FROM painel_alvos;

CREATE TRIGGER trg_painel_alvos_log_upd AFTER UPDATE ON painel_alvos
WHEN OLD.casa_alvo_centavos IS NOT NEW.casa_alvo_centavos OR OLD.milhao_meta_centavos IS NOT NEW.milhao_meta_centavos
  OR OLD.idade_anos IS NOT NEW.idade_anos OR OLD.projecao_cdi_bp IS NOT NEW.projecao_cdi_bp
BEGIN
    INSERT INTO painel_alvos_log (operacao, casa_alvo_centavos, milhao_meta_centavos, idade_anos, projecao_cdi_bp)
    VALUES ('update', NEW.casa_alvo_centavos, NEW.milhao_meta_centavos, NEW.idade_anos, NEW.projecao_cdi_bp);
END;

CREATE TRIGGER trg_painel_alvos_log_sem_update BEFORE UPDATE ON painel_alvos_log
BEGIN SELECT RAISE(ABORT, 'painel_alvos_log é append-only'); END;

CREATE TRIGGER trg_painel_alvos_log_sem_delete BEFORE DELETE ON painel_alvos_log
BEGIN SELECT RAISE(ABORT, 'painel_alvos_log é append-only'); END;

-- 2. Ciclos de viagem. Nunca DELETE: Desfazer marca excluido_em e reabre o anterior.
CREATE TABLE painel_viagens (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    alvo_centavos INTEGER
        CHECK (alvo_centavos IS NULL OR (typeof(alvo_centavos) = 'integer' AND alvo_centavos BETWEEN 1 AND 1000000000000)),
    data_alvo TEXT CHECK (data_alvo IS NULL OR (data_alvo GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]' AND date(data_alvo) IS data_alvo)),
    aberta_em TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    fechada_em TEXT,
    saldo_final_centavos INTEGER
        CHECK (saldo_final_centavos IS NULL OR (typeof(saldo_final_centavos) = 'integer' AND saldo_final_centavos >= 0)),
    excluido_em TEXT,
    atualizado_em TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    CHECK ((fechada_em IS NULL) = (saldo_final_centavos IS NULL)),
    CHECK (fechada_em IS NULL OR fechada_em >= aberta_em)
);

-- No máximo um ciclo aberto e vivo (a linha constante vira a chave única).
CREATE UNIQUE INDEX uq_painel_viagens_aberta ON painel_viagens ((fechada_em IS NULL))
    WHERE fechada_em IS NULL AND excluido_em IS NULL;

CREATE TRIGGER trg_painel_viagens_sem_delete BEFORE DELETE ON painel_viagens
BEGIN SELECT RAISE(ABORT, 'painel_viagens não apaga: use excluido_em'); END;

CREATE TABLE painel_viagens_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    viagem_id INTEGER NOT NULL REFERENCES painel_viagens (id),
    operacao TEXT NOT NULL CHECK (operacao IN ('abertura','alvo','fechamento','reabertura','exclusao')),
    alvo_centavos INTEGER, data_alvo TEXT, saldo_final_centavos INTEGER,
    registrado_em TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TRIGGER trg_painel_viagens_log_ins AFTER INSERT ON painel_viagens
BEGIN
    INSERT INTO painel_viagens_log (viagem_id, operacao, alvo_centavos, data_alvo, saldo_final_centavos)
    VALUES (NEW.id, 'abertura', NEW.alvo_centavos, NEW.data_alvo, NEW.saldo_final_centavos);
END;

CREATE TRIGGER trg_painel_viagens_log_upd AFTER UPDATE ON painel_viagens
WHEN OLD.alvo_centavos IS NOT NEW.alvo_centavos
  OR OLD.data_alvo IS NOT NEW.data_alvo
  OR OLD.fechada_em IS NOT NEW.fechada_em
  OR OLD.excluido_em IS NOT NEW.excluido_em
BEGIN
    INSERT INTO painel_viagens_log (viagem_id, operacao, alvo_centavos, data_alvo, saldo_final_centavos)
    VALUES (
        NEW.id,
        CASE
            WHEN OLD.fechada_em IS NULL AND NEW.fechada_em IS NOT NULL THEN 'fechamento'
            WHEN OLD.fechada_em IS NOT NULL AND NEW.fechada_em IS NULL THEN 'reabertura'
            WHEN OLD.excluido_em IS NULL AND NEW.excluido_em IS NOT NULL THEN 'exclusao'
            ELSE 'alvo'
        END,
        NEW.alvo_centavos,
        NEW.data_alvo,
        NEW.saldo_final_centavos
    );
END;

CREATE TRIGGER trg_painel_viagens_log_sem_update BEFORE UPDATE ON painel_viagens_log
BEGIN SELECT RAISE(ABORT, 'painel_viagens_log é append-only'); END;

CREATE TRIGGER trg_painel_viagens_log_sem_delete BEFORE DELETE ON painel_viagens_log
BEGIN SELECT RAISE(ABORT, 'painel_viagens_log é append-only'); END;

-- Insere o primeiro ciclo aberto após os gatilhos para registrar a abertura no log.
INSERT INTO painel_viagens DEFAULT VALUES;

-- 3. Ajustes sobre cada posição (destino ou % do CDI).
CREATE TABLE painel_posicoes (
    origem TEXT NOT NULL CHECK (origem IN ('ativo','livro')),
    chave TEXT NOT NULL CHECK (length(chave) > 0 AND chave = trim(chave)),
    destino TEXT CHECK (destino IS NULL OR destino IN ('reserva','casa','viagem','medio_prazo','milhao')),
    percentual_cdi_bp INTEGER
        CHECK (percentual_cdi_bp IS NULL OR (typeof(percentual_cdi_bp) = 'integer' AND percentual_cdi_bp BETWEEN 1 AND 30000)),
    criado_em TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    atualizado_em TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    PRIMARY KEY (origem, chave),
    CHECK (destino IS NOT NULL OR percentual_cdi_bp IS NOT NULL),
    CHECK (percentual_cdi_bp IS NULL OR (origem = 'livro' AND chave GLOB 'CDB:*'))
);

CREATE TABLE painel_posicoes_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    origem TEXT NOT NULL, chave TEXT NOT NULL,
    operacao TEXT NOT NULL CHECK (operacao IN ('insert','update','delete')),
    destino TEXT, percentual_cdi_bp INTEGER CHECK (percentual_cdi_bp IS NULL OR typeof(percentual_cdi_bp) = 'integer'),
    registrado_em TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_painel_posicoes_log_chave ON painel_posicoes_log (origem, chave, id);

CREATE TRIGGER trg_painel_posicoes_log_ins AFTER INSERT ON painel_posicoes
BEGIN
    INSERT INTO painel_posicoes_log (origem, chave, operacao, destino, percentual_cdi_bp)
    VALUES (NEW.origem, NEW.chave, 'insert', NEW.destino, NEW.percentual_cdi_bp);
END;

CREATE TRIGGER trg_painel_posicoes_log_upd AFTER UPDATE ON painel_posicoes
WHEN OLD.destino IS NOT NEW.destino OR OLD.percentual_cdi_bp IS NOT NEW.percentual_cdi_bp
BEGIN
    INSERT INTO painel_posicoes_log (origem, chave, operacao, destino, percentual_cdi_bp)
    VALUES (NEW.origem, NEW.chave, 'update', NEW.destino, NEW.percentual_cdi_bp);
END;

CREATE TRIGGER trg_painel_posicoes_log_del AFTER DELETE ON painel_posicoes
BEGIN
    INSERT INTO painel_posicoes_log (origem, chave, operacao, destino, percentual_cdi_bp)
    VALUES (OLD.origem, OLD.chave, 'delete', OLD.destino, OLD.percentual_cdi_bp);
END;

CREATE TRIGGER trg_painel_posicoes_log_sem_update BEFORE UPDATE ON painel_posicoes_log
BEGIN SELECT RAISE(ABORT, 'painel_posicoes_log é append-only'); END;

CREATE TRIGGER trg_painel_posicoes_log_sem_delete BEFORE DELETE ON painel_posicoes_log
BEGIN SELECT RAISE(ABORT, 'painel_posicoes_log é append-only'); END;

-- Integridade: exige existência na tabela mãe (ativo ou livro renda fixa).
CREATE TRIGGER trg_painel_posicoes_valida_posicao BEFORE INSERT ON painel_posicoes
WHEN NOT (
    (NEW.origem = 'ativo' AND EXISTS (SELECT 1 FROM portfolio_ativos WHERE id = NEW.chave))
    OR
    (NEW.origem = 'livro' AND EXISTS (SELECT 1 FROM portfolio_movimentacoes WHERE ativo_chave = NEW.chave AND classe_b3 = 'renda_fixa'))
)
BEGIN
    SELECT RAISE(ABORT, 'painel_posicoes: posição inexistente');
END;

-- Integridade: chave primária é imutável.
CREATE TRIGGER trg_painel_posicoes_bloqueia_chave BEFORE UPDATE OF origem, chave ON painel_posicoes
BEGIN
    SELECT RAISE(ABORT, 'painel_posicoes: chave primária não pode ser alterada');
END;

-- Integridade: remoção do ativo limpa os ajustes correspondentes.
CREATE TRIGGER trg_painel_posicoes_limpa_ativo AFTER DELETE ON portfolio_ativos
BEGIN
    DELETE FROM painel_posicoes WHERE origem = 'ativo' AND chave = OLD.id;
END;

-- 4. Cobertura do CDI diário (estado de cache; refazível).
CREATE TABLE painel_cdi_cobertura (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    coberto_desde TEXT CHECK (coberto_desde IS NULL OR (coberto_desde GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]' AND date(coberto_desde) IS coberto_desde)),
    coberto_ate   TEXT CHECK (coberto_ate   IS NULL OR (coberto_ate   GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]' AND date(coberto_ate)   IS coberto_ate)),
    atualizado_em TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    CHECK ((coberto_desde IS NULL) = (coberto_ate IS NULL)),
    CHECK (coberto_desde IS NULL OR coberto_desde <= coberto_ate)
);
INSERT INTO painel_cdi_cobertura (id) VALUES (1);

-- 5. Focus: expectativa de IPCA 12 meses (Olinda, ExpectativasMercadoInflacao12Meses). Só inclusão.
CREATE TABLE focus_ipca_12m (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    data_referencia TEXT NOT NULL
        CHECK (data_referencia GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]' AND date(data_referencia) IS data_referencia),
    suavizada INTEGER NOT NULL CHECK (suavizada IN (0, 1)),
    base_calculo INTEGER NOT NULL CHECK (base_calculo IN (0, 1)),
    mediana_micro_pct INTEGER NOT NULL
        CHECK (typeof(mediana_micro_pct) = 'integer' AND mediana_micro_pct BETWEEN -100000000 AND 1000000000),
    media_micro_pct INTEGER CHECK (media_micro_pct IS NULL OR typeof(media_micro_pct) = 'integer'),
    respondentes INTEGER CHECK (respondentes IS NULL OR (typeof(respondentes) = 'integer' AND respondentes >= 0)),
    fonte_url TEXT NOT NULL CHECK (fonte_url GLOB 'https://olinda.bcb.gov.br/*'),
    obtido_em TEXT NOT NULL
        CHECK (obtido_em GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]T[0-2][0-9]:[0-5][0-9]:[0-5][0-9]*Z'),
    UNIQUE (data_referencia, suavizada, base_calculo)
);

CREATE TRIGGER trg_focus_ipca_12m_sem_update BEFORE UPDATE ON focus_ipca_12m
BEGIN SELECT RAISE(ABORT, 'focus_ipca_12m é append-only'); END;

CREATE TRIGGER trg_focus_ipca_12m_sem_delete BEFORE DELETE ON focus_ipca_12m
BEGIN SELECT RAISE(ABORT, 'focus_ipca_12m é append-only'); END;

-- 6. Views analíticas e de exportação.

-- SCD tipo 2 de alvos e premissas.
CREATE VIEW vw_painel_alvos_versoes AS
SELECT
    operacao,
    casa_alvo_centavos,
    milhao_meta_centavos,
    idade_anos,
    projecao_cdi_bp,
    registrado_em AS vigente_de,
    LEAD(registrado_em) OVER (ORDER BY registrado_em, id) AS vigente_ate,
    id AS log_id
FROM painel_alvos_log;

-- Ciclos de viagem com situação resolvida e duração em dias.
CREATE VIEW vw_painel_viagens AS
SELECT
    CASE
        WHEN excluido_em IS NOT NULL THEN 'desfeita'
        WHEN fechada_em IS NOT NULL THEN 'fechada'
        ELSE 'aberta'
    END AS situacao,
    alvo_centavos,
    data_alvo,
    aberta_em,
    fechada_em,
    CAST(ROUND(julianday(COALESCE(fechada_em, strftime('%Y-%m-%dT%H:%M:%fZ','now'))) - julianday(aberta_em)) AS INTEGER) AS dias,
    saldo_final_centavos,
    excluido_em
FROM painel_viagens;

-- SCD tipo 2 de posições (destino e % do CDI). Delete encerra a vigência com NULL.
CREATE VIEW vw_painel_posicoes_versoes AS
SELECT
    origem,
    chave,
    operacao,
    CASE WHEN operacao = 'delete' THEN NULL ELSE destino END AS destino,
    CASE WHEN operacao = 'delete' THEN NULL ELSE percentual_cdi_bp END AS percentual_cdi_bp,
    registrado_em AS vigente_de,
    LEAD(registrado_em) OVER (PARTITION BY origem, chave ORDER BY registrado_em, id) AS vigente_ate,
    id AS log_id
FROM painel_posicoes_log;
