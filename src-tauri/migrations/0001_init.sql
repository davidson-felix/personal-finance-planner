CREATE TABLE app_config (chave TEXT PRIMARY KEY, valor TEXT);
-- chaves: 'raiz_documentos', 'destino_versoes', 'arquivo_anotacoes'

CREATE TABLE conta_overrides (
    id TEXT PRIMARY KEY,                 -- chaveGrupo() ou id de avulso
    valor_centavos INTEGER, previsto_centavos INTEGER,
    status TEXT, observacao TEXT, vencimento TEXT,
    atualizado_em TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE valores_extraidos (
    chave_relativa TEXT PRIMARY KEY,     -- caminho relativo/minusculo (chaveCache)
    valor_centavos INTEGER,
    confianca TEXT NOT NULL CHECK (confianca IN ('alta','baixa','nenhuma')),
    motivo TEXT, vencimento TEXT,
    desconto_valor_centavos INTEGER, desconto_ate TEXT,
    tamanho_bytes INTEGER NOT NULL, schema_extrator INTEGER NOT NULL,
    arquivo TEXT NOT NULL,
    atualizado_em TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE lancamentos_avulsos (
    id TEXT PRIMARY KEY, categoria TEXT NOT NULL DEFAULT 'Outros',
    valor_centavos INTEGER NOT NULL CHECK (valor_centavos > 0),
    ano TEXT NOT NULL CHECK (ano GLOB '[0-9][0-9][0-9][0-9]'),
    mes TEXT NOT NULL CHECK (mes IN ('JAN','FEV','MAR','ABR','MAI','JUN','JUL','AGO','SET','OUT','NOV','DEZ')),
    descricao TEXT CHECK (length(descricao) <= 200), criado_em TEXT NOT NULL
);

CREATE TABLE orcamento_metas (categoria TEXT PRIMARY KEY, valor_centavos INTEGER NOT NULL);

CREATE TABLE seguranca (
    id INTEGER PRIMARY KEY CHECK (id = 1), ativo INTEGER NOT NULL DEFAULT 0,
    salt_hex TEXT NOT NULL DEFAULT '', hash_hex TEXT NOT NULL DEFAULT '',
    iteracoes INTEGER NOT NULL DEFAULT 600000, minutos_auto_trava INTEGER NOT NULL DEFAULT 15
);

CREATE TABLE dic_entidades (chave TEXT PRIMARY KEY, nome TEXT NOT NULL, categoria TEXT NOT NULL);
CREATE TABLE dic_aliases (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    entidade_chave TEXT NOT NULL REFERENCES dic_entidades(chave) ON DELETE CASCADE,
    alias TEXT NOT NULL, UNIQUE(entidade_chave, alias)
);
CREATE TABLE dic_listas (
    lista TEXT NOT NULL CHECK (lista IN
      ('marcadores_pagamento','tokens_ruido','frases_nao_conta','extensoes_aceitas','marcadores_anulada')),
    valor TEXT NOT NULL, PRIMARY KEY (lista, valor)
);
