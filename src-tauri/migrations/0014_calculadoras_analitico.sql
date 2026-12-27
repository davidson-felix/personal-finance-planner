-- Camada analítica da Aba Calculadoras (Juros Compostos, SAC × Price,
-- Amortizar ou Investir, Idade do Milhão, Independência Financeira e
-- Conversor). As cinco calculadoras são funções puras sem estado; o único
-- dado de mercado da aba é o câmbio do Conversor, que até aqui vivia só em
-- JSON sobrescrito a cada dia (série de 30 dias, sem proveniência
-- consultável). Nenhum caminho ao vivo lê daqui: a tela continua nos caches
-- `conversor_*_v2.json`..
-- Taxa sempre em nanos de real (BRL × 10⁹) INTEGER, dinheiro em centavos,
-- percentual em pontos-base (10000 = 100%).

-- ---------------------------------------------------------------------------
-- 1. Log append-only das cotações do Conversor. Uma linha por moeda, dia e
--    fonte: a mesma cotação lida em duas rodadas não duplica (o Rust grava
--    com INSERT OR IGNORE). `taxas_cambio` (USD→BRL da Carteira, micros)
--    fica como está — outra finalidade, outra escala.
-- ---------------------------------------------------------------------------
CREATE TABLE conversor_cotacoes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    moeda TEXT NOT NULL CHECK (moeda GLOB '[A-Z][A-Z][A-Z]'),
    data TEXT NOT NULL
        -- `IS`, não `=`: date() de data impossível dá NULL, e CHECK com NULL passaria.
        CHECK (data GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]' AND date(data) IS data),
    taxa_brl_nanos INTEGER NOT NULL
        CHECK (typeof(taxa_brl_nanos) = 'integer' AND taxa_brl_nanos > 0),
    fonte_nome TEXT NOT NULL CHECK (trim(fonte_nome) <> ''),
    fonte_url TEXT NOT NULL CHECK (fonte_url GLOB 'http*://*'),
    obtido_em TEXT NOT NULL
        CHECK (obtido_em GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]T[0-2][0-9]:[0-5][0-9]:[0-5][0-9]*Z'),
    UNIQUE (moeda, data, fonte_nome)
);
CREATE INDEX idx_conversor_cotacoes_moeda_data ON conversor_cotacoes(moeda, data);

CREATE TRIGGER trg_conversor_cotacoes_sem_update
BEFORE UPDATE ON conversor_cotacoes
BEGIN
    SELECT RAISE(ABORT, 'conversor_cotacoes é append-only');
END;

CREATE TRIGGER trg_conversor_cotacoes_sem_delete
BEFORE DELETE ON conversor_cotacoes
BEGIN
    SELECT RAISE(ABORT, 'conversor_cotacoes é append-only');
END;

-- ---------------------------------------------------------------------------
-- 2. Cotação diária: uma linha por (moeda, data). Hoje cada moeda tem uma
--    fonte só, mas o log aceita várias; a escolha é determinística:
--    PTAX (oficial) primeiro, depois a leitura mais recente (`obtido_em`),
--    depois o maior `id`. `fontes` diz quantas havia no dia.
-- ---------------------------------------------------------------------------
CREATE VIEW vw_conversor_cotacao_diaria AS
SELECT
    moeda,
    data,
    substr(data, 1, 7) || '-01' AS competencia,
    CAST(substr(data, 1, 4) AS INTEGER) AS ano,
    CAST(substr(data, 6, 2) AS INTEGER) AS mes,
    taxa_brl_nanos,
    fonte_nome,
    fonte_url,
    obtido_em,
    fontes
FROM (
    SELECT
        c.*,
        COUNT(*) OVER (PARTITION BY c.moeda, c.data) AS fontes,
        ROW_NUMBER() OVER (
            PARTITION BY c.moeda, c.data
            ORDER BY (c.fonte_nome = 'Banco Central do Brasil (PTAX)') DESC, c.obtido_em DESC, c.id DESC
        ) AS ordem
    FROM conversor_cotacoes c
)
WHERE ordem = 1;

-- ---------------------------------------------------------------------------
-- 3. Fechamento mensal por moeda: abertura (primeiro dia com cotação no
--    mês), fechamento (último), mínima, máxima, média com divisão inteira
--    (trunca, como o SQLite) e variação abertura → fechamento em pontos-base,
--    também truncada para zero. Mês sem cotação não aparece (não há valor
--    a inventar); `pregoes` conta os dias com cotação.
-- ---------------------------------------------------------------------------
CREATE VIEW vw_conversor_fechamento_mensal AS
WITH ordenada AS (
    SELECT d.*,
        ROW_NUMBER() OVER (PARTITION BY d.moeda, d.competencia ORDER BY d.data) AS do_inicio,
        ROW_NUMBER() OVER (PARTITION BY d.moeda, d.competencia ORDER BY d.data DESC) AS do_fim
    FROM vw_conversor_cotacao_diaria d
),
mensal AS (
    SELECT
        competencia, ano, mes, moeda,
        MAX(CASE WHEN do_inicio = 1 THEN taxa_brl_nanos END) AS abertura_nanos,
        MAX(CASE WHEN do_fim = 1 THEN taxa_brl_nanos END) AS fechamento_nanos,
        MIN(taxa_brl_nanos) AS minima_nanos,
        MAX(taxa_brl_nanos) AS maxima_nanos,
        SUM(taxa_brl_nanos) / COUNT(*) AS media_nanos,
        COUNT(*) AS pregoes,
        MAX(CASE WHEN do_fim = 1 THEN fonte_nome END) AS fonte_nome,
        MIN(data) AS primeira_data,
        MAX(data) AS ultima_data
    FROM ordenada
    GROUP BY competencia, ano, mes, moeda
)
SELECT
    competencia, ano, mes, moeda,
    abertura_nanos, fechamento_nanos, minima_nanos, maxima_nanos, media_nanos,
    (fechamento_nanos - abertura_nanos) * 10000 / NULLIF(abertura_nanos, 0) AS variacao_bp,
    pregoes, fonte_nome, primeira_data, ultima_data
FROM mensal;

-- ---------------------------------------------------------------------------
-- 4. Premissas da Independência Financeira / Idade do Milhão por competência.
--    Gasto: `vw_gastos_mensais` (0009, só meses com conta de valor conhecido).
--    Média móvel: o mês e os 11 anteriores (janela de 12 competências de
--    calendário, pelo índice ano×12+mês), só dos meses com gasto — mês sem
--    conta não é "mês de R$ 0". Arredondamento igual a `Math.round` de
--    `mediaMensalCentavos` (lib/contas.ts): piso((2·soma + n) / 2n).
--    Patrimônio: `valor_brl_centavos` de `vw_carteira_patrimonio_mensal`
--    (0013); NULL no mês sem linha da carteira.
--    Taxa de retirada: 400 bp (4% a.a.), o padrão da tela
--    (`IndependenciaFinanceira.tsx`, campo "retirada" = "4").
--    Número mágico, independência e renda passiva seguem
--    `calculadoras::acumulacao::independencia`: número mágico e renda
--    arredondados meio-para-longe-do-zero (`taxa::dividir`), independência
--    truncada (`taxa::razao_bp`), sem o teto de 100% que a tela aplica.
-- ---------------------------------------------------------------------------
CREATE VIEW vw_calculadora_premissas_mensal AS
WITH meses AS (
    SELECT competencia, ano, mes FROM vw_gastos_mensais
    UNION
    SELECT competencia, ano, mes FROM vw_carteira_patrimonio_mensal
),
base AS (
    SELECT
        m.competencia, m.ano, m.mes,
        g.total_centavos AS gasto_mensal_centavos,
        p.valor_brl_centavos AS patrimonio_centavos,
        CASE WHEN p.competencia IS NULL THEN NULL WHEN p.ativos_sem_valor > 0 THEN 1 ELSE 0 END
            AS patrimonio_parcial,
        m.ano * 12 + m.mes - 1 AS indice_mes
    FROM meses m
    LEFT JOIN vw_gastos_mensais g ON g.competencia = m.competencia
    LEFT JOIN vw_carteira_patrimonio_mensal p ON p.competencia = m.competencia
),
janela AS (
    SELECT b.*,
        SUM(gasto_mensal_centavos) OVER doze AS soma_12m,
        COUNT(gasto_mensal_centavos) OVER doze AS meses_na_media
    FROM base b
    WINDOW doze AS (ORDER BY indice_mes RANGE BETWEEN 11 PRECEDING AND CURRENT ROW)
),
media AS (
    SELECT j.*,
        CASE
            WHEN meses_na_media = 0 THEN NULL
            WHEN 2 * soma_12m + meses_na_media >= 0
                THEN (2 * soma_12m + meses_na_media) / (2 * meses_na_media)
            ELSE -((-(2 * soma_12m + meses_na_media) + 2 * meses_na_media - 1) / (2 * meses_na_media))
        END AS gasto_medio_12m_centavos,
        400 AS taxa_retirada_bp
    FROM janela j
),
magico AS (
    SELECT md.*,
        -- gasto × 12 × 10000 / retirada, meio-para-longe-do-zero.
        CASE
            WHEN gasto_medio_12m_centavos IS NULL THEN NULL
            WHEN gasto_medio_12m_centavos >= 0
                THEN (2 * gasto_medio_12m_centavos * 12 * 10000 + taxa_retirada_bp) / (2 * taxa_retirada_bp)
            ELSE -((-2 * gasto_medio_12m_centavos * 12 * 10000 + taxa_retirada_bp) / (2 * taxa_retirada_bp))
        END AS numero_magico_centavos,
        -- patrimônio × retirada / 10000, meio-para-longe-do-zero (1º passo da renda).
        CASE
            WHEN patrimonio_centavos IS NULL THEN NULL
            WHEN patrimonio_centavos >= 0
                THEN (2 * patrimonio_centavos * taxa_retirada_bp + 10000) / 20000
            ELSE -((-2 * patrimonio_centavos * taxa_retirada_bp + 10000) / 20000)
        END AS renda_anual_centavos
    FROM media md
)
SELECT
    competencia, ano, mes,
    gasto_mensal_centavos,
    gasto_medio_12m_centavos,
    meses_na_media,
    patrimonio_centavos,
    patrimonio_parcial,
    taxa_retirada_bp,
    numero_magico_centavos,
    patrimonio_centavos * 10000 / NULLIF(numero_magico_centavos, 0) AS independencia_bp,
    CASE
        WHEN renda_anual_centavos IS NULL THEN NULL
        WHEN renda_anual_centavos >= 0 THEN (2 * renda_anual_centavos + 12) / 24
        ELSE -((-2 * renda_anual_centavos + 12) / 24)
    END AS renda_passiva_centavos
FROM magico;
