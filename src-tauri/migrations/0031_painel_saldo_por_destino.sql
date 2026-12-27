-- 0031_painel_saldo_por_destino.sql
-- A view sai da 0028 porque a 0029 recria vw_carteira_posicao_atual e portfolio_cotacao_atual, e o SQLite
-- recusa o RENAME enquanto outra view as referencia. Aqui ela nasce depois da 0029, em qualquer ordem de aplicação.

-- Posições ativas agrupadas por destino, com contagem de livro sem saldo.
CREATE VIEW vw_painel_saldo_por_destino AS
WITH base AS (
    SELECT
        COALESCE(p.destino, 'sem_destino') AS destino,
        a.ativo_id,
        a.valor_atual_brl_centavos
    FROM vw_carteira_posicao_atual a
    LEFT JOIN painel_posicoes p ON p.origem = 'ativo' AND p.chave = a.ativo_id
),
agregado AS (
    SELECT
        destino,
        CAST(COUNT(*) AS INTEGER) AS posicoes,
        CAST(COUNT(CASE WHEN valor_atual_brl_centavos IS NULL THEN 1 END) AS INTEGER) AS posicoes_sem_valor,
        SUM(valor_atual_brl_centavos) AS saldo_brl_centavos
    FROM base
    GROUP BY destino
),
livro AS (
    SELECT
        COALESCE(destino, 'sem_destino') AS destino,
        CAST(COUNT(*) AS INTEGER) AS livro_marcadas
    FROM painel_posicoes
    WHERE origem = 'livro'
    GROUP BY COALESCE(destino, 'sem_destino')
),
destinos AS (
    SELECT destino FROM agregado
    UNION
    SELECT destino FROM livro
)
SELECT
    d.destino,
    COALESCE(a.posicoes, 0) AS posicoes,
    COALESCE(a.posicoes_sem_valor, 0) AS posicoes_sem_valor,
    a.saldo_brl_centavos,
    COALESCE(l.livro_marcadas, 0) AS livro_marcadas,
    strftime('%Y-%m-%dT%H:%M:%fZ','now') AS materializado_em
FROM destinos d
LEFT JOIN agregado a ON a.destino = d.destino
LEFT JOIN livro l ON l.destino = d.destino;
