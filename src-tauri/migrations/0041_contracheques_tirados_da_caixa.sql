-- Contracheques de pagamento tirados da Caixa de entrada de forma permanente.
-- Guarda o caminho do arquivo para que pendentes_da_pasta ignore o contracheque, sem mover nem apagar
-- o PDF da pasta Proventos. Usado quando o mês já está guardado no histórico e o usuário escolhe
-- dispensar a exibição do contracheque na conferência em lote. O Desfazer remove a linha desta tabela.
CREATE TABLE caixa_contracheques_tirados (
    caminho TEXT PRIMARY KEY CHECK (length(caminho) BETWEEN 1 AND 1024),
    tirado_em TEXT NOT NULL DEFAULT (datetime('now'))
);
