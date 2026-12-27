-- Calculadoras: retenção do "Recentes" por índice (v2.12.x). A retenção
-- (`DELETE … WHERE simulado_em < ? AND fixado_em IS NULL`) roda a cada gravação
-- e na abertura do app; a tabela chega a 5 calculadoras × (20 recentes + 30
-- fixadas) = 250 linhas e o plano era SCAN. Índice parcial: só as recentes,
-- que são as únicas que expiram.
CREATE INDEX idx_calculadora_simulacoes_expira
    ON calculadora_simulacoes(simulado_em)
    WHERE fixado_em IS NULL;
