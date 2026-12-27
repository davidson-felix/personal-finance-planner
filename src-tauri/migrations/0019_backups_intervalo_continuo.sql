-- Corrige `vw_backups_mensal` (0018): o intervalo entre backups era medido
-- com `LAG ... PARTITION BY competencia`, então o primeiro backup de cada mês
-- nunca olhava para o anterior. Um backup feito após 40 dias parado aparecia
-- com `maior_intervalo_dias` NULL — justamente o caso que a view deve revelar.
-- Agora o LAG corre sobre a série inteira e só depois agrupa por mês.
-- A 0018 já está aplicada em bancos reais; editá-la quebraria o checksum.

DROP VIEW vw_backups_mensal;

CREATE VIEW vw_backups_mensal AS
WITH backups AS (
    SELECT
        id,
        COALESCE(strftime('%Y-%m-%dT%H:%M:%fZ', valor), valor) AS bkp_em
    FROM app_config_log
    WHERE chave = 'ultimo_backup'
      AND operacao <> 'delete'
      AND valor IS NOT NULL
      AND valor <> ''
),
com_lag AS (
    SELECT
        substr(bkp_em, 1, 7) || '-01' AS competencia,
        bkp_em,
        CAST(ROUND(julianday(bkp_em) - julianday(LAG(bkp_em) OVER (ORDER BY bkp_em, id))) AS INTEGER)
            AS intervalo_dias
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
