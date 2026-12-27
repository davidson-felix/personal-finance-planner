-- Substitui a chave única por entidade_nome pela chave por entidade_chave,
-- permitindo múltiplos avulsos sem descrição na mesma categoria/mês
-- (entidade_chave NULL, distintos no SQLite) e múltiplas contas
-- não-classificadas com chaves próprias distintas. Duplicatas antigas da
-- mesma entidade_chave (vindas de renomeação no dicionário) são removidas
-- mantendo o MAX(id), porque a tabela é um snapshot que pode ser regenerado.
DROP INDEX IF EXISTS idx_contas_historico_chave_natural;
DELETE FROM contas_historico
WHERE entidade_chave IS NOT NULL
  AND id NOT IN (
      SELECT MAX(id)
      FROM contas_historico
      WHERE entidade_chave IS NOT NULL
      GROUP BY entidade_chave, competencia_ano, competencia_mes, COALESCE(parcela, 0)
  );
CREATE UNIQUE INDEX IF NOT EXISTS idx_contas_historico_chave_entidade
    ON contas_historico (entidade_chave, competencia_ano, competencia_mes, COALESCE(parcela, 0));
