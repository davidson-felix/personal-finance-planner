-- Candidatos a receita / renda extra para confirmação.
-- Arquivos com indício de receita identificados fora da pasta ou com sentido ambíguo (Pix enviado).
CREATE TABLE renda_extra_candidatos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ano TEXT NOT NULL CHECK (ano GLOB '[0-9][0-9][0-9][0-9]'),
    mes TEXT NOT NULL CHECK (mes GLOB '[0-9][0-9]' AND mes BETWEEN '01' AND '12'),
    valor_centavos INTEGER CHECK (valor_centavos IS NULL OR (valor_centavos > 0 AND valor_centavos <= 1000000000000)),
    descricao TEXT NOT NULL CHECK (length(trim(descricao)) BETWEEN 1 AND 80),
    motivo TEXT NOT NULL CHECK (motivo IN ('nome', 'recebido', 'enviado_na_pasta', 'leitura_incerta')),
    caminho_documento TEXT NOT NULL,
    hash_sha256 TEXT NOT NULL UNIQUE CHECK (length(hash_sha256) = 64),
    estado TEXT NOT NULL DEFAULT 'pendente' CHECK (estado IN ('pendente', 'confirmado', 'recusado')),
    visto_em TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    decidido_em TEXT
);

CREATE INDEX idx_renda_extra_candidatos_pendentes ON renda_extra_candidatos(ano, mes) WHERE estado = 'pendente';
