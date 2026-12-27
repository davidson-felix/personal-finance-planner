-- Camada analítica da Visão Geral: views prontas para Pandas/Polars
-- (`read_sql`), Power BI (ODBC SQLite) ou `sqlite3 -csv`, sem código extra.
-- Nenhum caminho ao vivo da app lê daqui (a tela continua no scanner — ver
-- (são só leitura sobre o snapshot `contas_historico` e o log
-- append-only `portfolio_cotacoes`. Dinheiro sai sempre em centavos INTEGER.

-- 0005 nasceu antes da regra `typeof(...) = 'integer'` das 0007/0008. SQLite
-- não aceita ADD CONSTRAINT, e recriar a tabela só por isso arrisca o índice
-- de expressão da chave natural — então a mesma garantia vem por gatilho.
CREATE TRIGGER trg_contas_historico_centavos_ins
BEFORE INSERT ON contas_historico
WHEN (NEW.valor_centavos IS NOT NULL AND typeof(NEW.valor_centavos) <> 'integer')
  OR (NEW.previsto_centavos IS NOT NULL AND typeof(NEW.previsto_centavos) <> 'integer')
  OR (NEW.parcela IS NOT NULL AND typeof(NEW.parcela) <> 'integer')
BEGIN
    SELECT RAISE(ABORT, 'contas_historico: centavos e parcela precisam ser inteiros');
END;

CREATE TRIGGER trg_contas_historico_centavos_upd
BEFORE UPDATE ON contas_historico
WHEN (NEW.valor_centavos IS NOT NULL AND typeof(NEW.valor_centavos) <> 'integer')
  OR (NEW.previsto_centavos IS NOT NULL AND typeof(NEW.previsto_centavos) <> 'integer')
  OR (NEW.parcela IS NOT NULL AND typeof(NEW.parcela) <> 'integer')
BEGIN
    SELECT RAISE(ABORT, 'contas_historico: centavos e parcela precisam ser inteiros');
END;

-- Fato por conta, com competência como DATA ISO ('2025-03-01'): ordena e
-- agrupa certo em qualquer ferramenta, ao contrário de 'MAR'. Carrega a
-- proveniência inteira (origem do valor + quando foi materializado).
CREATE VIEW vw_contas_competencia AS
SELECT
    id,
    entidade_chave,
    entidade_nome,
    categoria,
    ano,
    mes,
    printf('%04d-%02d-01', ano, mes) AS competencia,
    parcela,
    valor_centavos,
    previsto_centavos,
    vencimento,
    status,
    origem,
    avulso,
    materializado_em
FROM (
    SELECT
        h.*,
        CAST(h.competencia_ano AS INTEGER) AS ano,
        CASE h.competencia_mes
            WHEN 'JAN' THEN 1 WHEN 'FEV' THEN 2 WHEN 'MAR' THEN 3 WHEN 'ABR' THEN 4
            WHEN 'MAI' THEN 5 WHEN 'JUN' THEN 6 WHEN 'JUL' THEN 7 WHEN 'AGO' THEN 8
            WHEN 'SET' THEN 9 WHEN 'OUT' THEN 10 WHEN 'NOV' THEN 11 WHEN 'DEZ' THEN 12
        END AS mes
    FROM contas_historico h
);

-- Evolução de Gastos: um ponto por competência. Mesma regra do comando
-- `migracao_historico_gastos_mensais`: mês só com contas sem valor não
-- entra; mês anulado (0 confirmado) entra com 0.
CREATE VIEW vw_gastos_mensais AS
SELECT
    competencia,
    ano,
    mes,
    SUM(valor_centavos) AS total_centavos,
    COUNT(*) AS contas,
    COUNT(valor_centavos) AS contas_com_valor,
    MAX(materializado_em) AS materializado_em
FROM vw_contas_competencia
GROUP BY competencia, ano, mes
HAVING COUNT(valor_centavos) > 0;

-- Gasto por Categoria: competência × categoria, o mesmo recorte do card.
CREATE VIEW vw_gastos_categoria_mensal AS
SELECT
    competencia,
    ano,
    mes,
    categoria,
    SUM(valor_centavos) AS total_centavos,
    COUNT(*) AS contas,
    COUNT(valor_centavos) AS contas_com_valor,
    MAX(materializado_em) AS materializado_em
FROM vw_contas_competencia
GROUP BY competencia, ano, mes, categoria
HAVING COUNT(valor_centavos) > 0;

-- Evolução Patrimonial: fechamento mensal de cada ticker = última cotação
-- consultada no mês, com a fonte e o instante exatos (proveniência). Linha
-- com data fora do formato ISO fica de fora em vez de virar competência falsa.
CREATE VIEW vw_cotacoes_fechamento_mensal AS
SELECT
    substr(data_hora_consulta, 1, 7) || '-01' AS competencia,
    ticker,
    preco_centavos,
    moeda,
    data_hora_consulta,
    fonte_nome,
    fonte_url
FROM (
    SELECT
        c.*,
        ROW_NUMBER() OVER (
            PARTITION BY c.ticker, substr(c.data_hora_consulta, 1, 7)
            ORDER BY c.data_hora_consulta DESC, c.id DESC
        ) AS ordem
    FROM portfolio_cotacoes c
    WHERE c.data_hora_consulta GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-*'
)
WHERE ordem = 1;
