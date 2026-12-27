-- Snapshot analítico do histórico de contas (Jan/2023+), gerado sob demanda
-- pelo comando `migracao_materializar_historico`. NÃO é lido por nenhum
-- caminho ao vivo da app (Extrato/Orçamentos/Visão Geral do mês corrente
-- continuam 100% via escanear_mes_completo, filesystem como fonte de
-- verdade). Existe só para (a) alimentar o gráfico
-- "Evolução de Gastos" (histórico agregado, não fonte por-conta) e (b)
-- exportação futura pra BigQuery/Power BI. Reexecutar a materialização é
-- sempre seguro: upsert por chave natural, nunca acumula duplicata.
CREATE TABLE contas_historico (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    entidade_chave TEXT,
    entidade_nome TEXT NOT NULL,
    categoria TEXT NOT NULL,
    competencia_ano TEXT NOT NULL CHECK (competencia_ano GLOB '[0-9][0-9][0-9][0-9]'),
    competencia_mes TEXT NOT NULL CHECK (competencia_mes IN
      ('JAN','FEV','MAR','ABR','MAI','JUN','JUL','AGO','SET','OUT','NOV','DEZ')),
    parcela INTEGER,
    valor_centavos INTEGER,
    previsto_centavos INTEGER,
    vencimento TEXT,
    status TEXT,
    origem TEXT,
    avulso INTEGER NOT NULL DEFAULT 0,
    materializado_em TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
-- Chave natural via índice de expressão (não UNIQUE de tabela — SQLite
-- proíbe expressão em UNIQUE/PRIMARY KEY de CREATE TABLE, só em índice).
-- entidade_chave fica fora dela porque pode ser NULL (avulsos/não-
-- classificados) — UNIQUE não deduplica NULL contra NULL em SQLite.
-- entidade_nome é sempre preenchido em ContaSaida.
CREATE UNIQUE INDEX idx_contas_historico_chave_natural
    ON contas_historico(entidade_nome, competencia_ano, competencia_mes, COALESCE(parcela, 0));
CREATE INDEX idx_contas_historico_competencia ON contas_historico(competencia_ano, competencia_mes);
CREATE INDEX idx_contas_historico_categoria ON contas_historico(categoria);
