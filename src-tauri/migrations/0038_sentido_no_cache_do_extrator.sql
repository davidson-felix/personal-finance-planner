-- Sentido do comprovante no cache do extrator ( item 7): o extrator (schema 12) diz se o comprovante
-- e um Pix/transferencia 'recebido' ou 'enviado'. NULL = nao e comprovante, nao lido ou sentido nao identificado
-- (tratado como despesa, como antes). Para sentido 'recebido', a coluna destinatario guarda o REMETENTE.
ALTER TABLE valores_extraidos ADD COLUMN sentido TEXT
    CHECK (sentido IS NULL OR sentido IN ('recebido', 'enviado'));
