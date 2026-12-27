-- Meta de alocação-alvo por classe patrimonial (Motor de Alocação-Alvo e
-- Aporte Inteligente). Uma linha por classe, sem histórico de mudança —
-- diferente de portfolio_cotacoes/taxas_cambio (que são log append-only
-- porque o valor de mercado muda sozinho), a meta só muda quando o usuário
-- decide, e hoje (v1) nem há UI para editá-la. `atualizado_em` já existe
-- para não precisar de outra migration no dia em que a edição chegar.
CREATE TABLE portfolio_metas (
    classe TEXT PRIMARY KEY,
    percentual_alvo REAL NOT NULL CHECK (percentual_alvo >= 0 AND percentual_alvo <= 100),
    atualizado_em TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- Seed inicial das 4 classes fechadas do Motor de Alocação-Alvo v1. Mapeamento
-- de portfolio_ativos.tipo -> classe fica em código
-- (src-tauri/src/portfolio/metas.rs::classe_por_tipo), não no banco, porque
-- é uma regra de negócio fixa e testável, não um dado que o usuário edita.
-- 40 + 30 + 20 + 10 = 100 por design (não é obrigatório pelo schema, mas é
-- verificado em teste Rust).
INSERT INTO portfolio_metas (classe, percentual_alvo) VALUES
    ('Renda Fixa', 40.0),
    ('Ações BR', 30.0),
    ('FIIs', 20.0),
    ('Internacional/Cripto', 10.0);
