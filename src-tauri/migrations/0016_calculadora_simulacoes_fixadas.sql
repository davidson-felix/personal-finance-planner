-- "Fixar cenário" ★ nas cinco calculadoras: o usuário dá um nome a uma
-- simulação do histórico (0015) e ela deixa de ser "recente". Fixada não
-- expira (a retenção de 30 dias a ignora) e não conta no teto de 20
-- recentes; o teto dela é outro (30 por calculadora, conferido no Rust,
-- `calculadoras/historico/fixados.rs`) e o app nunca desfixa nem apaga uma
-- fixada sozinho., "Histórico de
-- simulações".
--
-- Fixar é marcar a linha que já existe: continua valendo
-- `UNIQUE (calculadora, entrada_json)`, e simular de novo a mesma entrada só
-- atualiza `simulado_em` e o resultado (o upsert da 0015 não toca estas
-- colunas), sem desfixar.
--
-- A 0015 não é editada (migration aplicada é imutável): as colunas entram
-- por `ADD COLUMN` com default NULL, e os `CHECK`s valem também para as
-- linhas que já existiam (SQLite ≥ 3.37 confere na hora do ALTER).

-- Quando foi fixada (ISO-8601 UTC, mesmo formato de `simulado_em`); NULL =
-- recente.
ALTER TABLE calculadora_simulacoes ADD COLUMN fixado_em TEXT DEFAULT NULL CHECK (
    fixado_em IS NULL
    OR fixado_em GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]T[0-2][0-9]:[0-5][0-9]:[0-5][0-9]*Z'
);

-- O nome que o usuário deu ("Financiamento imóvel — Banco Exemplo"). Existe se, e só
-- se, a simulação está fixada; 1 a 60 caracteres, sem espaço nas pontas (o
-- Rust apara e recusa caractere de controle antes de gravar).
ALTER TABLE calculadora_simulacoes ADD COLUMN nome TEXT DEFAULT NULL CHECK (
    (nome IS NULL) = (fixado_em IS NULL)
    AND (nome IS NULL OR (typeof(nome) = 'text' AND length(nome) BETWEEN 1 AND 60 AND nome = trim(nome)))
);

CREATE INDEX idx_calculadora_simulacoes_fixadas ON calculadora_simulacoes(calculadora, fixado_em)
    WHERE fixado_em IS NOT NULL;

-- Mesma view da 0015, agora separando fixadas × recentes. `simulacoes`
-- continua sendo o total (fixadas + recentes) do mês do `simulado_em`.
-- Como as fixadas não expiram, a view pode ter meses com mais de 30 dias.
DROP VIEW vw_calculadora_simulacoes;
CREATE VIEW vw_calculadora_simulacoes AS
SELECT
    substr(simulado_em, 1, 7) || '-01' AS competencia,
    CAST(substr(simulado_em, 1, 4) AS INTEGER) AS ano,
    CAST(substr(simulado_em, 6, 2) AS INTEGER) AS mes,
    calculadora,
    COUNT(*) AS simulacoes,
    COUNT(fixado_em) AS fixadas,
    COUNT(*) - COUNT(fixado_em) AS recentes,
    MIN(resultado_centavos) AS menor_resultado_centavos,
    MAX(resultado_centavos) AS maior_resultado_centavos,
    MIN(simulado_em) AS primeira_em,
    MAX(simulado_em) AS ultima_em
FROM calculadora_simulacoes
GROUP BY competencia, ano, mes, calculadora;
