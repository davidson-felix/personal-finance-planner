-- Contracheques de pagamento de empregador (cc<id>-MMAAAA.pdf):
-- emitidos como prévia no mês MM/AAAA e pagos no 1º dia útil do mês seguinte.
-- Desloca lançamentos já gravados (+1 mês) em proventos_historico e no cache valores_extraidos.

CREATE TEMP TABLE _cc_candidatos AS
SELECT
    id,
    ano,
    mes,
    CASE
        WHEN mes = '12' THEN printf('%04d', CAST(ano AS INTEGER) + 1)
        ELSE ano
    END AS novo_ano,
    CASE
        WHEN mes = '12' THEN '01'
        ELSE printf('%02d', CAST(mes AS INTEGER) + 1)
    END AS novo_mes,
    valor_liquido_centavos,
    origem,
    caminho_documento,
    hash_sha256,
    confirmado_em
FROM proventos_historico
WHERE desfeito_em IS NULL
  AND origem = 'holerite'
  AND caminho_documento IS NOT NULL
  AND length(caminho_documento) >= 14
  AND substr(replace(lower(caminho_documento), '\', '/'), -11) GLOB '-[0-9][0-9][0-9][0-9][0-9][0-9].pdf'
  AND substr(replace(lower(caminho_documento), '\', '/'), -10, 2) BETWEEN '01' AND '12'
  AND CAST(substr(replace(lower(caminho_documento), '\', '/'), -8, 4) AS INTEGER) BETWEEN 2000 AND 2099
  AND length(rtrim(substr(replace(lower(caminho_documento), '\', '/'), 1, length(replace(lower(caminho_documento), '\', '/')) - 11), '0123456789'))
      < length(replace(lower(caminho_documento), '\', '/')) - 11
  AND (
      rtrim(substr(replace(lower(caminho_documento), '\', '/'), 1, length(replace(lower(caminho_documento), '\', '/')) - 11), '0123456789') = 'cc'
      OR substr(rtrim(substr(replace(lower(caminho_documento), '\', '/'), 1, length(replace(lower(caminho_documento), '\', '/')) - 11), '0123456789'), -3) = '/cc'
  )
  AND ano = substr(replace(lower(caminho_documento), '\', '/'), -8, 4)
  AND mes = substr(replace(lower(caminho_documento), '\', '/'), -10, 2);

-- Guardião contra colisão com linha ativa já existente fora do conjunto (ex.: manual ou já migrada),
-- propagando bloqueio para qualquer cadeia anterior que dependeria dessa vaga.
WITH RECURSIVE bloqueados(id) AS (
    SELECT c.id
    FROM _cc_candidatos c
    WHERE EXISTS (
        SELECT 1
        FROM proventos_historico p
        WHERE p.desfeito_em IS NULL
          AND p.ano = c.novo_ano
          AND p.mes = c.novo_mes
          AND p.id NOT IN (SELECT id FROM _cc_candidatos)
    )
    UNION
    SELECT c.id
    FROM _cc_candidatos c
    JOIN _cc_candidatos prox
      ON prox.ano = c.novo_ano
     AND prox.mes = c.novo_mes
    JOIN bloqueados b
      ON b.id = prox.id
)
DELETE FROM _cc_candidatos
WHERE id IN (SELECT id FROM bloqueados);

-- Respeita trg_proventos_historico_so_desfaz: marca os antigos como desfeitos antes de reinserir.
UPDATE proventos_historico
SET desfeito_em = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE id IN (SELECT id FROM _cc_candidatos);

INSERT INTO proventos_historico (ano, mes, valor_liquido_centavos, origem, caminho_documento, hash_sha256, confirmado_em)
SELECT novo_ano, novo_mes, valor_liquido_centavos, origem, caminho_documento, hash_sha256, confirmado_em
FROM _cc_candidatos
ORDER BY id;

DROP TABLE _cc_candidatos;

-- Alinha também o cache valores_extraidos para que SubAbaContracheque (contracheque_do_ano) case sem esperar releitura.
UPDATE valores_extraidos
SET
    ano_referencia = CASE
        WHEN mes_referencia = '12' THEN printf('%04d', CAST(ano_referencia AS INTEGER) + 1)
        ELSE ano_referencia
    END,
    mes_referencia = CASE
        WHEN mes_referencia = '12' THEN '01'
        ELSE printf('%02d', CAST(mes_referencia AS INTEGER) + 1)
    END
WHERE ano_referencia IS NOT NULL
  AND mes_referencia IS NOT NULL
  AND schema_extrator < 18
  AND length(chave_relativa) >= 14
  AND substr(replace(lower(chave_relativa), '\', '/'), -11) GLOB '-[0-9][0-9][0-9][0-9][0-9][0-9].pdf'
  AND substr(replace(lower(chave_relativa), '\', '/'), -10, 2) BETWEEN '01' AND '12'
  AND CAST(substr(replace(lower(chave_relativa), '\', '/'), -8, 4) AS INTEGER) BETWEEN 2000 AND 2099
  AND length(rtrim(substr(replace(lower(chave_relativa), '\', '/'), 1, length(replace(lower(chave_relativa), '\', '/')) - 11), '0123456789'))
      < length(replace(lower(chave_relativa), '\', '/')) - 11
  AND (
      rtrim(substr(replace(lower(chave_relativa), '\', '/'), 1, length(replace(lower(chave_relativa), '\', '/')) - 11), '0123456789') = 'cc'
      OR substr(rtrim(substr(replace(lower(chave_relativa), '\', '/'), 1, length(replace(lower(chave_relativa), '\', '/')) - 11), '0123456789'), -3) = '/cc'
  )
  AND ano_referencia = substr(replace(lower(chave_relativa), '\', '/'), -8, 4)
  AND mes_referencia = substr(replace(lower(chave_relativa), '\', '/'), -10, 2);
