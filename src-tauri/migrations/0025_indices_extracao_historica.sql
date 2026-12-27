-- Extração histórica (Configurações → Importação): as duas consultas que a varredura faz antes de cada
-- lote percorriam a tabela inteira. Índices parciais cobrem só as linhas que a consulta quer e crescem
-- só com elas. `valor_centavos` entra no índice de propósito: sem ele o plano deixa de ser "COVERING".
CREATE INDEX idx_valores_extraidos_positivos
    ON valores_extraidos(chave_relativa, valor_centavos) WHERE valor_centavos > 0;

CREATE INDEX idx_contas_historico_pendentes
    ON contas_historico(competencia_ano, competencia_mes, entidade_nome, valor_centavos)
    WHERE valor_centavos IS NULL OR valor_centavos = 0;
