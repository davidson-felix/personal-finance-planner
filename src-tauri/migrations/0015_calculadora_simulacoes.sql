-- Histórico curto das simulações das cinco calculadoras (Juros Compostos,
-- SAC × Price, Amortizar ou Investir, Idade do Milhão, Independência
-- Financeira). Só o que o usuário simulou: a tela grava quando o resultado
-- fica parado 2 s sem digitação, ou quando o foco sai da calculadora, e
-- nunca os valores iniciais que ninguém mexeu (`calculadoras/historico.rs`).
--
-- NÃO é append-only, de propósito: a política É apagar. Linha com mais de
-- 30 dias sai (na abertura do app e a cada gravação) e cada calculadora
-- guarda no máximo as 20 simulações mais recentes. Repetir uma entrada já
-- simulada atualiza `simulado_em` (upsert), não duplica. Por isso esta
-- tabela não tem gatilhos `BEFORE UPDATE/DELETE` como os logs de 0010–0014.
-- , seção "Histórico de simulações".
--
-- A 0014 não precisa ser refeita para a pendência: a
-- `vw_calculadora_premissas_mensal` já parte de `vw_gastos_mensais`, que só
-- tem mês com pelo menos uma conta de valor conhecido (0009, `HAVING`).

CREATE TABLE calculadora_simulacoes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    calculadora TEXT NOT NULL CHECK (calculadora IN (
        'juros_compostos', 'sac_price', 'amortizar_investir', 'idade_do_milhao', 'independencia_financeira'
    )),
    -- JSON canônico (chaves em ordem alfabética, sem espaço) das entradas
    -- inteiras da calculadora: é ele que faz a mesma simulação cair na mesma
    -- linha. O Rust valida as chaves de cada calculadora antes de gravar.
    entrada_json TEXT NOT NULL CHECK (
        json_valid(entrada_json) AND json_type(entrada_json) = 'object' AND length(entrada_json) <= 4096
    ),
    -- O número grande da tela (saldo final, economia, diferença, número
    -- mágico). Em centavos, sempre inteiro.
    resultado_centavos INTEGER NOT NULL CHECK (typeof(resultado_centavos) = 'integer'),
    -- Prazo da resposta, quando a pergunta é "quando": idade final em meses
    -- (Idade do Milhão) ou meses até a independência. NULL nas outras.
    resultado_meses INTEGER CHECK (
        resultado_meses IS NULL OR (typeof(resultado_meses) = 'integer' AND resultado_meses >= 0)
    ),
    simulado_em TEXT NOT NULL
        CHECK (simulado_em GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]T[0-2][0-9]:[0-5][0-9]:[0-5][0-9]*Z'),
    UNIQUE (calculadora, entrada_json)
);
CREATE INDEX idx_calculadora_simulacoes_recentes ON calculadora_simulacoes(calculadora, simulado_em);

-- Quanto cada calculadora foi usada por competência (mês do `simulado_em`,
-- em UTC — determinístico, não depende do fuso de quem lê). Como a tabela
-- guarda só 30 dias, a view mostra o uso recente, não uma série longa.
CREATE VIEW vw_calculadora_simulacoes AS
SELECT
    substr(simulado_em, 1, 7) || '-01' AS competencia,
    CAST(substr(simulado_em, 1, 4) AS INTEGER) AS ano,
    CAST(substr(simulado_em, 6, 2) AS INTEGER) AS mes,
    calculadora,
    COUNT(*) AS simulacoes,
    MIN(resultado_centavos) AS menor_resultado_centavos,
    MAX(resultado_centavos) AS maior_resultado_centavos,
    MIN(simulado_em) AS primeira_em,
    MAX(simulado_em) AS ultima_em
FROM calculadora_simulacoes
GROUP BY competencia, ano, mes, calculadora;
