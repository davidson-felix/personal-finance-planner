-- Visão Geral: índices para o que cresce sem teto (v2.11.x). Medido em banco
-- grande volume de cotações.

-- avulsos_do_mes / avulsos_do_ano / DISTINCT ano|mes: antes era SCAN.
CREATE INDEX idx_lancamentos_avulsos_competencia ON lancamentos_avulsos(ano, mes);

-- Evolução de Gastos: cobre o GROUP BY sem voltar à tabela. Mesmo prefixo do
-- índice antigo, então o DELETE do mês da materialização continua usando-o.
DROP INDEX idx_contas_historico_competencia;
CREATE INDEX idx_contas_historico_competencia
    ON contas_historico(competencia_ano, competencia_mes, valor_centavos);

-- Evolução Patrimonial: log lido em ordem cronológica sem TEMP B-TREE.
CREATE INDEX idx_portfolio_cotacoes_cronologico
    ON portfolio_cotacoes(data_hora_consulta, id, ticker, moeda, preco_centavos);

-- PTAX: `id` no fim elimina a ordenação do desempate; `taxa_micros` cobre.
-- Também serve `taxa_mais_recente` (varredura reversa com LIMIT 1).
DROP INDEX idx_taxas_cambio_par_data;
CREATE INDEX idx_taxas_cambio_par_data
    ON taxas_cambio(moeda_origem, moeda_destino, data_hora, id, taxa_micros);
