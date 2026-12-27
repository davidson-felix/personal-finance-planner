-- Log append-only, mesmo padrão de portfolio_cotacoes/taxas_cambio: toda
-- baixa/reversão é uma linha NOVA, nunca UPDATE/DELETE. conta_id é TEXT sem
-- FK real (não existe tabela `contas` — id é derivado de chave_grupo() e
-- pode ficar órfão se o scan mudar depois), por isso a linha carrega um
-- snapshot da conta no momento da ação. `conciliacoes_log` nunca é fonte de
-- verdade de "está pago" — isso continua sendo `conta_overrides.status`.
CREATE TABLE conciliacoes_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    conta_id TEXT NOT NULL,
    acao TEXT NOT NULL CHECK (acao IN ('baixa','reversao')),
    entidade_nome TEXT NOT NULL,
    valor_centavos INTEGER,
    vencimento TEXT,
    competencia_ano TEXT NOT NULL,
    competencia_mes TEXT NOT NULL,
    status_anterior TEXT,              -- pra reversão restaurar o exato valor de antes
    arquivo_comprovante TEXT,
    origem TEXT NOT NULL CHECK (origem IN ('sugestao_auto','manual')),
    confianca_sugestao TEXT CHECK (confianca_sugestao IN ('alta','media','manual')),
    criado_em TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_conciliacoes_log_conta_id ON conciliacoes_log(conta_id, criado_em DESC);
