-- Proteção dos dados: estado das camadas, histórico append-only e indicadores.
-- Esquema de proteção e backups cifrados. Só para frente, como as anteriores:
-- a volta é restaurar o backup pré-migração. Camadas 3 (banco cifrado) e 7 (backup cifrado) não têm
-- coluna: a 3 vem do cabeçalho do arquivo e do Cofre, a 7 do último teste de restauração no log.

-- 1. Dimensão: as 8 camadas, na ordem em que a tela mostra.
CREATE TABLE protecao_camadas (
    id TEXT PRIMARY KEY CHECK (id IN
        ('discoProtegido','pastasSeguras','bancoCifrado','modoPrivacidade',
         'capturaBloqueada','bloqueioInatividade','backupCifrado','resumoIA')),
    ordem INTEGER NOT NULL UNIQUE CHECK (ordem BETWEEN 1 AND 8),
    nome TEXT NOT NULL CHECK (length(nome) BETWEEN 1 AND 40)
);

INSERT INTO protecao_camadas (id, ordem, nome) VALUES
    ('discoProtegido',      1, 'Disco protegido'),
    ('pastasSeguras',       2, 'Pastas seguras'),
    ('bancoCifrado',        3, 'Banco cifrado'),
    ('modoPrivacidade',     4, 'Modo privacidade'),
    ('capturaBloqueada',    5, 'Captura de tela bloqueada'),
    ('bloqueioInatividade', 6, 'Bloqueio por inatividade'),
    ('backupCifrado',       7, 'Backup cifrado'),
    ('resumoIA',        8, 'Resumo para IA');

-- 2. Estado atual: uma linha que nunca se apaga. Datas "desde quando" vêm do log (R3), não daqui.
CREATE TABLE protecao_config (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    disco_protegido_declarado INTEGER NOT NULL DEFAULT 0 CHECK (disco_protegido_declarado IN (0, 1)),
    pastas_seguras_ativo INTEGER NOT NULL DEFAULT 1 CHECK (pastas_seguras_ativo IN (0, 1)),
    modo_privacidade_ligado INTEGER NOT NULL DEFAULT 0 CHECK (modo_privacidade_ligado IN (0, 1)),
    modo_privacidade_sempre_oculto INTEGER NOT NULL DEFAULT 0 CHECK (modo_privacidade_sempre_oculto IN (0, 1)),
    captura_bloqueada_ativo INTEGER NOT NULL DEFAULT 0 CHECK (captura_bloqueada_ativo IN (0, 1)),
    inatividade_bloqueio_ativo INTEGER NOT NULL DEFAULT 0 CHECK (inatividade_bloqueio_ativo IN (0, 1)),
    inatividade_travar_bandeja INTEGER NOT NULL DEFAULT 0 CHECK (inatividade_travar_bandeja IN (0, 1)),
    resumo_ia_ativo INTEGER NOT NULL DEFAULT 0 CHECK (resumo_ia_ativo IN (0, 1)),
    resumo_ia_caminho TEXT CHECK (resumo_ia_caminho IS NULL OR length(resumo_ia_caminho) BETWEEN 3 AND 260),
    atualizado_em TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    CHECK (modo_privacidade_sempre_oculto = 0 OR modo_privacidade_ligado = 1),
    CHECK (resumo_ia_ativo = 0 OR resumo_ia_caminho IS NOT NULL)
);

-- R8: a trava por inatividade nasce igual ao PIN de hoje, para a migração não desligar quem já usa.
INSERT INTO protecao_config (id, inatividade_bloqueio_ativo)
VALUES (1, COALESCE((SELECT ativo FROM seguranca WHERE id = 1), 0));

-- 3. Histórico append-only. `detalhes` é só código: letras minúsculas e `_`, então dígito, espaço, barra
-- e `R$` são recusados pelo banco e CPF, valor, caminho, PIN ou frase não cabem.
CREATE TABLE protecao_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    camada TEXT NOT NULL REFERENCES protecao_camadas(id),
    acao TEXT NOT NULL CHECK (acao IN ('estado_inicial','ligar','desligar','configurar','verificar','testar')),
    detalhes TEXT CHECK (detalhes IS NULL OR (length(detalhes) BETWEEN 1 AND 40 AND detalhes NOT GLOB '*[^a-z_]*')),
    registrado_em TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_protecao_log_camada_acao_registrado ON protecao_log(camada, acao, registrado_em);

-- O histórico começa datado: uma linha por camada que tem interruptor no banco.
INSERT INTO protecao_log (camada, acao, detalhes)
SELECT 'discoProtegido', 'estado_inicial', CASE disco_protegido_declarado WHEN 1 THEN 'ligada' ELSE 'desligada' END FROM protecao_config
UNION ALL
SELECT 'pastasSeguras', 'estado_inicial', CASE pastas_seguras_ativo WHEN 1 THEN 'ligada' ELSE 'desligada' END FROM protecao_config
UNION ALL
SELECT 'modoPrivacidade', 'estado_inicial', CASE modo_privacidade_ligado WHEN 1 THEN 'ligada' ELSE 'desligada' END FROM protecao_config
UNION ALL
SELECT 'capturaBloqueada', 'estado_inicial', CASE captura_bloqueada_ativo WHEN 1 THEN 'ligada' ELSE 'desligada' END FROM protecao_config
UNION ALL
SELECT 'bloqueioInatividade', 'estado_inicial', CASE inatividade_bloqueio_ativo WHEN 1 THEN 'ligada' ELSE 'desligada' END FROM protecao_config
UNION ALL
SELECT 'resumoIA', 'estado_inicial', CASE resumo_ia_ativo WHEN 1 THEN 'ligada' ELSE 'desligada' END FROM protecao_config;

-- 4. Gatilhos. Log append-only e configuração que nunca se apaga.
CREATE TRIGGER trg_protecao_log_sem_update
BEFORE UPDATE ON protecao_log
BEGIN
    SELECT RAISE(ABORT, 'protecao_log é append-only');
END;

CREATE TRIGGER trg_protecao_log_sem_delete
BEFORE DELETE ON protecao_log
BEGIN
    SELECT RAISE(ABORT, 'protecao_log é append-only');
END;

CREATE TRIGGER trg_protecao_config_sem_delete
BEFORE DELETE ON protecao_config
BEGIN
    SELECT RAISE(ABORT, 'protecao_config nunca é apagada');
END;

-- Um gatilho por interruptor: nenhum caminho de código escapa do log. `UPDATE OF` + `WHEN` só disparam
-- quando o valor muda; mexer só em `atualizado_em` ou repetir o valor não deixa linha. Desfazer (5 s) é
-- gravar o valor oposto e deixa as duas linhas.
CREATE TRIGGER trg_protecao_disco_log
AFTER UPDATE OF disco_protegido_declarado ON protecao_config
WHEN OLD.disco_protegido_declarado IS NOT NEW.disco_protegido_declarado
BEGIN
    INSERT INTO protecao_log (camada, acao, detalhes) VALUES ('discoProtegido',
        CASE NEW.disco_protegido_declarado WHEN 1 THEN 'ligar' ELSE 'desligar' END,
        CASE NEW.disco_protegido_declarado WHEN 1 THEN 'ligada' ELSE 'desligada' END);
END;

CREATE TRIGGER trg_protecao_pastas_log
AFTER UPDATE OF pastas_seguras_ativo ON protecao_config
WHEN OLD.pastas_seguras_ativo IS NOT NEW.pastas_seguras_ativo
BEGIN
    INSERT INTO protecao_log (camada, acao, detalhes) VALUES ('pastasSeguras',
        CASE NEW.pastas_seguras_ativo WHEN 1 THEN 'ligar' ELSE 'desligar' END,
        CASE NEW.pastas_seguras_ativo WHEN 1 THEN 'ligada' ELSE 'desligada' END);
END;

CREATE TRIGGER trg_protecao_privacidade_log
AFTER UPDATE OF modo_privacidade_ligado ON protecao_config
WHEN OLD.modo_privacidade_ligado IS NOT NEW.modo_privacidade_ligado
BEGIN
    INSERT INTO protecao_log (camada, acao, detalhes) VALUES ('modoPrivacidade',
        CASE NEW.modo_privacidade_ligado WHEN 1 THEN 'ligar' ELSE 'desligar' END,
        CASE NEW.modo_privacidade_ligado WHEN 1 THEN 'ligada' ELSE 'desligada' END);
END;

CREATE TRIGGER trg_protecao_sempre_oculto_log
AFTER UPDATE OF modo_privacidade_sempre_oculto ON protecao_config
WHEN OLD.modo_privacidade_sempre_oculto IS NOT NEW.modo_privacidade_sempre_oculto
BEGIN
    INSERT INTO protecao_log (camada, acao, detalhes) VALUES ('modoPrivacidade', 'configurar',
        CASE NEW.modo_privacidade_sempre_oculto WHEN 1 THEN 'sempre_oculto_ligado' ELSE 'sempre_oculto_desligado' END);
END;

CREATE TRIGGER trg_protecao_captura_log
AFTER UPDATE OF captura_bloqueada_ativo ON protecao_config
WHEN OLD.captura_bloqueada_ativo IS NOT NEW.captura_bloqueada_ativo
BEGIN
    INSERT INTO protecao_log (camada, acao, detalhes) VALUES ('capturaBloqueada',
        CASE NEW.captura_bloqueada_ativo WHEN 1 THEN 'ligar' ELSE 'desligar' END,
        CASE NEW.captura_bloqueada_ativo WHEN 1 THEN 'ligada' ELSE 'desligada' END);
END;

CREATE TRIGGER trg_protecao_inatividade_log
AFTER UPDATE OF inatividade_bloqueio_ativo ON protecao_config
WHEN OLD.inatividade_bloqueio_ativo IS NOT NEW.inatividade_bloqueio_ativo
BEGIN
    INSERT INTO protecao_log (camada, acao, detalhes) VALUES ('bloqueioInatividade',
        CASE NEW.inatividade_bloqueio_ativo WHEN 1 THEN 'ligar' ELSE 'desligar' END,
        CASE NEW.inatividade_bloqueio_ativo WHEN 1 THEN 'ligada' ELSE 'desligada' END);
END;

CREATE TRIGGER trg_protecao_travar_bandeja_log
AFTER UPDATE OF inatividade_travar_bandeja ON protecao_config
WHEN OLD.inatividade_travar_bandeja IS NOT NEW.inatividade_travar_bandeja
BEGIN
    INSERT INTO protecao_log (camada, acao, detalhes) VALUES ('bloqueioInatividade', 'configurar',
        CASE NEW.inatividade_travar_bandeja WHEN 1 THEN 'travar_bandeja_ligado' ELSE 'travar_bandeja_desligado' END);
END;

CREATE TRIGGER trg_protecao_resumo_log
AFTER UPDATE OF resumo_ia_ativo ON protecao_config
WHEN OLD.resumo_ia_ativo IS NOT NEW.resumo_ia_ativo
BEGIN
    INSERT INTO protecao_log (camada, acao, detalhes) VALUES ('resumoIA',
        CASE NEW.resumo_ia_ativo WHEN 1 THEN 'ligar' ELSE 'desligar' END,
        CASE NEW.resumo_ia_ativo WHEN 1 THEN 'ligada' ELSE 'desligada' END);
END;

-- O caminho nunca vai para o log, só o fato de ter mudado.
CREATE TRIGGER trg_protecao_resumo_caminho_log
AFTER UPDATE OF resumo_ia_caminho ON protecao_config
WHEN OLD.resumo_ia_caminho IS NOT NEW.resumo_ia_caminho
BEGIN
    INSERT INTO protecao_log (camada, acao, detalhes) VALUES ('resumoIA', 'configurar', 'caminho_alterado');
END;

-- 5. Indicadores. Sem now() dentro das views: "há quantos dias" é do Rust, com relógio injetável.
-- Dimensão para juntar nas ferramentas externas (mesmo padrão de vw_dim_tipo_ativo).
CREATE VIEW vw_dim_protecao_camada AS
SELECT id AS camada, ordem, nome FROM protecao_camadas;

-- Estado atual em uma linha: os 8 interruptores e as datas derivadas do log (R3). Não traz o caminho do
-- resumo: o placar, o aviso de pastas e a regra dos 7 dias do backup cifrado não precisam dele.
CREATE VIEW vw_protecao_atual AS
SELECT
    c.disco_protegido_declarado,
    c.pastas_seguras_ativo,
    c.modo_privacidade_ligado,
    c.modo_privacidade_sempre_oculto,
    c.captura_bloqueada_ativo,
    c.inatividade_bloqueio_ativo,
    c.inatividade_travar_bandeja,
    c.resumo_ia_ativo,
    c.atualizado_em,
    CASE WHEN c.disco_protegido_declarado = 1 THEN
        (SELECT MAX(l.registrado_em) FROM protecao_log l
          WHERE l.camada = 'discoProtegido' AND l.acao IN ('ligar','estado_inicial') AND l.detalhes = 'ligada')
    END AS disco_declarado_em,
    (SELECT MAX(l.registrado_em) FROM protecao_log l
      WHERE l.camada = 'pastasSeguras' AND l.acao = 'verificar') AS pastas_verificadas_em,
    (SELECT l.detalhes FROM protecao_log l
      WHERE l.camada = 'pastasSeguras' AND l.acao = 'verificar'
      ORDER BY l.registrado_em DESC, l.id DESC LIMIT 1) AS pastas_ultimo_resultado,
    (SELECT MAX(l.registrado_em) FROM protecao_log l
      WHERE l.camada = 'backupCifrado' AND l.acao = 'testar' AND l.detalhes = 'teste_restauracao_ok')
        AS backup_cifrado_testado_em,
    (SELECT MAX(l.registrado_em) FROM protecao_log l
      WHERE l.camada = 'resumoIA' AND l.acao = 'configurar' AND l.detalhes = 'resumo_gravado')
        AS resumo_gravado_em
FROM protecao_config c;

-- Períodos em que cada camada ficou ligada ou desligada; `vigente_ate` NULL = período em curso.
-- Só estado_inicial, ligar e desligar abrem período: configurar e verificar não mudam o estado.
CREATE VIEW vw_protecao_camadas_versoes AS
WITH mudancas AS (
    SELECT id, camada, registrado_em AS vigente_de,
           CASE WHEN acao = 'ligar' OR (acao = 'estado_inicial' AND detalhes = 'ligada') THEN 1 ELSE 0 END AS ligada
      FROM protecao_log
     WHERE acao IN ('estado_inicial','ligar','desligar')
)
SELECT camada, ligada, vigente_de,
       LEAD(vigente_de) OVER (PARTITION BY camada ORDER BY vigente_de, id) AS vigente_ate
  FROM mudancas;

-- Eventos por mês, camada e ação: alimenta o resumo do mês e a auditoria.
CREATE VIEW vw_protecao_eventos_mensal AS
SELECT
    strftime('%Y-%m-01', registrado_em) AS competencia,
    CAST(strftime('%Y', registrado_em) AS INTEGER) AS ano,
    CAST(strftime('%m', registrado_em) AS INTEGER) AS mes,
    camada,
    acao,
    COUNT(*) AS eventos
  FROM protecao_log
 GROUP BY competencia, ano, mes, camada, acao;
