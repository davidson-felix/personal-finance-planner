-- Camada analítica da Aba Carteira (posições, sub-abas por classe, Patrimônio
-- Alocado, Radar de Alocação, Aporte Recomendado). Nenhum caminho ao vivo lê
-- daqui: a tela continua em `portfolio_listar` + `calcular_sugestao_aportes`.
-- . Dinheiro sempre em centavos INTEGER,
-- quantidade em micro-unidades, percentual em pontos-base (10000 = 100%).

-- ---------------------------------------------------------------------------
-- 1. Ticker canônico. `criar_logic` já apara; o gatilho é a segunda barreira
--    ("PETR4" e " PETR4" seriam duas posições e duas linhas no Power BI).
--    O banco real foi conferido antes: 0 violações.
-- ---------------------------------------------------------------------------
CREATE TRIGGER trg_portfolio_ativos_ticker_ins
BEFORE INSERT ON portfolio_ativos
WHEN NEW.ticker IS NULL OR NEW.ticker = '' OR NEW.ticker <> trim(NEW.ticker)
BEGIN
    SELECT RAISE(ABORT, 'portfolio_ativos: ticker vazio ou com espaço nas pontas');
END;

CREATE TRIGGER trg_portfolio_ativos_ticker_upd
BEFORE UPDATE OF ticker ON portfolio_ativos
WHEN NEW.ticker IS NULL OR NEW.ticker = '' OR NEW.ticker <> trim(NEW.ticker)
BEGIN
    SELECT RAISE(ABORT, 'portfolio_ativos: ticker vazio ou com espaço nas pontas');
END;

-- ---------------------------------------------------------------------------
-- 2. Logs de mercado append-only de fato. Desde a 0002 eram "só por
--    convenção"; nenhum código faz UPDATE/DELETE neles (conferido).
-- ---------------------------------------------------------------------------
CREATE TRIGGER trg_portfolio_cotacoes_sem_update
BEFORE UPDATE ON portfolio_cotacoes
BEGIN
    SELECT RAISE(ABORT, 'portfolio_cotacoes é append-only');
END;

CREATE TRIGGER trg_portfolio_cotacoes_sem_delete
BEFORE DELETE ON portfolio_cotacoes
BEGIN
    SELECT RAISE(ABORT, 'portfolio_cotacoes é append-only');
END;

CREATE TRIGGER trg_taxas_cambio_sem_update
BEFORE UPDATE ON taxas_cambio
BEGIN
    SELECT RAISE(ABORT, 'taxas_cambio é append-only');
END;

CREATE TRIGGER trg_taxas_cambio_sem_delete
BEFORE DELETE ON taxas_cambio
BEGIN
    SELECT RAISE(ABORT, 'taxas_cambio é append-only');
END;

-- ---------------------------------------------------------------------------
-- 3. Trilha das posições. Editar quantidade/preço médio sobrescrevia o valor
--    e remover era DELETE físico: um mês passado só podia ser avaliado com a
--    carteira de hoje. O log guarda cada versão, por gatilho.
-- ---------------------------------------------------------------------------
CREATE TABLE portfolio_ativos_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ativo_id TEXT NOT NULL,
    operacao TEXT NOT NULL CHECK (operacao IN ('snapshot_inicial','insert','update','delete')),
    tipo TEXT NOT NULL,
    ticker TEXT NOT NULL,
    moeda TEXT NOT NULL CHECK (moeda IN ('BRL','USD')),
    quantidade_micros INTEGER NOT NULL
        CHECK (typeof(quantidade_micros) = 'integer' AND quantidade_micros > 0),
    preco_medio_centavos INTEGER NOT NULL
        CHECK (typeof(preco_medio_centavos) = 'integer' AND preco_medio_centavos >= 0),
    ativo_criado_em TEXT NOT NULL,
    registrado_em TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_portfolio_ativos_log_ativo ON portfolio_ativos_log(ativo_id, registrado_em);

-- A tabela não guarda versões anteriores: o estado de hoje entra como
-- `snapshot_inicial`, datado da migração. As views o aplicam aos meses
-- anteriores (desde a criação do ativo) com `posicao_retroativa = 1`.
INSERT INTO portfolio_ativos_log
    (ativo_id, operacao, tipo, ticker, moeda, quantidade_micros, preco_medio_centavos, ativo_criado_em)
SELECT id, 'snapshot_inicial', tipo, ticker, moeda, quantidade_micros, preco_medio_centavos, criado_em
FROM portfolio_ativos ORDER BY criado_em, id;

CREATE TRIGGER trg_portfolio_ativos_log_ins
AFTER INSERT ON portfolio_ativos
BEGIN
    INSERT INTO portfolio_ativos_log
        (ativo_id, operacao, tipo, ticker, moeda, quantidade_micros, preco_medio_centavos, ativo_criado_em)
    VALUES (NEW.id, 'insert', NEW.tipo, NEW.ticker, NEW.moeda, NEW.quantidade_micros,
            NEW.preco_medio_centavos, NEW.criado_em);
END;

-- `atualizar_logic` sempre toca `atualizado_em`: comparar a linha inteira
-- geraria versão sem mudança nenhuma. Só as colunas de negócio contam.
CREATE TRIGGER trg_portfolio_ativos_log_upd
AFTER UPDATE ON portfolio_ativos
WHEN OLD.quantidade_micros IS NOT NEW.quantidade_micros
  OR OLD.preco_medio_centavos IS NOT NEW.preco_medio_centavos
  OR OLD.tipo IS NOT NEW.tipo OR OLD.ticker IS NOT NEW.ticker OR OLD.moeda IS NOT NEW.moeda
BEGIN
    INSERT INTO portfolio_ativos_log
        (ativo_id, operacao, tipo, ticker, moeda, quantidade_micros, preco_medio_centavos, ativo_criado_em)
    VALUES (NEW.id, 'update', NEW.tipo, NEW.ticker, NEW.moeda, NEW.quantidade_micros,
            NEW.preco_medio_centavos, NEW.criado_em);
END;

-- O DELETE guarda o último valor: a posição some da tela, não da história.
CREATE TRIGGER trg_portfolio_ativos_log_del
AFTER DELETE ON portfolio_ativos
BEGIN
    INSERT INTO portfolio_ativos_log
        (ativo_id, operacao, tipo, ticker, moeda, quantidade_micros, preco_medio_centavos, ativo_criado_em)
    VALUES (OLD.id, 'delete', OLD.tipo, OLD.ticker, OLD.moeda, OLD.quantidade_micros,
            OLD.preco_medio_centavos, OLD.criado_em);
END;

CREATE TRIGGER trg_portfolio_ativos_log_sem_update
BEFORE UPDATE ON portfolio_ativos_log
BEGIN
    SELECT RAISE(ABORT, 'portfolio_ativos_log é append-only');
END;

CREATE TRIGGER trg_portfolio_ativos_log_sem_delete
BEFORE DELETE ON portfolio_ativos_log
BEGIN
    SELECT RAISE(ABORT, 'portfolio_ativos_log é append-only');
END;

-- ---------------------------------------------------------------------------
-- 4. Trilha da alocação-alvo. `portfolio_metas_salvar` faz upsert sem
--    histórico: o desvio de um mês passado seria medido contra a meta de hoje.
-- ---------------------------------------------------------------------------
CREATE TABLE portfolio_metas_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    classe TEXT NOT NULL,
    operacao TEXT NOT NULL CHECK (operacao IN ('snapshot_inicial','insert','update','delete')),
    alvo_bp INTEGER NOT NULL CHECK (typeof(alvo_bp) = 'integer' AND alvo_bp BETWEEN 0 AND 10000),
    registrado_em TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_portfolio_metas_log_classe ON portfolio_metas_log(classe, registrado_em);

INSERT INTO portfolio_metas_log (classe, operacao, alvo_bp)
SELECT classe, 'snapshot_inicial', alvo_bp FROM portfolio_metas ORDER BY classe;

CREATE TRIGGER trg_portfolio_metas_log_ins
AFTER INSERT ON portfolio_metas
BEGIN
    INSERT INTO portfolio_metas_log (classe, operacao, alvo_bp) VALUES (NEW.classe, 'insert', NEW.alvo_bp);
END;

CREATE TRIGGER trg_portfolio_metas_log_upd
AFTER UPDATE ON portfolio_metas
WHEN OLD.classe IS NOT NEW.classe OR OLD.alvo_bp IS NOT NEW.alvo_bp
BEGIN
    INSERT INTO portfolio_metas_log (classe, operacao, alvo_bp) VALUES (NEW.classe, 'update', NEW.alvo_bp);
END;

CREATE TRIGGER trg_portfolio_metas_log_del
AFTER DELETE ON portfolio_metas
BEGIN
    INSERT INTO portfolio_metas_log (classe, operacao, alvo_bp) VALUES (OLD.classe, 'delete', OLD.alvo_bp);
END;

CREATE TRIGGER trg_portfolio_metas_log_sem_update
BEFORE UPDATE ON portfolio_metas_log
BEGIN
    SELECT RAISE(ABORT, 'portfolio_metas_log é append-only');
END;

CREATE TRIGGER trg_portfolio_metas_log_sem_delete
BEFORE DELETE ON portfolio_metas_log
BEGIN
    SELECT RAISE(ABORT, 'portfolio_metas_log é append-only');
END;

-- ---------------------------------------------------------------------------
-- 5. Dimensões.
-- ---------------------------------------------------------------------------

-- tipo → classe, o mesmo mapa de `portfolio::metas::classe_por_tipo` (um teste
-- Rust compara os dois). Tabela de junção pronta para o Power BI.
CREATE VIEW vw_dim_tipo_ativo AS
SELECT column1 AS tipo, column2 AS classe FROM (VALUES
    ('tesouro_direto','Renda Fixa'),('acao','Ações BR'),('fii','FIIs'),
    ('bdr','Internacional'),('etf_global','Internacional'),('acao_us','Internacional'),
    ('etf_us','Internacional'),('cripto','Cripto'));

-- Série contínua de meses, do primeiro ao último registro da carteira (mês
-- sem cotação continua na série: o BI não perde a competência).
CREATE VIEW vw_carteira_meses AS
WITH RECURSIVE limites AS (
    SELECT min(m) AS inicio, max(m) AS fim FROM (
        SELECT substr(data_hora_consulta, 1, 7) AS m FROM portfolio_cotacoes
        WHERE data_hora_consulta GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-*'
        UNION ALL
        SELECT substr(data_hora, 1, 7) FROM taxas_cambio
        WHERE data_hora GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-*'
        UNION ALL
        SELECT substr(registrado_em, 1, 7) FROM portfolio_ativos_log
        UNION ALL
        SELECT substr(ativo_criado_em, 1, 7) FROM portfolio_ativos_log
        WHERE ativo_criado_em GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-*'
    )
),
meses(competencia) AS (
    SELECT inicio || '-01' FROM limites WHERE inicio IS NOT NULL
    UNION ALL
    SELECT date(competencia, '+1 month') FROM meses, limites WHERE competencia < fim || '-01'
)
SELECT
    competencia,
    CAST(substr(competencia, 1, 4) AS INTEGER) AS ano,
    CAST(substr(competencia, 6, 2) AS INTEGER) AS mes,
    date(competencia, '+1 month') AS fim_exclusivo
FROM meses;

-- PTAX de fechamento de cada mês (última leitura do mês), com proveniência.
CREATE VIEW vw_cambio_fechamento_mensal AS
SELECT
    substr(data_hora, 1, 7) || '-01' AS competencia,
    CAST(substr(data_hora, 1, 4) AS INTEGER) AS ano,
    CAST(substr(data_hora, 6, 2) AS INTEGER) AS mes,
    moeda_origem, moeda_destino, taxa_micros, data_hora, fonte_nome, fonte_url
FROM (
    SELECT t.*, ROW_NUMBER() OVER (
        PARTITION BY t.moeda_origem, t.moeda_destino, substr(t.data_hora, 1, 7)
        ORDER BY t.data_hora DESC, t.id DESC
    ) AS ordem
    FROM taxas_cambio t
    WHERE t.data_hora GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-*'
)
WHERE ordem = 1;

-- ---------------------------------------------------------------------------
-- 6. Views. Aritmética igual a `portfolio::aplicar_micros`: base × micros /
--    1000000 com divisão inteira (trunca para zero, como o i128 do Rust).
--    Valor = preço × quantidade; em USD, depois × PTAX. Custo idem com o
--    preço médio. Dólar sem PTAX sai NULL, nunca somado como real.
-- ---------------------------------------------------------------------------

-- A tabela de posições da tela (todas as sub-abas; filtre por `classe`).
CREATE VIEW vw_carteira_posicao_atual AS
WITH ptax AS (
    SELECT taxa_micros, data_hora, fonte_nome, fonte_url FROM taxas_cambio
    WHERE moeda_origem = 'USD' AND moeda_destino = 'BRL'
    ORDER BY data_hora DESC, id DESC LIMIT 1
),
base AS (
    SELECT
        a.id AS ativo_id, a.tipo, d.classe, a.ticker, a.ticker_global, a.moeda,
        a.quantidade_micros, a.preco_medio_centavos,
        a.preco_medio_centavos * a.quantidade_micros / 1000000 AS custo_centavos,
        c.preco_centavos AS preco_atual_centavos,
        c.preco_centavos * a.quantidade_micros / 1000000 AS valor_atual_centavos,
        c.data_hora_consulta AS cotacao_em, c.fonte_nome AS cotacao_fonte, c.fonte_url AS cotacao_url,
        CASE WHEN a.moeda = 'USD' THEN p.taxa_micros END AS cambio_micros,
        CASE WHEN a.moeda = 'USD' THEN p.data_hora END AS cambio_em,
        CASE WHEN a.moeda = 'USD' THEN p.fonte_nome END AS cambio_fonte,
        a.criado_em, a.atualizado_em
    FROM portfolio_ativos a
    LEFT JOIN vw_dim_tipo_ativo d ON d.tipo = a.tipo
    LEFT JOIN portfolio_cotacao_atual c ON c.ticker = a.ticker AND c.moeda = a.moeda
    LEFT JOIN ptax p ON 1 = 1
),
brl AS (
    SELECT base.*,
        CASE moeda WHEN 'BRL' THEN custo_centavos ELSE custo_centavos * cambio_micros / 1000000 END
            AS custo_brl_centavos,
        CASE moeda WHEN 'BRL' THEN valor_atual_centavos ELSE valor_atual_centavos * cambio_micros / 1000000 END
            AS valor_atual_brl_centavos
    FROM base
)
SELECT brl.*, valor_atual_brl_centavos - custo_brl_centavos AS resultado_brl_centavos,
       strftime('%Y-%m-%dT%H:%M:%fZ','now') AS materializado_em
FROM brl;

-- Posição vigente no fim de cada competência × último preço e PTAX até o fim
-- do mês. Mês anterior à trilha usa o `snapshot_inicial` (desde a criação do
-- ativo) e sai com `posicao_retroativa = 1`; posição removida sai do mês
-- seguinte à remoção.
CREATE VIEW vw_carteira_posicao_competencia AS
WITH grade AS (
    SELECT m.competencia, m.ano, m.mes, m.fim_exclusivo, a.ativo_id,
        (SELECT v.id FROM portfolio_ativos_log v
         WHERE v.ativo_id = a.ativo_id AND v.registrado_em < m.fim_exclusivo
         ORDER BY v.registrado_em DESC, v.id DESC LIMIT 1) AS versao_id,
        (SELECT v.id FROM portfolio_ativos_log v
         WHERE v.ativo_id = a.ativo_id AND v.operacao = 'snapshot_inicial'
           AND v.ativo_criado_em < m.fim_exclusivo
         ORDER BY v.id LIMIT 1) AS snapshot_id
    FROM vw_carteira_meses m
    CROSS JOIN (SELECT DISTINCT ativo_id FROM portfolio_ativos_log) a
),
vigente AS (
    SELECT g.competencia, g.ano, g.mes, g.fim_exclusivo,
           (g.versao_id IS NULL) AS posicao_retroativa, v.*
    FROM grade g
    JOIN portfolio_ativos_log v ON v.id = COALESCE(g.versao_id, g.snapshot_id)
    WHERE v.operacao <> 'delete'
),
precos AS (
    SELECT x.*,
        (SELECT c.id FROM portfolio_cotacoes c
         WHERE c.ticker = x.ticker AND c.moeda = x.moeda AND c.data_hora_consulta < x.fim_exclusivo
         ORDER BY c.data_hora_consulta DESC, c.id DESC LIMIT 1) AS cotacao_id,
        (SELECT t.id FROM taxas_cambio t
         WHERE x.moeda = 'USD' AND t.moeda_origem = 'USD' AND t.moeda_destino = 'BRL'
           AND t.data_hora < x.fim_exclusivo
         ORDER BY t.data_hora DESC, t.id DESC LIMIT 1) AS cambio_id
    FROM vigente x
),
valores AS (
    SELECT p.competencia, p.ano, p.mes, p.ativo_id, p.tipo, d.classe, p.ticker, p.moeda,
        p.quantidade_micros, p.preco_medio_centavos,
        p.preco_medio_centavos * p.quantidade_micros / 1000000 AS custo_centavos,
        c.preco_centavos AS preco_centavos,
        c.preco_centavos * p.quantidade_micros / 1000000 AS valor_centavos,
        t.taxa_micros AS cambio_micros,
        p.posicao_retroativa, p.id AS versao_log_id, p.registrado_em AS versao_registrada_em,
        c.data_hora_consulta AS cotacao_em, c.fonte_nome AS cotacao_fonte, c.fonte_url AS cotacao_url,
        t.data_hora AS cambio_em, t.fonte_nome AS cambio_fonte
    FROM precos p
    LEFT JOIN vw_dim_tipo_ativo d ON d.tipo = p.tipo
    LEFT JOIN portfolio_cotacoes c ON c.id = p.cotacao_id
    LEFT JOIN taxas_cambio t ON t.id = p.cambio_id
)
SELECT
    competencia, ano, mes, ativo_id, tipo, classe, ticker, moeda,
    quantidade_micros, preco_medio_centavos, custo_centavos, preco_centavos, valor_centavos, cambio_micros,
    CASE moeda WHEN 'BRL' THEN custo_centavos ELSE custo_centavos * cambio_micros / 1000000 END
        AS custo_brl_centavos,
    CASE moeda WHEN 'BRL' THEN valor_centavos ELSE valor_centavos * cambio_micros / 1000000 END
        AS valor_brl_centavos,
    (preco_centavos IS NULL) AS preco_ausente,
    (preco_centavos IS NOT NULL AND substr(cotacao_em, 1, 7) <> substr(competencia, 1, 7)) AS preco_defasado,
    posicao_retroativa, versao_log_id, versao_registrada_em,
    cotacao_em, cotacao_fonte, cotacao_url, cambio_em, cambio_fonte
FROM valores;

-- Patrimônio por competência. `aporte_liquido` = variação do custo investido
-- (compra/venda/edição); `ganho` = variação do mercado menos o aporte. Assim
-- um aporte nunca aparece como rentabilidade.
CREATE VIEW vw_carteira_patrimonio_mensal AS
WITH agregado AS (
    SELECT m.competencia, m.ano, m.mes,
        COUNT(p.ativo_id) AS ativos,
        COALESCE(SUM(p.custo_brl_centavos), 0) AS custo_brl_centavos,
        COALESCE(SUM(p.valor_brl_centavos), 0) AS valor_brl_centavos,
        COALESCE(SUM(p.ativo_id IS NOT NULL AND p.valor_brl_centavos IS NULL), 0) AS ativos_sem_valor,
        COALESCE(MAX(p.posicao_retroativa), 0) AS posicao_retroativa
    FROM vw_carteira_meses m
    LEFT JOIN vw_carteira_posicao_competencia p ON p.competencia = m.competencia
    GROUP BY m.competencia, m.ano, m.mes
),
com_anterior AS (
    SELECT a.*,
        LAG(custo_brl_centavos) OVER (ORDER BY competencia) AS custo_anterior,
        LAG(valor_brl_centavos) OVER (ORDER BY competencia) AS valor_anterior
    FROM agregado a
)
SELECT
    competencia, ano, mes, ativos, ativos_sem_valor,
    custo_brl_centavos, valor_brl_centavos,
    valor_brl_centavos - custo_brl_centavos AS resultado_brl_centavos,
    custo_brl_centavos - custo_anterior AS aporte_liquido_centavos,
    (valor_brl_centavos - valor_anterior) - (custo_brl_centavos - custo_anterior) AS ganho_mes_centavos,
    posicao_retroativa,
    strftime('%Y-%m-%dT%H:%M:%fZ','now') AS materializado_em
FROM com_anterior;

-- Radar de Alocação por competência: participação real × alvo vigente no fim
-- do mês. Toda classe com meta ou com posição entra, igual ao Radar.
CREATE VIEW vw_carteira_alocacao_mensal AS
WITH por_classe AS (
    SELECT competencia, classe, SUM(valor_brl_centavos) AS valor_brl_centavos
    FROM vw_carteira_posicao_competencia GROUP BY competencia, classe
),
total AS (
    SELECT competencia, SUM(valor_brl_centavos) AS total FROM por_classe GROUP BY competencia
),
grade AS (
    SELECT m.competencia, m.ano, m.mes, m.fim_exclusivo, k.classe
    FROM vw_carteira_meses m
    CROSS JOIN (
        SELECT classe FROM portfolio_metas_log
        UNION SELECT classe FROM vw_dim_tipo_ativo
    ) k
),
meta AS (
    SELECT g.*,
        (SELECT l.id FROM portfolio_metas_log l
         WHERE l.classe = g.classe AND l.registrado_em < g.fim_exclusivo
         ORDER BY l.registrado_em DESC, l.id DESC LIMIT 1) AS versao_id,
        (SELECT l.id FROM portfolio_metas_log l
         WHERE l.classe = g.classe AND l.operacao = 'snapshot_inicial' ORDER BY l.id LIMIT 1) AS snapshot_id
    FROM grade g
),
resolvida AS (
    SELECT m.*, l.operacao AS meta_operacao, l.alvo_bp AS alvo_log_bp, l.registrado_em AS meta_registrada_em,
           (m.versao_id IS NULL AND m.snapshot_id IS NOT NULL) AS meta_retroativa
    FROM meta m
    LEFT JOIN portfolio_metas_log l ON l.id = COALESCE(m.versao_id, m.snapshot_id)
),
final AS (
    SELECT r.competencia, r.ano, r.mes, r.classe,
        COALESCE(c.valor_brl_centavos, 0) AS valor_brl_centavos,
        CASE WHEN t.total > 0 THEN COALESCE(c.valor_brl_centavos, 0) * 10000 / t.total END AS percentual_bp,
        CASE WHEN r.meta_operacao <> 'delete' THEN r.alvo_log_bp END AS alvo_bp,
        r.meta_retroativa, r.meta_registrada_em
    FROM resolvida r
    LEFT JOIN por_classe c ON c.competencia = r.competencia AND c.classe = r.classe
    LEFT JOIN total t ON t.competencia = r.competencia
)
SELECT competencia, ano, mes, classe, valor_brl_centavos, percentual_bp, alvo_bp,
       percentual_bp - alvo_bp AS desvio_bp, meta_retroativa, meta_registrada_em,
       strftime('%Y-%m-%dT%H:%M:%fZ','now') AS materializado_em
FROM final;

-- SCD tipo 2: uma linha por versão, com vigência. Um `delete` encerra a
-- vigência com valores NULL; o valor apagado continua no log.
CREATE VIEW vw_carteira_ativos_versoes AS
SELECT
    l.ativo_id, l.operacao, l.tipo, d.classe, l.ticker, l.moeda,
    CASE WHEN l.operacao = 'delete' THEN NULL ELSE l.quantidade_micros END AS quantidade_micros,
    CASE WHEN l.operacao = 'delete' THEN NULL ELSE l.preco_medio_centavos END AS preco_medio_centavos,
    l.registrado_em AS vigente_de,
    LEAD(l.registrado_em) OVER (PARTITION BY l.ativo_id ORDER BY l.registrado_em, l.id) AS vigente_ate,
    l.ativo_criado_em, l.id AS log_id
FROM portfolio_ativos_log l
LEFT JOIN vw_dim_tipo_ativo d ON d.tipo = l.tipo;

CREATE VIEW vw_carteira_metas_versoes AS
SELECT
    classe, operacao,
    CASE WHEN operacao = 'delete' THEN NULL ELSE alvo_bp END AS alvo_bp,
    registrado_em AS vigente_de,
    LEAD(registrado_em) OVER (PARTITION BY classe ORDER BY registrado_em, id) AS vigente_ate,
    id AS log_id
FROM portfolio_metas_log;
