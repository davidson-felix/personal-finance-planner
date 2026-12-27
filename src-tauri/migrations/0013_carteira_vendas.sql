-- Venda com preço (pendência. Até a
-- 0012, a única saída de uma posição era "Remover", tratada pelas views como
-- resgate pelo custo: o ganho realizado aparecia no mês como `ganho_mes`
-- negativo do valor não realizado. `portfolio_ativo_vender` grava aqui por
-- quanto vendeu, na mesma transação que baixa a quantidade (o gatilho da
-- 0012 registra a versão nova em `portfolio_ativos_log`).
--
-- Tudo na moeda do ativo, em inteiros: `valor_venda` = preço × quantidade
-- vendida e `custo_baixado` = custo antes − custo depois, com a mesma divisão
-- inteira de `portfolio::aplicar_micros`. Assim o custo que sai da view de
-- patrimônio é exatamente o `custo_baixado`, sem centavo de arredondamento.
-- `cambio_micros` é a PTAX mais recente no instante da venda (NULL em BRL,
-- ou em USD sem PTAX registrada — dólar nunca vira real sem câmbio).

CREATE TABLE portfolio_vendas (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ativo_id TEXT NOT NULL,
    tipo TEXT NOT NULL,
    ticker TEXT NOT NULL,
    moeda TEXT NOT NULL CHECK (moeda IN ('BRL','USD')),
    quantidade_micros INTEGER NOT NULL
        CHECK (typeof(quantidade_micros) = 'integer' AND quantidade_micros > 0),
    preco_venda_centavos INTEGER NOT NULL
        CHECK (typeof(preco_venda_centavos) = 'integer' AND preco_venda_centavos >= 0),
    preco_medio_centavos INTEGER NOT NULL
        CHECK (typeof(preco_medio_centavos) = 'integer' AND preco_medio_centavos >= 0),
    valor_venda_centavos INTEGER NOT NULL CHECK (typeof(valor_venda_centavos) = 'integer'),
    custo_baixado_centavos INTEGER NOT NULL CHECK (typeof(custo_baixado_centavos) = 'integer'),
    cambio_micros INTEGER CHECK (cambio_micros IS NULL OR (typeof(cambio_micros) = 'integer' AND cambio_micros > 0)),
    cambio_em TEXT,
    zerou_posicao INTEGER NOT NULL CHECK (zerou_posicao IN (0, 1)),
    vendido_em TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_portfolio_vendas_ativo ON portfolio_vendas(ativo_id, vendido_em);

CREATE TRIGGER trg_portfolio_vendas_sem_update
BEFORE UPDATE ON portfolio_vendas
BEGIN
    SELECT RAISE(ABORT, 'portfolio_vendas é append-only');
END;

CREATE TRIGGER trg_portfolio_vendas_sem_delete
BEFORE DELETE ON portfolio_vendas
BEGIN
    SELECT RAISE(ABORT, 'portfolio_vendas é append-only');
END;

-- Uma linha por venda, com competência, classe e valores em BRL pela PTAX
-- da venda. `resultado_realizado` = valor recebido − custo baixado.
CREATE VIEW vw_carteira_vendas AS
WITH brl AS (
    SELECT v.*, d.classe,
        CASE v.moeda WHEN 'BRL' THEN v.valor_venda_centavos
            ELSE v.valor_venda_centavos * v.cambio_micros / 1000000 END AS valor_venda_brl_centavos,
        CASE v.moeda WHEN 'BRL' THEN v.custo_baixado_centavos
            ELSE v.custo_baixado_centavos * v.cambio_micros / 1000000 END AS custo_baixado_brl_centavos
    FROM portfolio_vendas v
    LEFT JOIN vw_dim_tipo_ativo d ON d.tipo = v.tipo
)
SELECT
    id AS venda_id,
    substr(vendido_em, 1, 7) || '-01' AS competencia,
    CAST(substr(vendido_em, 1, 4) AS INTEGER) AS ano,
    CAST(substr(vendido_em, 6, 2) AS INTEGER) AS mes,
    ativo_id, tipo, classe, ticker, moeda,
    quantidade_micros, preco_venda_centavos, preco_medio_centavos,
    valor_venda_centavos, custo_baixado_centavos,
    valor_venda_centavos - custo_baixado_centavos AS resultado_realizado_centavos,
    cambio_micros, cambio_em,
    valor_venda_brl_centavos, custo_baixado_brl_centavos,
    valor_venda_brl_centavos - custo_baixado_brl_centavos AS resultado_realizado_brl_centavos,
    zerou_posicao, vendido_em
FROM brl;

-- Patrimônio mensal refeito com as vendas. Antes, `aporte_liquido` era só a
-- variação do custo, o que trata toda saída como resgate pelo custo. Agora o
-- dinheiro que saiu é o valor da venda: aporte = Δcusto − resultado realizado
-- e ganho = (Δvalor − Δcusto) + resultado realizado. Vender pelo preço do
-- fechamento anterior dá ganho zero no mês, e não mais um prejuízo fictício.
-- "Remover" continua valendo como correção de lançamento (resgate pelo custo).
DROP VIEW vw_carteira_patrimonio_mensal;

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
vendas AS (
    SELECT competencia,
        COUNT(*) AS vendas,
        SUM(valor_venda_brl_centavos) AS vendas_brl_centavos,
        SUM(resultado_realizado_brl_centavos) AS resultado_realizado_centavos,
        SUM(valor_venda_brl_centavos IS NULL) AS vendas_sem_cambio
    FROM vw_carteira_vendas GROUP BY competencia
),
com_anterior AS (
    SELECT a.*,
        COALESCE(v.vendas, 0) AS vendas,
        COALESCE(v.vendas_brl_centavos, 0) AS vendas_brl_centavos,
        COALESCE(v.resultado_realizado_centavos, 0) AS resultado_realizado_centavos,
        COALESCE(v.vendas_sem_cambio, 0) AS vendas_sem_cambio,
        LAG(a.custo_brl_centavos) OVER (ORDER BY a.competencia) AS custo_anterior,
        LAG(a.valor_brl_centavos) OVER (ORDER BY a.competencia) AS valor_anterior
    FROM agregado a
    LEFT JOIN vendas v ON v.competencia = a.competencia
)
SELECT
    competencia, ano, mes, ativos, ativos_sem_valor,
    custo_brl_centavos, valor_brl_centavos,
    valor_brl_centavos - custo_brl_centavos AS resultado_brl_centavos,
    vendas, vendas_brl_centavos, resultado_realizado_centavos, vendas_sem_cambio,
    (custo_brl_centavos - custo_anterior) - resultado_realizado_centavos AS aporte_liquido_centavos,
    (valor_brl_centavos - valor_anterior) - (custo_brl_centavos - custo_anterior) + resultado_realizado_centavos
        AS ganho_mes_centavos,
    posicao_retroativa,
    strftime('%Y-%m-%dT%H:%M:%fZ','now') AS materializado_em
FROM com_anterior;
