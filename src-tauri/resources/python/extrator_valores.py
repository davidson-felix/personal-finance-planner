#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
extrator_valores.py — le o valor a pagar de faturas e boletos em PDF ou
imagem (.jpg/.jpeg/.png/.webp, via OCR local com Tesseract).

Projetado para extrair valores de faturas e comprovantes comuns
(PDF com texto, PDF criptografado, imagem escaneada ou arquivo corrompido).

Imagem usa OCR local (pytesseract + Tesseract-OCR, instalado a parte —
excecao controlada para leitura de PDF). 100% local,
nunca em nuvem. Confianca de OCR nunca sai 'alta' automaticamente.

Nunca levanta excecao para o chamador: toda falha vira confianca='nenhuma'.

Uso:
    python extrator_valores.py --raiz "<raiz>" [--ano 2025] [--mes DEZ]
    python extrator_valores.py --raiz "<raiz>" --tudo
Escreve JSON em stdout:
  { "<caminho minusculo>": {valor, confianca, vencimento, descontoValor,
                             descontoAte, motivo} }
vencimento e 'aaaa-mm-dd' (string) ou None — extraido pela mesma tecnica de
frase-chave + janela usada para valor, mas sem lista de bloqueio (ver
FRASES_VENCIMENTO/RE_DATA/avaliar_vencimento abaixo).
descontoValor/descontoAte: desconto por pagamento antecipado (ex.: boleto que
oferece desconto se pago antes do vencimento oficial). Os dois so vem
preenchidos juntos, quando o par de frases calibradas aparece no documento
(ver avaliar_desconto abaixo); sem isso, ambos None — nunca um numero
adivinhado.
faixas: lista de {ate, valor, tipo, regra?} ordenada por data (ver
avaliar_faixas) ou None. Dinheiro em reais (float), como valor/descontoValor.
dataPagamento: 'aaaa-mm-dd' so para comprovante (ver eh_comprovante), que sai
sempre com vencimento/faixas/desconto = None.
"""

import argparse
import contextlib
import datetime
import decimal
import difflib
import json
import os
import re
import sys
import unicodedata

import logging
import warnings

warnings.filterwarnings("ignore")
logging.getLogger("pdfminer").setLevel(logging.ERROR)

try:
    import pypdf
except ImportError:
    print(json.dumps({"_erro": "pypdf nao instalado. Rode: pip install pypdf"}), flush=True)
    sys.exit(0)

# pdfplumber e OPCIONAL mas fortemente recomendado: oferece melhor fidelidade
# na leitura de tabelas e colunas do que o fallback pypdf. Sem ele o extrator
# ainda funciona para PDFs simples.
try:
    import pdfplumber
    TEM_PLUMBER = True
except ImportError:
    TEM_PLUMBER = False

# OCR local (Tesseract) para imagem de comprovante/fatura (.jpg/.png/.webp).
# Dependencia opcional para leitura de PDF/OCR,
# secao "Decisoes de projeto". pytesseract e so um wrapper fino que chama o
# binario tesseract.exe via subprocess; sem o binario instalado, cai no
# mesmo padrao de "nunca lanca, confianca nenhuma" do resto do arquivo.
try:
    import pytesseract
    from PIL import Image
    TEM_PYTESSERACT = True
except ImportError:
    TEM_PYTESSERACT = False

# Pillow e dependencia obrigatoria (requirements.txt), mas importada a parte
# do bloco do pytesseract acima para o modo --miniatura (que nao usa OCR)
# nao ficar refem de o Tesseract-OCR/pytesseract estarem instalados.
try:
    from PIL import Image
    TEM_PILLOW = True
except ImportError:
    TEM_PILLOW = False

# Candidatos ao binario do Tesseract, mesmo espirito dos candidatos de
# interprete Python usados pelo lado Node (main.js): tenta o PATH primeiro,
# depois o local padrao do instalador oficial UB-Mannheim no Windows.
CANDIDATOS_TESSERACT = ["tesseract", r"C:\Program Files\Tesseract-OCR\tesseract.exe"]

# Sobe toda vez que um campo novo entra no dict de saida de extrair_valor()
# OU a logica de um campo existente muda (nao so quando um campo e novo).
# O cache por tamanho (main(), abaixo) so reaproveita uma entrada antiga
# quando ela tambem tem essa versao — sem isso, um campo novo (como
# descontoValor/descontoAte, 01/09/2026) nunca apareceria nos documentos ja em
# cache, so em arquivo novo dali pra frente. Achado real: a primeira versao
# do desconto por antecipacao rodou certo isolada mas devolvia None/None
# dentro do app, porque o arquivo daquele mes ja estava em cache com o
# tamanho antigo. 3 -> RE_VENCIMENTO_COMPACTO (01/09/2026): faturas de
# energia formato DANF3e (Light) ja estavam em cache com vencimento=None.
# 4 -> bloqueio so antes do 1o valor em "total a pagar" (16/09/2026, zero
# falso da agua SET26) e motivo explicito de PDF com senha (28/09/2026): a
# correcao de 16/09 nao subiu o schema e o 0 antigo ficou preso no cache.
# 5 -> faixas de pagamento (desconto/normal/encargo) e comprovante sem
# vencimento, com dataPagamento (28/09/2026).
# 6 -> reextrai o cache gravado com o OCR quebrado (28/09/2026).
# 7 -> frases-chave novas (Oi, total pago), layouts sem rotulo (DANF3e de
# energia, comprovante de Pix) e frase aproximada no OCR (28/09/2026).
# 8 -> data de pagamento dos comprovantes em imagem (99Pay, Inter, guia de imposto):
# sem ela a conta paga seguia "a pagar" (fatura telecom).
# 9 -> destinatario do comprovante e arquivo da Caixa de entrada sempre como
# comprovante (caixa de entrada do celular, 11/10/2026).
# 10 -> extracao de holerite mensal em Contracheques de Pagamento: liquidoCentavos,
# mesReferencia e anoReferencia (23/10/2026).
# 11 -> informe anual de rendimentos: mesesDoInforme com ate 12 meses lidos
# (24/10/2026); informe ja em cache precisa ser relido para trazer os meses.
# 12 -> sentido do comprovante (recebido/enviado) e remetente para comprovante recebido (25/10/2026).
# 13 -> contracheques de pagamento e informe em pasta de renda por ano (27/10/2026).
# 14 -> mes e ano do contracheque lidos do rotulo «Mes de Pagamento» e da barra espacada (30/10/2026).
# 15 -> o Rust passa a guardar e mostrar bruto, descontos e rubricas do contracheque (01/11/2026);
# contracheque ja em cache precisa ser relido para trazer a decomposicao.
# 16 -> data do pagamento lida do rotulo "Feito em" (Banco Exemplo, 14/11/2026);
# comprovante ja em cache sem data precisa ser relido.
# 17 -> layout FOLHA-EX de contracheque: colunas TOTAL PAGAMENTO /
# TOTAL DESCONTO / TOTAL LIQUIDO e referencias com travessao/espacos (20/11/2026).
# 18 -> contracheques do empregador (DEPARTAMENTO PESSOAL/FOLHA-EX/cc*-MMAAAA) avancam +1 mes para o mes de pagamento efetivo (1o dia util seguinte).
SCHEMA_EXTRATOR = 18

# Texto unico de versao: --version (linha de comando) e o aviso de "pronto"
# do --daemon precisam dizer exatamente a mesma coisa.
VERSAO = f"extrator_valores schema={SCHEMA_EXTRATOR}"

# Versao do protocolo NDJSON do --daemon. Sobe junto com PROTOCOLO_DAEMON em
# src-tauri/src/extracao/worker.rs sempre que pedido/resposta mudar de forma;
# o app recusa um sidecar com numero diferente e pede `npm run sidecar:build`.
# 2 -> pedidos extrair/varrer levam "senhas": [{padrao, senha}] (28/09/2026).
PROTOCOLO_DAEMON = 2

# Motivos padronizados de PDF com senha de abertura. O app (Rust/React) casa
# por igualdade exata para mostrar "PDF com senha" no Extrato — nao mude o
# texto sem mudar la tambem. Nunca tentamos adivinhar/forcar a senha.
MOTIVO_PROTEGIDO = "protegido por senha"
MOTIVO_SENHA_INCORRETA = "senha incorreta"
MOTIVOS_SENHA = (MOTIVO_PROTEGIDO, MOTIVO_SENHA_INCORRETA)

MESES = ["JAN", "FEV", "MAR", "ABR", "MAI", "JUN", "JUL", "AGO", "SET", "OUT", "NOV", "DEZ"]
EXT_PDF = ".pdf"
EXT_DOCX = ".docx"
EXT_DOC = ".doc"
EXTENSOES_IMAGEM = {".jpg", ".jpeg", ".png", ".webp"}
EXTENSOES_WORD = {EXT_DOCX, EXT_DOC}
EXTENSOES_SUPORTADAS = {EXT_PDF, *EXTENSOES_IMAGEM, *EXTENSOES_WORD}

# Frases-chave de valor, por prioridade.
#   'total a pagar' -> Fatura Agua
#   'valor total'   -> Boleto IPTU, Boleto Aluguel
#   'valor a pagar' -> Fatura Energia  (ATENCAO: caso problematico, ver BLOQUEIO)
FRASES = [
    "total a pagar",
    "valor total",
    "valor a pagar",
    "valor do documento",
    "valor cobrado",
    "total da fatura",
    "(=) valor",
    # Schema 7 (28/09/2026), calibradas contra os PDFs 'baixa' reais:
    #   'valor pra pagamento' -> Fatura Oi 2023-2025 ("valor pra pagamento:
    #                            data de vencimento: / r$ 119,83 11/08/2023")
    #   'total pago'          -> recibo LATAM ("total pago r$ 336,23")
    "valor pra pagamento",
    "total pago",
    # Comprovantes (quase todos lidos por OCR, 2023-2026): o valor pago vem
    # logo depois da frase. Nubank/Itau "pix enviado", Mercado Pago/PicPay
    # "valor do pagamento" e "valor da conta", Bradesco "pagamento realizado"
    # (o OCR costuma ler o "R$" como "o *"), "transacao concluida" (Mercado
    # Pago). Ver FRASES_PRIMEIRO_VALOR.
    "pix enviado",
    "valor do pagamento",
    "valor da conta",
    "transacao concluida",
    "pagamento realizado",
    # Recebidos (Pix/transferencia recebida):
    "pix recebido",
    "voce recebeu",
    "transferencia recebida",
]

# Frases de comprovante: vale o PRIMEIRO valor apos a frase, nao o maior da
# janela — no comprovante a janela alcanca limite, saldo e cashback.
FRASES_PRIMEIRO_VALOR = {
    "pix enviado", "valor do pagamento", "valor da conta",
    "transacao concluida", "pagamento realizado",
    "pix recebido", "voce recebeu", "transferencia recebida",
}

# Layouts sem rotulo textual junto do valor (o rotulo e desenho no PDF).
# Rodam DEPOIS das FRASES, entao so decidem documento que antes caia no
# fallback 'baixa'. Cada padrao captura o valor direto (grupos 1 e 2).
_VALOR_RE = r"(\d{1,3}(?:\.\d{3})*|\d+),(\d{2})(?!\d)(?!\s*%)"
ESTRUTURAS_VALOR = [
    # NF de energia DANF3e (formato padrao de energia): linha resumo
    # "{competencia mmm/aaaa} {vencimento} r$ {total a pagar}", a mesma de
    # RE_VENCIMENTO_COMPACTO. Conferido contra o valor do canhoto
    # ("*******404,79 ... autenticacao mecanica"). Sem ela o fallback pegava
    # o maior numero, que as vezes era a conta ANTERIOR citada na multa
    # ou o item "energia eletrica". "fev/24 r$ 384,69" (debito anterior, ano com 2 digitos)
    # nao casa de proposito.
    ("linha resumo competencia/vencimento",
     re.compile(r"\b[a-z]{3}/\d{4}[ \t]+\d{2}[/-]\d{2}[/-]\d{4}[ \t]+r\$[ \t]*" + _VALOR_RE)),
    # Comprovante de Pix (aluguel, IPTU, telecom, energia, agua, clube exemplo,
    # IPVA): cabecalho, data, "valor ..." e o valor pago logo abaixo.
    ("comprovante de pix",
     re.compile(r"comprovante de pix[ \t]*\n[^\n]*\n[ \t]*valor\b[^\n]*\n[ \t]*r\$[ \t]*" + _VALOR_RE)),
]

# OCR troca letras parecidas e perde espacos ("Valortoral", "va1or tota1").
# Na comparacao aproximada as frases e o texto perdem espacos e passam por
# esta tabela; difflib decide o resto. So vale para texto de OCR.
_OCR_PARECIDOS = str.maketrans({"1": "l", "|": "l", "i": "l", "0": "o"})
SEMELHANCA_OCR = 0.85

# Se a janela apos a frase-chave contiver qualquer um destes termos, ela e
# DESCARTADA. Exemplo: em faturas de energia, 'valor a pagar' pode trazer
# 'bandeira amarela' antes do valor devido; em faturas de gas, 'abatimento'
# ou 'tributos' podem aparecer antes do total de descontos.
BLOQUEIO = [
    "bandeira", "multa", "juros", "mora", "a.m.", "ao mes",
    "valor dia", "valor unico", "acrescimo", "desconto", "aliquota",
    "abatimento", "tributos", "base de calculo", "economia",
]

JANELA = 120  # caracteres apos a frase-chave

# Valor monetario brasileiro. O (?!\s*%) e essencial: sem ele, '14,74%',
# '1,23%' e '0,26%' (presentes na fatura de energia) seriam lidos como dinheiro.
RE_VALOR = re.compile(r"(?<![\d,.])(\d{1,3}(?:\.\d{3})*|\d+),(\d{2})(?!\d)(?!\s*%)")

# Frases-chave de vencimento, por prioridade. Mesmo espirito de FRASES: termos
# vistos nos comentarios/calibragem deste arquivo para faturas e boletos reais
# (concessionarias e boletos bancarios usam essas quatro variacoes).
FRASES_VENCIMENTO = [
    "data de vencimento",
    "data limite",
    "vence em",
    "vencimento",
]

# dd/mm/aaaa ou dd/mm/aa, separador '/' ou '-'. Sem lista de bloqueio: ao
# contrario do valor monetario, uma data de vencimento nao tem o mesmo tipo de
# falso-positivo (percentual, multa por atraso etc.) — o proprio plano que
# originou este bloco documenta essa diferenca.
RE_DATA = re.compile(r"\b(\d{2})[/-](\d{2})[/-](\d{2}|\d{4})\b")

# O cabecalho padrao FEBRABAN do "Recibo do Pagador" (bloco impresso em
# praticamente todo boleto bancario brasileiro) lineariza como:
#   "Numero do documento Nosso numero Data emissao Data vencimento ... Valor
#    documento
#    0000001 00000001-0 26/08/2026 10/09/2026 0000/00000-0 109 200,00"
# avaliar_vencimento(), ao achar a PRIMEIRA ocorrencia da frase-chave
# 'vencimento' (dentro de 'Data vencimento', no cabecalho) e olhar so pra
# frente numa janela de caracteres, pega a PRIMEIRA data que aparece depois —
# que e a de EMISSAO, porque a coluna dela vem antes da coluna de vencimento
# na linha de valores. Esta regra roda ANTES do loop de frases-chave para
# capturar esse padrao de tabela ambiguo: confirma o cabecalho 'data emissao
# data vencimento' e pega o SEGUNDO par dd/mm/aaaa que aparece depois dele (o
# primeiro e a emissao, o segundo e o vencimento). Generico de proposito.
RE_VENCIMENTO_TABELA_FEBRABAN = re.compile(
    r"data emissao data vencimento[\s\S]{0,200}?"
    r"\b\d{2}[/-]\d{2}[/-](?:\d{2}|\d{4})\b\s+"
    r"\b(\d{2})[/-](\d{2})[/-](\d{2}|\d{4})\b"
)

JANELA_DATA = JANELA  # mesma janela do valor; nao ha motivo calibrado para outra

# Fallback generico (sem nome de fornecedor): faturas de energia no formato
# "DANF3e" (NF-e de energia eletrica) nao trazem FRASES_VENCIMENTO — o
# vencimento aparece como uma data solta na linha resumo
# "{competencia mes/ano} {data} R$ {valor}" (ex.: "JUL/2026 10/08/2026 R$ 150,00").
# Generico de proposito: formato padrao de nota fiscal de energia.
RE_VENCIMENTO_COMPACTO = re.compile(
    r"\b[a-z]{3}/\d{4}\s+(\d{2})[/-](\d{2})[/-](\d{2}|\d{4})\s+r\$"
)


def chave_relativa(raiz, caminho):
    """Chave estavel do cache: caminho RELATIVO a raiz, com '/', minusculo.

    Absoluto nao serve: o Python monta o caminho a partir do --raiz recebido
    (que pode vir com '/') e o os.path.join acrescenta '\\', gerando chaves
    com separadores misturados que nunca casariam com as do Node.
    Relativo tambem torna o cache portatil se a pasta mudar de lugar.
    """
    try:
        rel = os.path.relpath(caminho, raiz)
    except ValueError:
        rel = caminho
    return rel.replace("\\", "/").lower()


def sem_acento(s):
    s = unicodedata.normalize("NFKD", s)
    return "".join(c for c in s if not unicodedata.combining(c)).lower()


def para_float(txt_int, txt_dec):
    return float(txt_int.replace(".", "") + "." + txt_dec)


def achar_valores(trecho):
    return [para_float(m.group(1), m.group(2)) for m in RE_VALOR.finditer(trecho)]


def senha_para(caminho, senhas):
    """Senha configurada pelo usuario para este arquivo, ou None.

    `senhas` = [{padrao, senha}] vindo do app pelo stdin do daemon. Casa se o
    padrao (sem acento, minusculo) aparece no NOME do arquivo. Padrao vazio
    nunca casa (senao valeria para tudo).

    Mais de um casando ("claro" e "claro movel"): tenta do padrao mais longo
    ao mais curto (empate = ordem da lista) e vale a primeira senha que abre o
    PDF. Nenhuma abre, arquivo ilegivel ou sem cifra: fica a do mais longo.
    """
    nome = sem_acento(os.path.basename(caminho))
    casadas = []
    for item in senhas or ():
        padrao = sem_acento(str(item.get("padrao") or "")).strip()
        if padrao and padrao in nome:
            casadas.append((len(padrao), item.get("senha")))
    if not casadas:
        return None
    # sort com reverse=True continua estavel: empate fica na ordem da lista.
    candidatas = [senha for _, senha in sorted(casadas, key=lambda c: c[0], reverse=True)]
    if len(candidatas) == 1:
        return candidatas[0]
    try:
        leitor = pypdf.PdfReader(caminho)
        if leitor.is_encrypted:
            for senha in candidatas:
                if _decifrar(leitor, senha):
                    return senha
    except Exception:
        pass
    return candidatas[0]


def _decifrar(leitor, senha):
    """True se o leitor pypdf ja pode ser lido: senha de usuario vazia (so
    permissao) ou a senha dada. Nunca tenta outra senha alem dessas duas."""
    for tentativa in ("",) if senha is None else ("", senha):
        try:
            if leitor.decrypt(tentativa) > 0:
                return True
        except Exception:
            pass
    return False


def verificar_protecao(caminho, senha=None):
    """None se o PDF pode ser lido; senao MOTIVO_PROTEGIDO/MOTIVO_SENHA_INCORRETA.

    Arquivo que o pypdf nem abre devolve None: quem decide o erro e o fluxo
    normal dos dois motores, como antes.
    """
    try:
        leitor = pypdf.PdfReader(caminho)
        if not leitor.is_encrypted or _decifrar(leitor, senha):
            return None
    except Exception:
        return None
    return MOTIVO_PROTEGIDO if senha is None else MOTIVO_SENHA_INCORRETA


def texto_pypdf(caminho, senha=None):
    """(texto, erro). pypdf: rapido, mas mutila digitos em alguns layouts."""
    try:
        leitor = pypdf.PdfReader(caminho)
    except Exception as e:
        # Inclui o PNG renomeado para .pdf: 'invalid pdf header: b\x89PNG'
        return "", f"{e.__class__.__name__}: {str(e)[:60]}"

    # Muitos PDFs usam senha de usuario vazia; vale tentar antes de desistir.
    if leitor.is_encrypted and not _decifrar(leitor, senha):
        return "", MOTIVO_PROTEGIDO if senha is None else MOTIVO_SENHA_INCORRETA

    try:
        return "\n".join((pg.extract_text() or "") for pg in leitor.pages), None
    except Exception as e:
        return "", f"{e.__class__.__name__}: {str(e)[:60]}"


def texto_plumber(caminho, senha=None):
    """(texto, erro). pdfplumber: melhor em layout tabular, mas nem sempre abre."""
    if not TEM_PLUMBER:
        return "", "pdfplumber indisponivel"
    try:
        with pdfplumber.open(caminho, password=senha or "") as pdf:
            return "\n".join((pg.extract_text() or "") for pg in pdf.pages), None
    except Exception as e:
        return "", f"{e.__class__.__name__}: {str(e)[:60]}"


def _valor_da_janela(janela, primeiro=False):
    """Maior valor da janela apos a frase-chave (ou o primeiro, se
    primeiro=True), ou None se nao ha valor ou se um termo de BLOQUEIO
    aparece antes do primeiro valor."""
    vals_pos = [(mm.start(), para_float(mm.group(1), mm.group(2))) for mm in RE_VALOR.finditer(janela)]
    if not vals_pos:
        return None
    if any(b in janela[:vals_pos[0][0]] for b in BLOQUEIO):
        return None                           # janela contaminada: tenta a proxima
    return vals_pos[0][1] if primeiro else max(v for _, v in vals_pos)


def _frases_aproximadas(plano):
    """(frase, fim no plano) de cada trecho parecido com uma frase de FRASES,
    na ordem de prioridade de FRASES e depois de posicao. Compara sem espacos
    e com _OCR_PARECIDOS aplicado dos dois lados."""
    posicoes = [i for i, c in enumerate(plano) if not c.isspace()]
    compacto = "".join(plano[i] for i in posicoes).translate(_OCR_PARECIDOS)
    for frase in FRASES:
        alvo = re.sub(r"\s+", "", frase).translate(_OCR_PARECIDOS)
        n = len(alvo)
        if n < 8:                              # curta demais para aproximar
            continue
        comparador = difflib.SequenceMatcher(None, "", alvo, autojunk=False)
        i = 0
        while i <= len(compacto) - n:
            trecho = compacto[i:i + n]
            if trecho[0] != alvo[0]:
                i += 1
                continue
            comparador.set_seq1(trecho)
            if comparador.quick_ratio() >= SEMELHANCA_OCR and comparador.ratio() >= SEMELHANCA_OCR:
                yield frase, posicoes[i + n - 1] + 1
                i += n
            else:
                i += 1


def avaliar(texto, ocr=False):
    """Aplica a heuristica a um texto. Retorna (valor, confianca, motivo).

    ocr=True liga a comparacao aproximada de frases-chave (erro de OCR)."""
    if not texto or len(texto.strip()) < 20:
        return None, "nenhuma", "sem texto extraivel (documento digitalizado?)"

    plano = re.sub(r"[ \t]+", " ", sem_acento(texto))

    # 1) Frase-chave com janela e lista de bloqueio.
    #
    # Regra de janela: um termo de BLOQUEIO so contamina a janela se aparecer
    # ANTES do primeiro valor monetario encontrado nela (entre a frase-chave
    # e o numero). Exemplo 1: em 'Fatura Agua EXEMPLO.pdf', "total a pagar"
    # traz R$ 100,00 antes de "BASE DE CALCULO ICMS..." — sem essa regra a
    # janela boa seria descartada e o parser cairia na 2a via (R$ 0,00).
    # Exemplo 2: em 'Boleto Multa Exemplo.pdf', "(=) Valor do Documento"
    # traz R$ 150,00 antes de "VENC. MULTA:", evitando cair no valor bruto
    # (R$ 250,00). Nos casos de 'bandeira' ou 'abatimento'/'tributos', o termo
    # bloqueado aparece antes do numero problematico.
    for frase in FRASES:
        for m in re.finditer(re.escape(frase), plano):
            valor = _valor_da_janela(plano[m.end(): m.end() + JANELA],
                                     primeiro=frase in FRASES_PRIMEIRO_VALOR)
            if valor is not None:
                return valor, "alta", f"frase-chave '{frase}'"

    # 1b) Layouts sem rotulo textual (ver ESTRUTURAS_VALOR).
    for nome, padrao in ESTRUTURAS_VALOR:
        m = padrao.search(plano)
        if m:
            return para_float(m.group(1), m.group(2)), "alta", f"frase-chave '{nome}'"

    # 1c) So OCR: frase-chave aproximada. Nunca 'alta' — a propria leitura
    # ja e incerta, e a aproximacao soma mais uma incerteza. Pega o PRIMEIRO
    # valor apos a frase (nao o maior): a janela de 120 caracteres do OCR
    # costuma alcancar numeros de outras linhas.
    if ocr:
        for frase, fim in _frases_aproximadas(plano):
            valor = _valor_da_janela(plano[fim: fim + JANELA], primeiro=True)
            if valor is not None:
                return valor, "baixa", f"frase-chave aproximada '{frase}'"

    # 2) Fallback: maior valor monetario do documento (ex.: energia, agua, imposto, aluguel).
    todos = achar_valores(plano)
    if todos:
        return max(todos), "baixa", "maior valor do documento (sem frase-chave confiavel)"

    return None, "nenhuma", "nenhum valor monetario encontrado"


def para_iso(dia_txt, mes_txt, ano_txt):
    """(str ISO 'aaaa-mm-dd') ou None se a data nao for valida.

    Ano de 2 digitos assume sempre seculo 20xx — nenhum documento financeiro
    do usuario e anterior a 2000. Valida dia/mes com datetime para descartar
    '32/13/2025' e afins (o regex sozinho so garante o FORMATO, nao o valor).
    """
    dia, mes = int(dia_txt), int(mes_txt)
    ano = int(ano_txt) if len(ano_txt) == 4 else 2000 + int(ano_txt)
    try:
        return datetime.date(ano, mes, dia).isoformat()
    except ValueError:
        return None


def achar_datas(trecho):
    datas = []
    for m in RE_DATA.finditer(trecho):
        iso = para_iso(m.group(1), m.group(2), m.group(3))
        if iso:
            datas.append(iso)
    return datas


# Desconto por pagamento antecipado. Baseado em boletos
# boletos de exemplo (formato de clube/seguro exemplo): a MESMA frase dupla aparece sempre, nesta forma exata:
#   "- para pagamento ate 05/08/2025 conceder desconto de r$ 12,74."
#   "- valor do boleto com desconto: r$ 242,06."
# As duas frases sao exigidas juntas no MESMO documento — uma sem a outra nao
# vira numero algum, mesma disciplina de "nunca fabricar valor financeiro" do
# resto do arquivo. Outros formatos de desconto por antecipacao (ex.: boletos
# com tabela "valor do desconto" sem frase equivalente) ainda nao tem padrao
# calibrado aqui e devolvem None, como um documento sem desconto nenhum —
# calibrar contra mais formatos e trabalho de proxima rodada, quando aparecer
# um boleto real desse tipo para auditar.
RE_DESCONTO_PRAZO = re.compile(
    r"pagamento ate (\d{2})[/-](\d{2})[/-](\d{2}|\d{4}) conceder desconto de r\$ ?"
    r"(\d{1,3}(?:\.\d{3})*),(\d{2})"
)
RE_DESCONTO_VALOR = re.compile(
    r"(?:valor do boleto|boleto) com desconto:? r\$ ?(\d{1,3}(?:\.\d{3})*),(\d{2})"
)


def avaliar_desconto(texto):
    """(valorComDesconto, dataLimiteIso) ou (None, None).

    So retorna algo quando as DUAS frases calibradas (prazo+desconto E valor
    com desconto) aparecem no mesmo texto — ver comentario acima do regex.
    """
    if not texto or len(texto.strip()) < 20:
        return None, None

    plano = re.sub(r"[ \t]+", " ", sem_acento(texto))

    m_prazo = RE_DESCONTO_PRAZO.search(plano)
    m_valor = RE_DESCONTO_VALOR.search(plano)
    if not m_prazo or not m_valor:
        return None, None

    ate = para_iso(m_prazo.group(1), m_prazo.group(2), m_prazo.group(3))
    if not ate:
        return None, None

    return para_float(m_valor.group(1), m_valor.group(2)), ate


def avaliar_vencimento(texto):
    """Aplica a heuristica de vencimento a um texto. Retorna 'aaaa-mm-dd' ou None.

    Mesmo mecanismo de janela de avaliar() (frase-chave + N caracteres
    seguintes), mas SEM lista de bloqueio: vencimento nao tem os mesmos
    falsos-positivos que valor monetario tem (percentual, multa por atraso).
    Se a primeira ocorrencia da frase-chave nao tiver data valida na janela,
    tenta a proxima ocorrencia da mesma frase antes de desistir dela.
    """
    if not texto or len(texto.strip()) < 20:
        return None

    plano = re.sub(r"[ \t]+", " ", sem_acento(texto))

    # Ver comentario de RE_VENCIMENTO_TABELA_FEBRABAN acima: precisa rodar
    # ANTES do loop de frases-chave, senao a ocorrencia de 'vencimento' no
    # proprio cabecalho da tabela (ambigua) sempre vence primeiro.
    m_tabela = RE_VENCIMENTO_TABELA_FEBRABAN.search(plano)
    if m_tabela:
        return para_iso(m_tabela.group(1), m_tabela.group(2), m_tabela.group(3))

    for frase in FRASES_VENCIMENTO:
        for m in re.finditer(re.escape(frase), plano):
            janela = plano[m.end(): m.end() + JANELA_DATA]
            datas = achar_datas(janela)
            if datas:
                return datas[0]

    # Nenhuma frase-chave encontrada: tenta o formato compacto de nota fiscal
    # de energia (ver RE_VENCIMENTO_COMPACTO) antes de desistir.
    m = RE_VENCIMENTO_COMPACTO.search(plano)
    if m:
        return para_iso(m.group(1), m.group(2), m.group(3))

    return None


# ---------------------------------------------------------------------------
# Faixas de pagamento (schema 5). Semantica: pagar ate `ate` custa `valor`.
#   desconto -> antes do vencimento (clube/seguro)
#   normal   -> valor cheio ate o vencimento (sempre que valor E vencimento
#               foram lidos; e dele que sai o `vencimento` do documento)
#   encargo  -> depois do vencimento; ate=None = sem limite impresso
# Regra de ouro: so entra faixa quando data e valor aparecem juntos e sem
# ambiguidade no documento. Encargo percentual (Claro, Oi) NAO vira numero:
# a faixa leva o valor cheio (a unica parte exata) e a `regra` com os
# percentuais; juros por dia explicito (aluguel, plano saude, dental) tambem fica
# so na regra — o valor da faixa soma apenas a multa de valor fixo impresso.
# Regex calibradas contra fixtures sinteticas.
# ---------------------------------------------------------------------------

_V = r"(\d{1,3}(?:\.\d{3})*),(\d{2})"
_D = r"(\d{2})[/-](\d{2})[/-](\d{4})"

# Clube/seguro exemplo: "este boleto podera ser pago ate 8 dias apos o vencimento" /
# "o banco esta autorizado a receber ate 8 dias apos o vencimento". O boleto
# nao imprime multa/mora (campo vazio): a faixa repete o valor do boleto.
RE_TOLERANCIA = re.compile(r"(?:podera ser pago|autorizado a receber) ate (\d{1,2}) dias apos o vencimento")

# Multa de transito com desconto ate o vencimento. A guia traz o valor com o
# desconto de 40% ("valor a pagar" + "data de vencimento") e o valor original
# do auto; apos a data so vale uma guia nova "sem desconto". Decisao: o valor
# a pagar e a faixa NORMAL (e o valor e o vencimento que o documento chama
# assim) e o valor do auto e ENCARGO sem limite — so quando a frase
# "(sem desconto)" confirma.
RE_SNE_ORIGINAL = re.compile(r"auto de infracao:\s*\S+\s+valor:\s*r\$\s?" + _V)
RE_SNE_A_PAGAR = re.compile(r"valor a pagar:\s*r\$\s?" + _V + r"\s+data de vencimento:\s*" + _D)
RE_SNE_SEM_DESCONTO = re.compile(
    r"apos esta data gerar novamente a ordem de pagamento da infracao\s*\(sem desconto\)")

# Aluguel (plataforma de exemplo): multa e juros com valor explicito e data limite.
RE_ALUGUEL_MORA = re.compile(
    r"pagamento apos vencimento, multa de ([\d,]+)%\s*\(valor unico:\s*r\$\s?" + _V + r"\),\s*"
    r"juros de ([\d,]+)% a\.m\.\s*\(valor dia:\s*r\$\s?" + _V + r"\)\.\s*pagavel ate " + _D)

# Plano de saude (exemplo): multa e juros/dia explicitos; "nao receber apos N dias".
RE_SAUDE_MORA = re.compile(
    r"apos vencimento, multa de r\$\s?" + _V + r"\s*\(([\d,]+)%\)\s*\+\s*juros de r\$\s?" + _V
    + r" ao dia\s*\(([\d,]+)% a\.m\.?\)(?:\.?\s*nao receber apos (\d+) dias de atraso)?")

# Plano dental (exemplo): so juros por dia, explicito, sem limite.
RE_DENTAL_MORA = re.compile(r"apos o vencimento cobrar juros de r\$\s?" + _V + r" ao dia")

# Claro/"Fatura Internet": juros diarios % e multa % (vao para a proxima fatura).
RE_CLARO_MORA = re.compile(r"serao cobrados juros\s+diarios de ([\d,]+)% e multa de ([\d,]+)%")

# Oi: multa % + juros % ao mes pro rata.
RE_OI_MORA = re.compile(r"multa de ([\d,]+)% \+ juros de ([\d,]+)% ao mes")

ORDEM_TIPO_FAIXA = {"desconto": 0, "normal": 1, "encargo": 2}


def _reais(m, i):
    return para_float(m.group(i), m.group(i + 1))


def _inteiro_exato(pct_txt, escala):
    """'2' / '10,00' / '0,033' vezes a escala como int, ou None se nao for exato."""
    try:
        v = decimal.Decimal(pct_txt.replace(",", ".")) * escala
    except decimal.InvalidOperation:
        return None
    return int(v) if v == v.to_integral_value() else None


def _regra(**campos):
    """Dict so com os campos lidos (None fica de fora)."""
    return {k: v for k, v in campos.items() if v is not None}


def _mais_dias(iso, dias):
    return (datetime.date.fromisoformat(iso) + datetime.timedelta(days=int(dias))).isoformat()


def _faixa(ate, valor, tipo, regra=None):
    f = {"ate": ate, "valor": round(valor, 2), "tipo": tipo}
    if regra:
        f["regra"] = regra
    return f


def _encargo(plano, valor, vencimento):
    """Faixa de encargo pos-vencimento do documento, ou None."""
    m = RE_ALUGUEL_MORA.search(plano)
    if m:
        ate = para_iso(m.group(7), m.group(8), m.group(9))
        if ate:
            regra = _regra(multaBp=_inteiro_exato(m.group(1), 100), jurosMesBp=_inteiro_exato(m.group(4), 100),
                           jurosDia=_reais(m, 5))
            return _faixa(ate, valor + _reais(m, 2), "encargo", regra)

    m = RE_SAUDE_MORA.search(plano)
    if m:
        ate = _mais_dias(vencimento, m.group(7)) if m.group(7) else None
        regra = _regra(multaBp=_inteiro_exato(m.group(3), 100), jurosMesBp=_inteiro_exato(m.group(6), 100),
                       jurosDia=_reais(m, 4))
        return _faixa(ate, valor + _reais(m, 1), "encargo", regra)

    m = RE_DENTAL_MORA.search(plano)
    if m:
        return _faixa(None, valor, "encargo", _regra(jurosDia=_reais(m, 1)))

    m = RE_CLARO_MORA.search(plano)
    if m:
        regra = _regra(multaBp=_inteiro_exato(m.group(2), 100), jurosDiaPpm=_inteiro_exato(m.group(1), 10000))
        return _faixa(None, valor, "encargo", regra)

    m = RE_OI_MORA.search(plano)
    if m:
        regra = _regra(multaBp=_inteiro_exato(m.group(1), 100), jurosMesBp=_inteiro_exato(m.group(2), 100))
        return _faixa(None, valor, "encargo", regra)

    m = RE_TOLERANCIA.search(plano)
    if m:
        return _faixa(_mais_dias(vencimento, m.group(1)), valor, "encargo")

    return None


def _faixas_sne(plano):
    m_pagar = RE_SNE_A_PAGAR.search(plano)
    if not m_pagar:
        return None
    ate = para_iso(m_pagar.group(3), m_pagar.group(4), m_pagar.group(5))
    if not ate:
        return None
    faixas = [_faixa(ate, _reais(m_pagar, 1), "normal")]
    m_original = RE_SNE_ORIGINAL.search(plano)
    if m_original and RE_SNE_SEM_DESCONTO.search(plano):
        faixas.append(_faixa(None, _reais(m_original, 1), "encargo"))
    return faixas


def avaliar_faixas(texto, valor, vencimento):
    """Lista de faixas ordenada por data (sem data por ultimo) ou None.

    Sem valor E vencimento lidos nao ha faixa normal, e sem ela nenhuma outra
    faz sentido (encargo e "depois do vencimento"). Excecao: a guia SNE, que
    imprime valor e vencimento proprios lado a lado.
    """
    if not texto or len(texto.strip()) < 20:
        return None
    plano = re.sub(r"[ \t]+", " ", sem_acento(texto))

    faixas = _faixas_sne(plano)
    if faixas is None:
        if valor is None or not vencimento:
            return None
        faixas = [_faixa(vencimento, valor, "normal")]
        desconto_valor, desconto_ate = avaliar_desconto(texto)
        if desconto_valor is not None and desconto_ate <= vencimento and desconto_valor < valor:
            faixas.append(_faixa(desconto_ate, desconto_valor, "desconto"))
        encargo = _encargo(plano, valor, vencimento)
        if encargo:
            faixas.append(encargo)

    faixas.sort(key=lambda f: (f["ate"] is None, f["ate"] or "", ORDEM_TIPO_FAIXA[f["tipo"]]))
    return faixas


# ---------------------------------------------------------------------------
# Comprovantes. Mesma heuristica do scanner (analise_arquivo.rs::eh_comprovante
# com a lista padrao de dicionario.rs::marcadores_pagamento): marcador como
# palavra inteira no nome sem extensao, sem acento. Marcador que o usuario
# acrescentar no dicionario vale so no Rust — que tambem ignora vencimento de
# comprovante na consolidacao, entao o resultado final e o mesmo.
# ---------------------------------------------------------------------------

MARCADORES_PAGAMENTO = ["pago", "paga", "pagos", "pagas", "quitado", "quitada", "recibo", "comprovante",
                        "comnprovante"]
_RE_MARCADOR_PAGAMENTO = re.compile(r"\b(?:" + "|".join(map(re.escape, MARCADORES_PAGAMENTO)) + r")\b")

MESES_EXTENSO = {m.lower(): i for i, m in enumerate(MESES, start=1)}

# PicPay: "comprovante de pix|pagamento \n 03/jan/2026 - 174824".
RE_PAGO_EM = re.compile(
    r"comprovante de (?:pix|pagamento|transferencia)\s+(\d{2})/(" + "|".join(MESES_EXTENSO) + r"|\d{2})/(\d{4})")
# Recibo de aluguel: rodape "data de recebimento: 14/10/2025" ou a tabela
# "data de vencimento data do recebimento ... \n 15/10/2025 14/10/2025".
RE_RECEBIDO_EM = re.compile(r"data de recebimento:?\s*" + _D)
RE_RECIBO_TABELA = re.compile(r"data de vencimento data do recebimento[^\n]*\n\s*\d{2}/\d{2}/\d{4}\s+" + _D)

# Comprovantes em imagem (prints de app), para
# OCR real de 2026/Contas. Ano com 2 ou 4 digitos.
_D_PAGAMENTO = r"(\d{2})/(\d{2})/(\d{4}|\d{2})(?!\d)"
_DIA_DA_SEMANA = r"(?:[a-z]+(?:-feira)?, ?)?"
# Rotulo e data na mesma linha: 99Pay "data de pagamento 17/08/26 08:25:25",
# Inter Pix "data do pagamento terca, 07/07/2026", guia de imposto "horario do
# pagamento | 26/01/26 09:40:55".
RE_DATA_DO_PAGAMENTO = re.compile(r"(?:data|horario) d[oe] pagamento:? ?\|? ?" + _DIA_DA_SEMANA + _D_PAGAMENTO)
# Banco Exemplo: "Feito em 01/01/2026 as 12:00:00" logo abaixo do titulo.
RE_FEITO_EM = re.compile(r"\bfeito em:? ?" + _D_PAGAMENTO)
# Inter boleto: rotulos em coluna ("data do pagamento" e depois "data de
# vencimento") e as datas, na mesma ordem, mais abaixo — vale a primeira.
RE_INTER_COLUNAS = re.compile(
    r"data do pagamento\s*\n\s*data de vencimento[\s\S]{0,300}?[a-z]+(?:-feira)?, ?" + _D_PAGAMENTO)
# 99Pay: "criado em 12:58:12 10/10/2026"; quando o OCR le em colunas, a hora
# e a data vem depois dos outros rotulos. "Criado em" e a criacao da
# transacao: so vale como pagamento com "concluido" no comprovante.
RE_99PAY_CRIADO_EM = re.compile(r"criado em\b[\s\S]{0,200}?\b\d{2}:\d{2}(?::\d{2})? " + _D_PAGAMENTO)
RE_CONCLUIDO = re.compile(r"\bconcluid[oa]\b")


# Caixa de entrada (pasta monitorada): todo arquivo dela e comprovante,
# mesmo chegando como IMG-.../Screenshot_... sem "pago" no nome.
PASTA_CAIXA = "caixa de entrada"
PASTA_CONTRACHEQUES = "contracheques de pagamento"
PASTA_COMPROVANTE_ANUAL = "comprovantes de rendimento anual"

# Rotulo de quem recebeu, por banco, calibrado contra o OCR real (11/10/2026:
# 99Pay "Beneficiario" e Inter "Quem recebeu"; o "Para" do PicPay ainda nao
# tem amostra real). O nome vem na mesma linha depois de "Nome" ou na linha
# de baixo. Rotulo novo de outro banco: acrescentar aqui e no gerador de
# sinteticos.
_ROTULOS_DESTINATARIO = (
    r"benefici[aá]rio",  # 99Pay
    r"quem recebeu",  # Inter
    r"para",  # PicPay
)
RE_DESTINATARIO = re.compile(
    r"^[ \t]*(?:" + "|".join(_ROTULOS_DESTINATARIO) + r")[ \t]*:?[ \t]*\n"
    r"(?:[ \t]*\n)*[ \t]*(?:nome[ \t]*:?[ \t]+)?([^\n]+)",
    re.IGNORECASE | re.MULTILINE,
)
# OCR em colunas separa rotulo e valor: a linha logo abaixo do rotulo e outro
# rotulo ("Nome" sozinho, "Beneficiario" do boleto Inter), nunca um nome.
_ROTULOS_SEM_NOME = frozenset({"nome", "cpf", "cnpj", "beneficiario", "quem recebeu", "quem pagou", "pagador", "remetente", "de"})

_ROTULOS_REMETENTE = (
    r"quem pagou",
    r"remetente",
    r"de",
)
RE_REMETENTE = re.compile(
    r"^[ \t]*(?:" + "|".join(_ROTULOS_REMETENTE) + r")[ \t]*:?[ \t]*\n"
    r"(?:[ \t]*\n)*[ \t]*(?:nome[ \t]*:?[ \t]+)?([^\n]+)",
    re.IGNORECASE | re.MULTILINE,
)


def avaliar_remetente(texto):
    """Nome de quem enviou/pagou (remetente), como impresso, ou None. Corta no primeiro '*'."""
    if not texto:
        return None
    m = RE_REMETENTE.search(texto)
    if not m:
        return None
    nome = m.group(1).split("*", 1)[0].strip()
    if sum(c.isalpha() for c in nome) < 2 or sem_acento(nome).strip(" :") in _ROTULOS_SEM_NOME:
        return None
    return nome[:60].strip()


FRASES_RECEBIMENTO = ("pix recebido", "voce recebeu", "transferencia recebida")
FRASES_ENVIO = ("pix enviado", "transferencia enviada", "pagamento realizado")


def avaliar_sentido(texto):
    """Sentido do comprovante: 'recebido' | 'enviado' | None.

    'recebido' so se houver frase de recebimento e nenhuma de envio.
    'enviado' se houver frase de envio e nenhuma de recebimento.
    Se ambas ou nenhuma estiverem presentes, devolve None.
    """
    if not texto:
        return None
    t = sem_acento(texto)
    tem_recebido = any(f in t for f in FRASES_RECEBIMENTO)
    tem_enviado = any(f in t for f in FRASES_ENVIO)
    if tem_recebido and not tem_enviado:
        return "recebido"
    if tem_enviado and not tem_recebido:
        return "enviado"
    return None


def avaliar_destinatario(texto):
    """Nome de quem recebeu, como impresso, ou None. Corta no primeiro '*'
    (o 99Pay emenda lixo depois: 'SAMPLEFOOD.COM *RESTAURANTES')."""
    if not texto:
        return None
    m = RE_DESTINATARIO.search(texto)
    if not m:
        return None
    nome = m.group(1).split("*", 1)[0].strip()
    nome = re.sub(r"^[\s|:_\-\u2013\u2014\u2022\u00b7>]+|[\s|:_\-\u2013\u2014\u2022\u00b7]+$", "", nome)
    if sum(c.isalpha() for c in nome) < 2 or sem_acento(nome).strip(" :") in _ROTULOS_SEM_NOME:
        return None
    return nome[:60].strip()


def eh_comprovante(caminho):
    pastas = re.split(r"[\\/]+", os.path.dirname(caminho))
    if any(sem_acento(p).strip() == PASTA_CAIXA for p in pastas):
        return True
    nome = sem_acento(os.path.splitext(os.path.basename(caminho))[0])
    return bool(_RE_MARCADOR_PAGAMENTO.search(nome))


_ROTULOS_LIQUIDO_COMPOSTOS = (
    r"valor\s+l[ií]quido",
    r"l[ií]quido\s+a\s+receber",
    r"total\s+l[ií]quido",
    r"sal[aá]rio\s+l[ií]quido",
    r"provento\s+l[ií]quido",
    r"l[ií]quido\s+pago",
)
RE_LIQUIDO_COMPOSTO = re.compile(
    r"\b(?:" + "|".join(_ROTULOS_LIQUIDO_COMPOSTOS) + r")\b[\s:=|\->]*(?:\(?r\$\)?\s*)?" + _VALOR_RE,
    re.IGNORECASE,
)
RE_LIQUIDO_SIMPLES = re.compile(
    r"(?<!base de c[aá]lculo )(?<!base de c[aá]lculo do )\b(?:l[ií]quido)\b[\s:=|\->]*(?:\(?r\$\)?\s*)?" + _VALOR_RE,
    re.IGNORECASE,
)

_MAPA_MESES_HOLERITE = {
    "janeiro": "01", "jan": "01",
    "fevereiro": "02", "fev": "02",
    "marco": "03", "mar": "03",
    "abril": "04", "abr": "04",
    "maio": "05", "mai": "05",
    "junho": "06", "jun": "06",
    "julho": "07", "jul": "07",
    "agosto": "08", "ago": "08",
    "setembro": "09", "set": "09",
    "outubro": "10", "out": "10",
    "novembro": "11", "nov": "11",
    "dezembro": "12", "dez": "12",
}

_ROTULOS_REF = (
    r"m[eê]s\s+de\s+refer[eê]ncia",
    r"m[eê]s\s+de\s+pagamento",
    r"referente\s+a(?:o\s+m[eê]s(?:\s+de)?)?",
    r"refer[eê]ncia",
    r"ref\.?",
    r"m[eê]s\s*/\s*ano",
    r"compet[eê]ncia",
    r"per[ií]odo",
)

RE_REF_DIGITOS = re.compile(
    r"\b(?:" + "|".join(_ROTULOS_REF) + r")\b[\s:=|\->" + "\u2013\u2014" + r"]*0?([1-9]|1[0-2])\s*[/-]\s*(\d{4})\b",
    re.IGNORECASE,
)
RE_REF_EXTENSO = re.compile(
    r"\b(?:" + "|".join(_ROTULOS_REF) + r")\b[\s:=|\->" + "\u2013\u2014" + r"]*([a-zçãéíóú]{3,9})(?:\s*/\s*|\s+de\s+|\s+)(\d{4})\b",
    re.IGNORECASE,
)
# O contracheque escreve "Março / 2026", com espaco dos dois lados da barra.
RE_REF_DIRETO = re.compile(
    r"(?:\b(\d{1,2})\s+(?:de\s+)?)?\b([a-zçãéíóú]{3,9})(?:\s*/\s*|\s+de\s+)(\d{4})\b",
    re.IGNORECASE,
)
# Reserva: o contracheque baixado do departamento pessoal se chama cc<id>-MMAAAA.pdf.
RE_REF_NOME_CONTRACHEQUE = re.compile(r"^cc\d+-(0[1-9]|1[0-2])(\d{4})\.pdf$", re.IGNORECASE)
RE_CABECALHO_EMPREGADOR = re.compile(
    r"\b(?:empresa\s+exemplo\s+ltda|departamento\s+pessoal|folha-ex)\b",
    re.IGNORECASE,
)


def eh_contracheque_empregador(caminho, texto):
    """True se o contracheque e do empregador configurado (DEPARTAMENTO PESSOAL/FOLHA-EX ou nome cc<id>-MMAAAA.pdf)."""
    if texto and RE_CABECALHO_EMPREGADOR.search(texto):
        return True
    if caminho and RE_REF_NOME_CONTRACHEQUE.match(os.path.basename(caminho)):
        return True
    return False


def avancar_um_mes(mes, ano):
    """Avanca ('MM', 'AAAA') em 1 mes (ex.: ('12', '2025') -> ('01', '2026'))."""
    m = int(mes)
    a = int(ano)
    if m == 12:
        return "01", f"{a + 1:04d}"
    return f"{m + 1:02d}", f"{a:04d}"


def eh_pasta_de_renda_por_ano(caminho):
    """True se o pai comeca por contracheque ou comprovante e o acima dele tem 4 digitos."""
    if not caminho:
        return False
    pastas = [p for p in re.split(r"[\\/]+", os.path.dirname(caminho)) if p]
    if len(pastas) < 2:
        return False
    pai = sem_acento(pastas[-1]).strip().lower()
    if not ((pai.startswith("contracheque") and "pagamento" in pai) or (pai.startswith("comprovante") and "rendimento" in pai)):
        return False
    acima = pastas[-2].strip()
    return bool(re.fullmatch(r"\d{4}", acima))


def eh_holerite(caminho):
    """True se o arquivo esta dentro da subpasta 'Contracheques de Pagamento' ou em pasta de renda por ano."""
    if not caminho:
        return False
    if eh_pasta_de_renda_por_ano(caminho):
        return True
    pastas = re.split(r"[\\/]+", os.path.dirname(caminho))
    return any(sem_acento(p).strip() == PASTA_CONTRACHEQUES for p in pastas)


RE_TOTAIS_EMPREGADOR_COLUNAS = re.compile(
    r"\btotal\s+pagamentos?\s+total\s+descontos?\s+total\s+l[ií]quido\b\s+"
    r"(?:\(?r\$\)?\s*)?" + _VALOR_RE + r"\s+"
    r"(?:\(?r\$\)?\s*)?" + _VALOR_RE + r"\s+"
    r"(?:\(?r\$\)?\s*)?" + _VALOR_RE,
    re.IGNORECASE,
)


def avaliar_liquido_holerite(texto):
    """liquidoCentavos (int > 0) ou None."""
    if not texto:
        return None
    m = RE_TOTAIS_EMPREGADOR_COLUNAS.search(texto)
    if m:
        val = int(m.group(5).replace(".", "")) * 100 + int(m.group(6))
        return val if val > 0 else None
    for regex in (RE_LIQUIDO_COMPOSTO, RE_LIQUIDO_SIMPLES):
        m = regex.search(texto)
        if m:
            txt_int = m.group(1).replace(".", "")
            txt_dec = m.group(2)
            val = int(txt_int) * 100 + int(txt_dec)
            if val > 0:
                return val
    return None


def avaliar_referencia_holerite(texto):
    """(mesReferencia, anoReferencia) ou (None, None)."""
    if not texto:
        return None, None
    m = RE_REF_DIGITOS.search(texto)
    if m:
        mes = f"{int(m.group(1)):02d}"
        ano = m.group(2)
        return mes, ano
    m = RE_REF_EXTENSO.search(texto)
    if m:
        nome_mes = sem_acento(m.group(1)).lower()
        if nome_mes in _MAPA_MESES_HOLERITE:
            mes = _MAPA_MESES_HOLERITE[nome_mes]
            ano = m.group(2)
            return mes, ano
    for m in RE_REF_DIRETO.finditer(texto):
        if m.group(1):
            continue
        nome_mes = sem_acento(m.group(2)).lower()
        if nome_mes in _MAPA_MESES_HOLERITE:
            mes = _MAPA_MESES_HOLERITE[nome_mes]
            ano = m.group(3)
            return mes, ano
    return None, None


RE_TOTAIS_DEPARTAMENTO_PESSOAL = re.compile(
    r"Totais\s+em\s+R\$\s*" + _VALOR_RE + r"\s+" + _VALOR_RE + r"\s+Total\s+l[ií]quido\s*" + _VALOR_RE,
    re.IGNORECASE,
)

_ROTULOS_BRUTO = (
    r"total\s+de\s+proventos",
    r"total\s+vencimentos",
    r"total\s+de\s+vencimentos",
    r"total\s+bruto",
    r"sal[aá]rio\s+bruto",
    r"rendimentos\s+brutos",
    r"total\s+pagamentos?",
)
RE_BRUTO_GENERICO = re.compile(
    r"\b(?:" + "|".join(_ROTULOS_BRUTO) + r")\b[\s:=|\->]*(?:\(?r\$\)?\s*)?" + _VALOR_RE,
    re.IGNORECASE,
)

_ROTULOS_DESCONTOS = (
    r"total\s+de\s+descontos",
    r"total\s+descontos?",
)
RE_DESCONTOS_GENERICO = re.compile(
    r"\b(?:" + "|".join(_ROTULOS_DESCONTOS) + r")\b[\s:=|\->]*(?:\(?r\$\)?\s*)?" + _VALOR_RE,
    re.IGNORECASE,
)


def avaliar_totais_holerite(texto):
    """(brutoCentavos, descontosCentavos) ou (None, None)."""
    if not texto:
        return None, None
    m = RE_TOTAIS_EMPREGADOR_COLUNAS.search(texto)
    if m:
        bruto = int(m.group(1).replace(".", "")) * 100 + int(m.group(2))
        desc = int(m.group(3).replace(".", "")) * 100 + int(m.group(4))
        return bruto, desc
    m = RE_TOTAIS_DEPARTAMENTO_PESSOAL.search(texto)
    if m:
        bruto = int(m.group(1).replace(".", "")) * 100 + int(m.group(2))
        desc = int(m.group(3).replace(".", "")) * 100 + int(m.group(4))
        return bruto, desc
    bruto = None
    desc = None
    mb = RE_BRUTO_GENERICO.search(texto)
    if mb:
        bruto = int(mb.group(1).replace(".", "")) * 100 + int(mb.group(2))
    md = RE_DESCONTOS_GENERICO.search(texto)
    if md:
        desc = int(md.group(1).replace(".", "")) * 100 + int(md.group(2))
    return bruto, desc


_PADROES_RUBRICA = (
    ("saude", re.compile(r"\b(?:PLANO\s+DE\s+SAUDE|COPARTICIPACAO\s+SAUDE|SAUDE|UNIMED|ODONT\w*)\b|ASSISTENCIA MEDICA")),
    ("emprestimo", re.compile(r"\b(?:EMP|EMPR|EMPREST\w*|EMPRESTIMO\s+CONSIGNADO|CONSIG\w*|POUPANCA\s+PROGRAMADA|FINANC\w*)\b")),
    ("previdencia", re.compile(r"\b(?:INSS|PREVIDENCIA|PREV\s+PRIVADA|PREV)\b")),
    ("imposto", re.compile(r"\bIMP RENDA\b|\bIMPOSTO DE RENDA\b|\bIRRF\b|\bI\.R\.R\.F\b")),
)
# Base de cálculo é informativa: o valor dela não sai do bruto
_RE_BASE_DE_CALCULO = re.compile(r"\bBASE\b")


def categorizar_rubrica(nome):
    """Categoriza a rubrica em 'saude', 'emprestimo', 'previdencia', 'imposto' ou None."""
    n = sem_acento(nome).upper()
    if _RE_BASE_DE_CALCULO.search(n):
        return None
    # Palavra inteira: "EMP" dentro de "TEMPO" ou "PREV" dentro de "PREVISTA" classificava provento como desconto.
    for categoria, padrao in _PADROES_RUBRICA:
        if padrao.search(n):
            return categoria
    return None


def avaliar_decomposicao_descontos(texto):
    """Devolve dict com saudeCentavos, emprestimoCentavos, previdenciaCentavos, impostoCentavos e rubricas."""
    resultado = {
        "saudeCentavos": 0,
        "emprestimoCentavos": 0,
        "previdenciaCentavos": 0,
        "impostoCentavos": 0,
        "rubricas": [],
    }
    if not texto:
        return resultado

    for l in texto.splitlines():
        l_strip = l.strip()
        if not l_strip:
            continue
        l_low = sem_acento(l_strip).lower()
        if (
            "totais em r$" in l_low
            or "total liquido" in l_low
            or "total pagamento" in l_low
            or "total desconto" in l_low
            or "total de descontos" in l_low
        ):
            continue
        partes = list(re.finditer(_VALOR_RE, l_strip))
        if not partes:
            continue
        texto_rubrica = l_strip[:partes[0].start()].strip()
        texto_rubrica = re.sub(r"^\d+\s+", "", texto_rubrica)
        texto_rubrica = re.sub(r"[\s:=-]*(?:\(?r\$\)?\s*)?$", "", texto_rubrica, flags=re.IGNORECASE).strip()
        cat = categorizar_rubrica(texto_rubrica)
        if not cat:
            continue
        match_val = partes[-1] if len(partes) >= 2 else partes[0]
        val = int(match_val.group(1).replace(".", "")) * 100 + int(match_val.group(2))
        resultado["rubricas"].append({
            "nome": texto_rubrica,
            "categoria": cat,
            "valorCentavos": val,
        })
        if cat == "saude":
            resultado["saudeCentavos"] += val
        elif cat == "emprestimo":
            resultado["emprestimoCentavos"] += val
        elif cat == "previdencia":
            resultado["previdenciaCentavos"] += val
        elif cat == "imposto":
            resultado["impostoCentavos"] += val

    return resultado


def avaliar_holerite(caminho, texto):
    """Extrai liquidoCentavos, mesReferencia, anoReferencia, totais e descontos detalhados.

    So avalia quando o caminho esta na subpasta 'Contracheques de Pagamento' ou pasta de ano de renda.
    Devolve dict com os campos (None no campo numerico/texto que nao for encontrado, 0/[] nos agrupados).
    Nunca inventa valores plausiveis (P6).
    """
    if not eh_holerite(caminho) or not texto:
        return {
            "liquidoCentavos": None,
            "mesReferencia": None,
            "anoReferencia": None,
            "brutoCentavos": None,
            "descontosCentavos": None,
            "saudeCentavos": 0,
            "emprestimoCentavos": 0,
            "previdenciaCentavos": 0,
            "impostoCentavos": 0,
            "rubricas": [],
        }
    liquido = avaliar_liquido_holerite(texto)
    mes, ano = avaliar_referencia_holerite(texto)
    if mes is None:
        m = RE_REF_NOME_CONTRACHEQUE.match(os.path.basename(caminho))
        if m:
            mes, ano = m.group(1), m.group(2)
    if mes is not None and ano is not None and eh_contracheque_empregador(caminho, texto):
        mes, ano = avancar_um_mes(mes, ano)
    bruto, descontos = avaliar_totais_holerite(texto)
    decomposicao = avaliar_decomposicao_descontos(texto)
    return {
        "liquidoCentavos": liquido,
        "mesReferencia": mes,
        "anoReferencia": ano,
        "brutoCentavos": bruto,
        "descontosCentavos": descontos,
        "saudeCentavos": decomposicao["saudeCentavos"],
        "emprestimoCentavos": decomposicao["emprestimoCentavos"],
        "previdenciaCentavos": decomposicao["previdenciaCentavos"],
        "impostoCentavos": decomposicao["impostoCentavos"],
        "rubricas": decomposicao["rubricas"],
    }


def eh_comprovante_anual(caminho):
    """True se o arquivo esta dentro da subpasta 'Comprovantes de Rendimento Anual'."""
    if not caminho:
        return False
    pastas = re.split(r"[\\/]+", os.path.dirname(caminho))
    return any(sem_acento(p).strip() == PASTA_COMPROVANTE_ANUAL for p in pastas)


def avaliar_ano_comprovante_anual(texto):
    """Extrai o ano de 4 digitos do cabecalho do comprovante anual, ou None."""
    if not texto:
        return None
    # 1. Ano-calendario ou ano-base (prioridade maxima para rendimento)
    m = re.search(r"\bano[- ](?:calend[aá]rio|base)\b[\s:=|\->]*(?:de\s*)?(\d{4})\b", texto, re.IGNORECASE)
    if m:
        return m.group(1)
    # 2. Comprovante / informe / demonstrativo de rendimentos
    m = re.search(
        r"\b(?:comprovante|informe|demonstrativo)\s+(?:de\s+)?rendimentos?(?:\s+anuais|\s+anual)?\b[\s:=|\->]*(?:de\s*)?(\d{4})\b",
        texto,
        re.IGNORECASE,
    )
    if m:
        return m.group(1)
    # 3. Rendimentos pagos em / ano de referencia
    m = re.search(r"\b(?:rendimentos\s+pagos\s+em|ano\s+(?:de\s+)?refer[eê]ncia)\b[\s:=|\->]*(\d{4})\b", texto, re.IGNORECASE)
    if m:
        return m.group(1)
    # 4. Exercicio
    m = re.search(r"\bexerc[ií]cio\b[\s:=|\->]*(?:de\s*)?(\d{4})\b", texto, re.IGNORECASE)
    if m:
        return m.group(1)
    # 5. Rotulo direto de ano: "Ano: 2026", "Ano - 2026"
    m = re.search(r"\bano\b[\s:=|\->]+(\d{4})\b", texto, re.IGNORECASE)
    if m:
        return m.group(1)
    return None


_MAPA_NOMES_MESES_ANUAL = [
    ("janeiro", "01"),
    ("fevereiro", "02"),
    ("marco", "03"),
    ("abril", "04"),
    ("maio", "05"),
    ("junho", "06"),
    ("julho", "07"),
    ("agosto", "08"),
    ("setembro", "09"),
    ("outubro", "10"),
    ("novembro", "11"),
    ("dezembro", "12"),
]

_MAPA_ABREV_MESES_ANUAL = [
    ("jan", "01"),
    ("fev", "02"),
    ("mar", "03"),
    ("abr", "04"),
    ("mai", "05"),
    ("jun", "06"),
    ("jul", "07"),
    ("ago", "08"),
    ("set", "09"),
    ("out", "10"),
    ("nov", "11"),
    ("dez", "12"),
]


_RE_CABECALHO_INFORME_ANUAL = re.compile(
    r"\b(?:comprovante|informe|demonstrativo|quadro)\s+(?:de\s+)?rendimentos?"
    r"|\bano[- ](?:calendario|base)\b"
    r"|\brendimentos\s+(?:tributaveis|pagos\s+e\s+de\s+retencao)\b",
    re.IGNORECASE,
)
_RE_MARCADORES_HOLERITE_TEXTO = re.compile(
    r"\b(?:contracheque\s+de\s+pagamento|demonstrativo\s+de\s+pagamento|recibo\s+de\s+pagamento"
    r"|contracheque|folha\s+de\s+pagamento|mes\s+de\s+(?:pagamento|referencia)|totais\s+em\s+r\$)\b",
    re.IGNORECASE,
)


def _parece_holerite(caminho, texto):
    """Indica se caminho/texto tem marcadores claros de holerite mensal."""
    if caminho and RE_REF_NOME_CONTRACHEQUE.match(os.path.basename(caminho)):
        return True
    if not texto:
        return False
    if _RE_MARCADORES_HOLERITE_TEXTO.search(sem_acento(texto)):
        return True
    return avaliar_liquido_holerite(texto) is not None


def extrair_mes_tabela_anual(linha, ano_esperado=None):
    """Retorna mesReferencia ('01' a '12') ou None a partir de uma linha de tabela."""
    if not linha:
        return None
    linha_norm = sem_acento(linha)
    # Ignora nome de cidade contendo nome de mes para nao falso-positivar janeiro
    linha_norm = re.sub(r"\b(?:rio\s+de\s+janeiro|cidade\s+exemplo)\b", "", linha_norm)

    # 13o salario nao entra como mes 01..12
    if re.search(r"\b(?:13[oº°]|d[eé]cimo\s+terceiro)\b", linha_norm):
        return None

    # Nomes completos de meses
    for nome, num in _MAPA_NOMES_MESES_ANUAL:
        if re.search(r"\b" + nome + r"\b", linha_norm):
            return num

    # Abreviacoes de meses
    for abrev, num in _MAPA_ABREV_MESES_ANUAL:
        if re.search(r"\b" + abrev + r"\b", linha_norm):
            return num

    # Formatos numericos de mes:
    # 1. 01/2026, 01/26, 01-2026 (sem ser parte de data dd/mm/aaaa).
    # Ignora se vier apos valor monetario (ex.: prazo de rubrica em holerite) ou
    # se o ano nao coincidir com o ano esperado do informe.
    m = re.search(r"(?<![\d/-])\b0?([1-9]|1[0-2])[/-](\d{4}|\d{2})(?![\d/-])\b", linha_norm)
    if m:
        antes = linha_norm[:m.start()]
        ano_item = m.group(2) if len(m.group(2)) == 4 else f"20{m.group(2)}"
        ano_compativel = not ano_esperado or ano_item == ano_esperado
        if ano_compativel and not re.search(_VALOR_RE, antes):
            return f"{int(m.group(1)):02d}"

    # 2. Rotulo 'mes 01', 'mes: 1'
    m = re.search(r"\bm[eê]s\b[\s:=|\->]*0?([1-9]|1[0-2])\b", linha_norm)
    if m:
        return f"{int(m.group(1)):02d}"

    # 3. Linha de tabela iniciando com numero do mes: '01   5.000,00', '| 01 | 5.000,00'
    m = re.search(r"^\s*\|?\s*0?([1-9]|1[0-2])\s*(?:[-–—|.:)]|\s{2,}|\t|\s+(?=[rR]\$|\d))", linha_norm)
    if m:
        return f"{int(m.group(1)):02d}"

    return None


def extrair_liquido_linha_tabela_anual(linha):
    """Retorna liquidoCentavos (int > 0) ou None a partir de uma linha de tabela."""
    if not linha:
        return None

    # Se a linha contiver expressamente rotulo de liquido, prioriza o valor dele
    m = RE_LIQUIDO_COMPOSTO.search(linha) or RE_LIQUIDO_SIMPLES.search(linha)
    if m:
        txt_int = m.group(1).replace(".", "")
        txt_dec = m.group(2)
        centavos = int(txt_int) * 100 + int(txt_dec)
        if centavos > 0:
            return centavos

    # Senao, busca todos os valores em reais da linha; na tabela de renda, o liquido
    # e a ultima coluna (ou o unico valor)
    valores = []
    for m in re.finditer(r"(?<![\d,.])(\d{1,3}(?:\.\d{3})*|\d+),(\d{2})(?!\d)(?!\s*%)", linha):
        txt_int = m.group(1).replace(".", "")
        txt_dec = m.group(2)
        val = int(txt_int) * 100 + int(txt_dec)
        if val > 0:
            valores.append(val)

    if valores:
        return valores[-1]
    return None


def avaliar_comprovante_anual(caminho, texto):
    """Extrai lista de dicts com mesReferencia, anoReferencia e liquidoCentavos.

    So avalia quando o caminho esta na subpasta 'Comprovantes de Rendimento Anual'
    ou em pasta de renda por ano.
    Se nao achar ano no cabecalho, devolve lista vazia.
    So entra na lista o mes que tiver os tres campos completos (mes, ano e valor > 0).
    Mes sem valor legivel nao aparece na lista (nunca inventa valor, P6).
    Devolve lista de ate 12 dicts ordenados por mesReferencia ('01' a '12').
    """
    if not (eh_comprovante_anual(caminho) or eh_pasta_de_renda_por_ano(caminho)) or not texto:
        return []

    ano = avaliar_ano_comprovante_anual(texto)
    if not ano:
        return []

    meses_encontrados = {}

    for linha in texto.splitlines():
        linha_limpa = linha.strip()
        if not linha_limpa:
            continue

        mes = extrair_mes_tabela_anual(linha_limpa, ano_esperado=ano)
        if not mes:
            continue

        centavos = extrair_liquido_linha_tabela_anual(linha_limpa)
        if centavos is not None and centavos > 0:
            if mes not in meses_encontrados:
                meses_encontrados[mes] = centavos

    if not eh_comprovante_anual(caminho):
        if caminho and RE_REF_NOME_CONTRACHEQUE.match(os.path.basename(caminho)):
            return []
        tem_cabecalho_informe = bool(_RE_CABECALHO_INFORME_ANUAL.search(sem_acento(texto)))
        if not tem_cabecalho_informe and (_parece_holerite(caminho, texto) or len(meses_encontrados) < 2):
            return []

    resultado = []
    for mes in sorted(meses_encontrados.keys()):
        resultado.append({
            "mesReferencia": mes,
            "anoReferencia": ano,
            "liquidoCentavos": meses_encontrados[mes],
        })
    return resultado


def avaliar_data_pagamento(texto):
    """'aaaa-mm-dd' da data de pagamento de um comprovante, ou None."""
    if not texto or len(texto.strip()) < 20:
        return None
    plano = re.sub(r"[ \t]+", " ", sem_acento(texto))

    m = RE_PAGO_EM.search(plano)
    if m:
        mes = MESES_EXTENSO.get(m.group(2)) or m.group(2)
        return para_iso(m.group(1), str(mes), m.group(3))
    for regex in (RE_RECEBIDO_EM, RE_RECIBO_TABELA, RE_DATA_DO_PAGAMENTO, RE_FEITO_EM, RE_INTER_COLUNAS):
        m = regex.search(plano)
        if m:
            return para_iso(m.group(1), m.group(2), m.group(3))
    m = RE_99PAY_CRIADO_EM.search(plano)
    if m and RE_CONCLUIDO.search(plano):
        return para_iso(m.group(1), m.group(2), m.group(3))
    return None


def campos_de_prazo(caminho, textos, valor, vencimento):
    """vencimento/desconto/faixas/dataPagamento a partir dos textos ja lidos
    (na ordem de preferencia dos motores). Comprovante nunca tem vencimento
    nem faixa: a data dele e a do pagamento. As colunas antigas
    (vencimento/descontoValor/descontoAte) saem derivadas das faixas.
    Informe anual de rendimentos so traz mesesDoInforme (lista, vazia se nada
    foi lido); os demais arquivos devolvem None nesse campo."""
    if eh_comprovante_anual(caminho) or eh_pasta_de_renda_por_ano(caminho):
        meses = next((m for m in (avaliar_comprovante_anual(caminho, t) for t in textos) if m), [])
        if eh_comprovante_anual(caminho) or meses:
            return {"vencimento": None, "descontoValor": None, "descontoAte": None, "faixas": None,
                    "dataPagamento": None, "destinatario": None,
                    "liquidoCentavos": None, "mesReferencia": None, "anoReferencia": None,
                    "brutoCentavos": None, "descontosCentavos": None,
                    "saudeCentavos": 0, "emprestimoCentavos": 0, "previdenciaCentavos": 0, "impostoCentavos": 0,
                    "rubricas": [],
                    "mesesDoInforme": meses, "sentido": None}

    if eh_holerite(caminho):
        h = next((h for h in (avaliar_holerite(caminho, t) for t in textos) if h and h.get("liquidoCentavos") is not None), None)
        if not h:
            h = next((h for h in (avaliar_holerite(caminho, t) for t in textos) if h), None)
        liquido = h.get("liquidoCentavos") if h else None
        mes_ref = h.get("mesReferencia") if h else None
        ano_ref = h.get("anoReferencia") if h else None
        bruto = h.get("brutoCentavos") if h else None
        descontos = h.get("descontosCentavos") if h else None
        saude = h.get("saudeCentavos", 0) if h else 0
        emprestimo = h.get("emprestimoCentavos", 0) if h else 0
        previdencia = h.get("previdenciaCentavos", 0) if h else 0
        imposto = h.get("impostoCentavos", 0) if h else 0
        rubricas = h.get("rubricas", []) if h else []
        return {"vencimento": None, "descontoValor": None, "descontoAte": None, "faixas": None,
                "dataPagamento": None, "destinatario": None,
                "liquidoCentavos": liquido, "mesReferencia": mes_ref, "anoReferencia": ano_ref,
                "brutoCentavos": bruto, "descontosCentavos": descontos,
                "saudeCentavos": saude, "emprestimoCentavos": emprestimo,
                "previdenciaCentavos": previdencia, "impostoCentavos": imposto,
                "rubricas": rubricas,
                "sentido": None,
                "mesesDoInforme": None}

    if eh_comprovante(caminho):
        data = next((d for d in map(avaliar_data_pagamento, textos) if d), None)
        sentido = next((s for s in map(avaliar_sentido, textos) if s), None)
        if sentido == "recebido":
            destinatario = next((d for d in map(avaliar_remetente, textos) if d), None)
        else:
            destinatario = next((d for d in map(avaliar_destinatario, textos) if d), None)
        return {"vencimento": None, "descontoValor": None, "descontoAte": None, "faixas": None,
                "dataPagamento": data, "destinatario": destinatario, "sentido": sentido,
                "liquidoCentavos": None, "mesReferencia": None, "anoReferencia": None,
                "brutoCentavos": None, "descontosCentavos": None,
                "saudeCentavos": 0, "emprestimoCentavos": 0, "previdenciaCentavos": 0, "impostoCentavos": 0,
                "rubricas": [],
                "mesesDoInforme": None}

    faixas = next((f for f in (avaliar_faixas(t, valor, vencimento) for t in textos) if f), None)
    normal = next((f for f in faixas or () if f["tipo"] == "normal"), None)
    desconto = next((f for f in faixas or () if f["tipo"] == "desconto"), None)
    return {
        "vencimento": normal["ate"] if normal else vencimento,
        "descontoValor": desconto["valor"] if desconto else None,
        "descontoAte": desconto["ate"] if desconto else None,
        "faixas": faixas,
        "dataPagamento": None,
        "destinatario": None,
        "liquidoCentavos": None,
        "mesReferencia": None,
        "anoReferencia": None,
        "brutoCentavos": None,
        "descontosCentavos": None,
        "saudeCentavos": 0,
        "emprestimoCentavos": 0,
        "previdenciaCentavos": 0,
        "impostoCentavos": 0,
        "rubricas": [],
        "mesesDoInforme": None,
        "sentido": None,
    }


def sem_leitura(motivo):
    """Resultado de arquivo que nao foi lido: tudo None, nunca 0."""
    return {"valor": None, "confianca": "nenhuma", "vencimento": None, "descontoValor": None,
            "descontoAte": None, "faixas": None, "dataPagamento": None, "destinatario": None,
            "liquidoCentavos": None, "mesReferencia": None, "anoReferencia": None,
            "brutoCentavos": None, "descontosCentavos": None,
            "saudeCentavos": 0, "emprestimoCentavos": 0, "previdenciaCentavos": 0, "impostoCentavos": 0,
            "rubricas": [],
            "mesesDoInforme": None, "sentido": None, "motivo": motivo}


_tesseract_resolvido = None  # cache do primeiro candidato que funcionar
_tessdata_resolvido = None  # cache da pasta tessdata encontrada
_idioma_ocr_resolvido = None  # cache do idioma disponivel ("por" ou fallback "eng")


def _pasta_tem_idioma(pasta, idioma):
    return bool(pasta) and os.path.isfile(os.path.join(pasta, f"{idioma}.traineddata"))


def _candidatas_tessdata(binario):
    candidatas = []
    env_prefix = os.environ.get("TESSDATA_PREFIX")
    if env_prefix:
        candidatas.append(env_prefix)
    if getattr(sys, "frozen", False):
        pasta_exe = os.path.dirname(sys.executable)
        candidatas.append(os.path.join(pasta_exe, "tessdata"))
        candidatas.append(os.path.normpath(os.path.join(pasta_exe, "..", "resources", "tessdata")))
    candidatas.append(os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "tessdata")))
    if binario:
        candidatas.append(os.path.join(os.path.dirname(binario), "tessdata"))
    candidatas.append(r"C:\Program Files\Tesseract-OCR\tessdata")

    unicas = []
    vistas = set()
    for p in candidatas:
        if not p:
            continue
        chave = os.path.normcase(os.path.normpath(p))
        if chave not in vistas:
            vistas.add(chave)
            unicas.append(p)
    return unicas


def resolver_tessdata(binario):
    """Acha a pasta tessdata com por.traineddata (ou eng) e garante TESSDATA_PREFIX no ambiente."""
    global _tessdata_resolvido, _idioma_ocr_resolvido
    if _tessdata_resolvido is not None:
        return _tessdata_resolvido or None

    candidatas = _candidatas_tessdata(binario)
    for idioma in ("por", "eng"):
        for pasta in candidatas:
            if _pasta_tem_idioma(pasta, idioma):
                _tessdata_resolvido = pasta
                _idioma_ocr_resolvido = idioma
                os.environ["TESSDATA_PREFIX"] = pasta
                return pasta

    for pasta in candidatas:
        if os.path.isdir(pasta):
            _tessdata_resolvido = pasta
            _idioma_ocr_resolvido = "por"
            os.environ["TESSDATA_PREFIX"] = pasta
            return pasta

    _tessdata_resolvido = ""
    _idioma_ocr_resolvido = "por"
    return None


def resolver_idioma_ocr(binario):
    """Retorna o idioma disponivel para o Tesseract ('por', ou 'eng' em fallback)."""
    resolver_tessdata(binario)
    return _idioma_ocr_resolvido or "por"


def resolver_tesseract():
    """Acha o binario do Tesseract entre os candidatos. None se nenhum funcionar.

    Nunca lanca. Roda o teste uma vez so por processo (o extrator processa
    varios arquivos na mesma chamada) e reaproveita o resultado.
    """
    global _tesseract_resolvido
    if _tesseract_resolvido is not None:
        return _tesseract_resolvido or None

    import shutil
    import subprocess

    flags = getattr(subprocess, "CREATE_NO_WINDOW", None)
    run_kwargs = {"creationflags": flags} if flags is not None else {}

    for candidato in CANDIDATOS_TESSERACT:
        alvo = candidato if os.path.isabs(candidato) else shutil.which(candidato)
        if not alvo or (os.path.isabs(candidato) and not os.path.isfile(alvo)):
            continue
        try:
            subprocess.run([alvo, "--version"], stdout=subprocess.DEVNULL,
                            stderr=subprocess.DEVNULL, timeout=5, check=True, **run_kwargs)
        except Exception:
            continue
        _tesseract_resolvido = alvo
        resolver_tessdata(alvo)
        return alvo

    _tesseract_resolvido = ""
    return None


def extrair_texto_word(caminho):
    """Extrai texto de documento Word (.docx ou .doc).

    Para .docx, descompacta word/document.xml via zipfile (modulo padrao da
    linguagem, zero dependencias adicionais).
    Para .doc, extrai sequencias de texto legiveis do arquivo binario.
    """
    ext = os.path.splitext(caminho)[1].lower()
    if ext == EXT_DOCX:
        import xml.etree.ElementTree as ET
        import zipfile
        try:
            with zipfile.ZipFile(caminho) as z:
                xml_content = z.read("word/document.xml")
            tree = ET.fromstring(xml_content)
            paragrafos = []
            for p in tree.iter():
                if p.tag.endswith("}p"):
                    textos = [node.text for node in p.iter() if node.tag.endswith("}t") and node.text]
                    if textos:
                        paragrafos.append("".join(textos))
            return "\n".join(paragrafos), None
        except Exception as e:
            return "", f"falha ao ler docx: {e.__class__.__name__}: {str(e)[:60]}"
    elif ext == EXT_DOC:
        try:
            with open(caminho, "rb") as f:
                conteudo = f.read()
            padrao = re.compile(b"[\x20-\x7E\r\n]{4,}")
            trechos = [m.group().decode("latin1", errors="ignore") for m in padrao.finditer(conteudo)]
            return "\n".join(trechos), None
        except Exception as e:
            return "", f"falha ao ler doc: {e.__class__.__name__}: {str(e)[:60]}"
    return "", f"extensao nao suportada: {ext}"


def ampliar_para_ocr(img, fator=3):
    """(Image) Imagem em fundo branco, tons de cinza e `fator` vezes maior."""
    if img.mode in ("RGBA", "LA", "P"):
        img = img.convert("RGBA")
        fundo = Image.new("RGBA", img.size, (255, 255, 255, 255))
        fundo.alpha_composite(img)
        img = fundo
    img = img.convert("L")
    return img.resize((img.width * fator, img.height * fator), Image.LANCZOS)


def _aplicar_ajuste_holerite(caminho, valor, conf, motivo, prazo, ocr=False):
    """Aplica o liquido do holerite como valor/conf/motivo quando cabivel."""
    if eh_holerite(caminho) and prazo.get("mesesDoInforme") is None:
        if prazo.get("liquidoCentavos") is not None:
            valor = prazo["liquidoCentavos"] / 100.0
            conf = "baixa" if ocr else "alta"
            motivo = "holerite mensal [liquido] [ocr]" if ocr else "holerite mensal [liquido]"
        else:
            valor = None
            conf = "nenhuma"
            motivo = "nenhum valor liquido encontrado [ocr]" if ocr else "nenhum valor liquido encontrado"
    return {"valor": valor, "confianca": conf, **prazo, "motivo": motivo}


def extrair_valor_imagem(caminho):
    """(dict) Le o valor de uma imagem via OCR local. Nunca lanca.

    Confianca NUNCA sai 'alta' automaticamente, mesmo quando avaliar() acharia
    frase-chave limpa — texto de OCR tem risco de erro de caractere que
    avaliar() nao consegue detectar sozinha (ex.: '0' lido como 'O'), e a
    regra do projeto e nunca fabricar/confirmar dado financeiro sem
    sinalizar incerteza.
    """
    if not TEM_PYTESSERACT:
        return sem_leitura("pytesseract/Pillow nao instalados. Rode: pip install pytesseract pillow")

    binario = resolver_tesseract()
    if not binario:
        return sem_leitura("Tesseract OCR nao encontrado — instale o Tesseract-OCR "
                           "(UB-Mannheim) e marque \"Add to PATH\"")

    # So garante TESSDATA_PREFIX. Nao passar --tessdata-dir: no Windows o
    # pytesseract divide o config sem remover aspas e o caminho quebra.
    idioma = resolver_idioma_ocr(binario)
    pytesseract.pytesseract.tesseract_cmd = binario
    try:
        with Image.open(caminho) as img:
            if img.mode in ("RGBA", "P"):
                img = img.convert("RGB")
            texto = pytesseract.image_to_string(img, lang=idioma)
            valor, conf, motivo = avaliar(texto, ocr=True)
            if valor is None:
                # Print pequeno com fundo transparente: o Tesseract le lixo
                # ("R$40479"). Segunda tentativa em fundo branco, cinza e 3x
                # maior; so quando a primeira falha, para nao mudar o que ja le.
                texto = pytesseract.image_to_string(ampliar_para_ocr(img), lang=idioma)
                valor, conf, motivo = avaliar(texto, ocr=True)
    except Exception as e:
        return sem_leitura(f"falha no OCR: {e.__class__.__name__}: {str(e)[:60]}")

    if conf == "alta":
        conf = "baixa"
        motivo += " [ocr — nunca confianca alta automaticamente]"
    else:
        motivo = (motivo or "") + " [ocr]"
    prazo = campos_de_prazo(caminho, [texto], valor, avaliar_vencimento(texto))
    return _aplicar_ajuste_holerite(caminho, valor, conf, motivo, prazo, ocr=True)


def eh_candidato_ocr_pdf(tl, tp):
    """Verifica se o PDF nao tem texto extraivel ou e print/salvo pelo navegador sem texto util."""
    textos = [t.strip() for t in (tl, tp) if t and t.strip()]
    if not textos:
        return True

    for t in textos:
        t_lower = t.lower()
        if "about:blank" in t_lower or "about:srcdoc" in t_lower:
            return True

    tam_max = max(len(re.sub(r"\s+", "", t)) for t in textos)
    return tam_max < 80


def extrair_texto_ocr_pdf(caminho, senha=None):
    """Renderiza paginas do PDF com pypdfium2 a 300 dpi e extrai texto via Tesseract (por)."""
    if not TEM_PYTESSERACT:
        return "", "pytesseract/Pillow nao instalados"
    binario = resolver_tesseract()
    if not binario:
        return "", "Tesseract OCR nao encontrado"

    # So garante TESSDATA_PREFIX. Nao passar --tessdata-dir: no Windows o
    # pytesseract divide o config sem remover aspas e o caminho quebra.
    idioma = resolver_idioma_ocr(binario)
    pytesseract.pytesseract.tesseract_cmd = binario

    try:
        import pypdfium2 as pdfium
    except ImportError:
        return "", "pypdfium2 nao instalado"

    textos_paginas = []
    try:
        doc = pdfium.PdfDocument(caminho, password=senha)
        try:
            limite = min(len(doc), 4)
            for i in range(limite):
                pagina = doc[i]
                img = pagina.render(scale=300 / 72).to_pil()
                txt = pytesseract.image_to_string(img, lang=idioma)
                if txt and txt.strip():
                    textos_paginas.append(txt)
        finally:
            doc.close()
    except Exception as e:
        return "", f"falha no OCR do PDF: {e.__class__.__name__}: {str(e)[:60]}"

    return "\n\n".join(textos_paginas), None


def extrair_valor(caminho, senha=None):
    """Dois motores. Nenhum e universalmente melhor:

      - pypdf pode errar faturas de gas (agarra 'total de abatimentos') e
        mutilar digitos em layouts com fontes compactadas.
      - pdfplumber oferece maior fidelidade na leitura de tabelas e colunas.
        (A PdfminerException vazia indica PDF protegido por senha: nenhum
        motor le sem ela — ver verificar_protecao.)

    Por isso o extrator tenta pdfplumber primeiro e usa pypdf como fallback.
    """
    try:
        if os.path.getsize(caminho) == 0:
            return sem_leitura("arquivo de 0 bytes")
    except OSError as e:
        return sem_leitura(f"nao foi possivel ler: {e.__class__.__name__}")

    ext = os.path.splitext(caminho)[1].lower()
    if ext in EXTENSOES_IMAGEM:
        return extrair_valor_imagem(caminho)

    if ext in EXTENSOES_WORD:
        texto, erro = extrair_texto_word(caminho)
        if erro or not texto:
            return sem_leitura(erro or "documento Word sem texto util")
        valor, conf, motivo = avaliar(texto)
        vencimento = avaliar_vencimento(texto)
        prazo = campos_de_prazo(caminho, [texto], valor, vencimento)
        return _aplicar_ajuste_holerite(caminho, valor, conf, motivo, prazo)

    # Senha de abertura primeiro: sem ela os dois motores falham e o motivo
    # virava 'PdfminerException:  [plumber]' (mensagem vazia do pdfminer).
    protecao = verificar_protecao(caminho, senha)
    if protecao:
        return sem_leitura(protecao)

    tl, el = texto_plumber(caminho, senha)
    tp, ep = texto_pypdf(caminho, senha)

    vl, cl, ml = avaliar(tl) if not el else (None, "nenhuma", el)
    vp, cp, mp = avaliar(tp) if not ep else (None, "nenhuma", ep)

    ordem = ["alta", "baixa", "nenhuma"]

    def melhor(a, b):
        """a vence empate: e o pdfplumber, comprovadamente mais confiavel."""
        return a if ordem.index(a[1]) <= ordem.index(b[1]) else b

    valor, conf, motivo = melhor((vl, cl, ml + " [plumber]"), (vp, cp, mp + " [pypdf]"))

    # Fallback para OCR caso os motores textuais nao encontrem valor monetario
    # e o PDF seja digitalizado ou print do navegador sem texto util.
    if valor is None and eh_candidato_ocr_pdf(tl, tp):
        t_ocr, e_ocr = extrair_texto_ocr_pdf(caminho, senha)
        if t_ocr:
            v_ocr, c_ocr, m_ocr = avaliar(t_ocr, ocr=True)
            if v_ocr is not None:
                valor = v_ocr
                conf = "baixa"
                motivo = f"{m_ocr} [ocr]"
                venc_ocr = avaliar_vencimento(t_ocr)
                prazo = campos_de_prazo(caminho, [t_ocr], valor, venc_ocr)
                return _aplicar_ajuste_holerite(caminho, valor, conf, motivo, prazo, ocr=True)
            elif not e_ocr:
                motivo = "nenhum valor monetario encontrado [ocr]"
        elif e_ocr:
            # Se o PDF nao abriu no OCR (ex.: imagem PNG/JPEG renomeada para .pdf),
            # tenta ler diretamente como imagem com Pillow + Tesseract.
            if TEM_PILLOW:
                try:
                    with Image.open(caminho) as img:
                        img.verify()
                    return extrair_valor_imagem(caminho)
                except Exception:
                    pass
            motivo = f"{motivo}; {e_ocr}"

    # Sinaliza quando os motores discordam: util para revisao manual futura.
    if vl is not None and vp is not None and abs(vl - vp) >= 0.01:
        motivo += f" (motores divergem: plumber={vl:.2f} pypdf={vp:.2f})"

    # Vencimento reaproveita os MESMOS textos ja extraidos acima — sem rodar
    # extracao de texto de novo. Tenta plumber primeiro (motor mais confiavel
    # aqui tambem), cai para pypdf se o plumber nao achou nada.
    vencimento = avaliar_vencimento(tl) or avaliar_vencimento(tp)

    # Mesmo espirito: faixas (desconto/encargos) e data de pagamento de
    # comprovante reaproveitam os textos ja lidos, na mesma ordem.
    prazo = campos_de_prazo(caminho, [tl, tp], valor, vencimento)
    return _aplicar_ajuste_holerite(caminho, valor, conf, motivo, prazo)


def processar_arquivo(raiz, arquivo, senhas=None):
    """{chave: entrada} de um unico arquivo — mesmo dict do modo --arquivo."""
    chave = chave_relativa(raiz, arquivo)
    try:
        tam = os.path.getsize(arquivo)
    except OSError:
        tam = -1
    r = extrair_valor(arquivo, senha_para(arquivo, senhas))
    r["tamanho"] = tam
    r["arquivo"] = os.path.basename(arquivo)
    r["schemaExtrator"] = SCHEMA_EXTRATOR
    return {chave: r}


def varrer(raiz, ano=None, mes=None, tudo=False, cache=None, senhas=None, somente_novos=False):
    """{chave: entrada} da arvore (ou de um ano/mes), herdando o cache.

    Quando somente_novos=True (modo daemon), devolve apenas entradas novas ou
    reextraidas, sem reenviar o cache inalterado nem podar fantasmas em memoria.
    Poda fantasmas no modo completo so quando tudo=True e sem ano/mes.
    """
    anterior = {}
    if cache and os.path.exists(cache):
        try:
            with open(cache, encoding="utf-8") as f:
                anterior = json.load(f)
        except Exception:
            anterior = {}

    # Comeca do cache, NAO de {} (exceto com somente_novos=True no daemon).
    #
    # Bug real corrigido aqui: rodando com --ano/--mes, so os PDFs daquele mes
    # entram em `saida`. Quem chama grava o resultado por cima do arquivo, e o
    # cache de 259 arquivos virava 7 — os outros 39 meses eram apagados.
    # Herdar o cache preserva o que esta fora do escopo pedido; as chaves do
    # escopo sao sobrescritas no laco abaixo.
    saida = {} if somente_novos else dict(anterior)

    for caminho in coletar_pdfs(raiz, ano, mes):
        chave = chave_relativa(raiz, caminho)
        try:
            tam = os.path.getsize(caminho)
        except OSError:
            tam = -1

        # Reaproveita se o arquivo nao mudou de tamanho E o cache ja tem os
        # campos da versao atual do extrator (ver SCHEMA_EXTRATOR acima).
        # Excecao: PDF que ficou em cache "com senha" e agora tem senha
        # configurada precisa ser lido de novo (tamanho nao mudou).
        velho = anterior.get(chave)
        senha = senha_para(caminho, senhas)
        falha_ocr_cache = (
            velho
            and velho.get("confianca") == "nenhuma"
            and str(velho.get("motivo") or "").startswith("falha no OCR:")
        )
        if (velho and velho.get("tamanho") == tam and velho.get("schemaExtrator") == SCHEMA_EXTRATOR
                and not falha_ocr_cache
                and not (senha is not None and velho.get("motivo") in MOTIVOS_SENHA)):
            if not somente_novos:
                saida[chave] = velho
            continue

        r = extrair_valor(caminho, senha)
        r["tamanho"] = tam
        r["arquivo"] = os.path.basename(caminho)
        r["schemaExtrator"] = SCHEMA_EXTRATOR
        saida[chave] = r

    # Poda fantasmas: entradas de arquivos que nao existem mais.
    #
    # Como `saida` HERDA o cache (para extracao parcial nao apagar os outros
    # meses), arquivo apagado ou renomeado ficaria la para sempre, inflando o
    # cache e podendo aparecer em contagens. So poda em varredura COMPLETA:
    # numa extracao de um mes so, os arquivos dos outros meses nao foram
    # visitados e sumir com eles seria justamente o bug que herdar o cache
    # veio resolver.
    if tudo and not ano and not mes and not somente_novos:
        vivos = {chave_relativa(raiz, c) for c in coletar_pdfs(raiz)}
        for morta in [k for k in saida if k not in vivos]:
            del saida[morta]

    return saida


def coletar_pdfs(raiz, ano=None, mes=None):
    """Lista PDFs E imagens de comprovante das pastas de mes (e de um nivel de
    subpasta delas, a categoria), deduplicando por
    caminho minusculo (nome mantido por compatibilidade — ja coleta imagem
    tambem, ver EXTENSOES_SUPORTADAS).

    O Windows e case-insensitive: sem a deduplicacao, 'Fatura Claro NOV25.PDF'
    apareceria duas vezes se a busca cobrisse '.pdf' e '.PDF' separadamente.
    """
    vistos = {}
    anos = [ano] if ano else sorted(
        d for d in os.listdir(raiz)
        if re.fullmatch(r"\d{4}", d) and os.path.isdir(os.path.join(raiz, d, "Contas"))
    )
    for a in anos:
        base = os.path.join(raiz, a, "Contas")
        if not os.path.isdir(base):
            continue
        meses = [mes.upper()] if mes else MESES
        for m in meses:
            pasta = os.path.join(base, m)
            if not os.path.isdir(pasta):
                continue
            try:
                nomes = os.listdir(pasta)
            except OSError:
                continue
            # Um nivel de subpasta: a subpasta do mes e a categoria (caixa de entrada).
            candidatos = []
            for nome in nomes:
                completo = os.path.join(pasta, nome)
                if os.path.isdir(completo):
                    try:
                        candidatos += [os.path.join(completo, n) for n in os.listdir(completo)]
                    except OSError:
                        continue
                else:
                    candidatos.append(completo)
            for completo in candidatos:
                if os.path.splitext(completo)[1].lower() not in EXTENSOES_SUPORTADAS:
                    continue
                if os.path.isfile(completo):
                    vistos.setdefault(completo.lower(), completo)
    return list(vistos.values())


TAMANHO_MINIATURA = 480  # largura alvo em pixels; altura mantem a proporcao


def miniatura(caminho, saida):
    """{"ok": bool, "erro"?} — gera .webp da 1a pagina (PDF) ou da propria
    imagem em `saida`. Nunca lanca: toda falha vira {"ok": False, "erro"}, e o
    lado Rust trata como "sem miniatura" (nao pode quebrar o hover).
    """
    if not saida:
        return {"ok": False, "erro": "--miniatura-saida e obrigatorio com --miniatura"}
    try:
        ext = os.path.splitext(caminho)[1].lower()
        if ext == EXT_PDF:
            import pypdfium2 as pdfium
            doc = pdfium.PdfDocument(caminho)
            try:
                pagina = doc[0]
                escala = TAMANHO_MINIATURA / pagina.get_size()[0]
                imagem = pagina.render(scale=escala).to_pil()
            finally:
                doc.close()
        elif ext in EXTENSOES_IMAGEM:
            if not TEM_PILLOW:
                return {"ok": False, "erro": "Pillow nao instalado"}
            imagem = Image.open(caminho)
            imagem.thumbnail((TAMANHO_MINIATURA, TAMANHO_MINIATURA * 4))
        else:
            return {"ok": False, "erro": f"tipo de arquivo nao suportado para miniatura: {ext}"}

        imagem.convert("RGB").save(saida, "WEBP", quality=80)
        return {"ok": True}
    except Exception as e:
        return {"ok": False, "erro": f"{e.__class__.__name__}: {str(e)[:120]}"}


def gerar_miniatura(caminho, saida):
    """Modo --miniatura da linha de comando: imprime o resultado de miniatura()."""
    print(json.dumps(miniatura(caminho, saida)))


def _linha(obj):
    """Uma mensagem NDJSON: JSON compacto numa linha so. Nunca use indent aqui."""
    return json.dumps(obj, ensure_ascii=False, separators=(",", ":")) + "\n"


def _executar(pedido):
    """Despacha um pedido ja decodificado. Excecao sobe para laco_daemon."""
    op = pedido.get("op")
    if op == "extrair":
        return processar_arquivo(pedido["raiz"], pedido["arquivo"], pedido.get("senhas"))
    if op == "varrer":
        ano, mes = pedido.get("ano"), pedido.get("mes")
        # Mesma regra do modo linha de comando: poda so em varredura completa.
        return varrer(pedido["raiz"], ano, mes, tudo=not ano and not mes, cache=pedido.get("cache"),
                      senhas=pedido.get("senhas"), somente_novos=True)
    if op == "miniatura":
        return miniatura(pedido["arquivo"], pedido.get("saida"))
    if op == "versao":
        return VERSAO
    raise ValueError(f"op desconhecida: {op!r}")


def laco_daemon(entrada, saida, log):
    """Um pedido JSON por linha de `entrada`, uma resposta JSON por linha em `saida`.

    Termina em EOF — inclusive quando o app morre sem avisar: o Windows fecha
    o pipe e readline() devolve '' — ou no pedido 'sair'. Nenhuma excecao de
    um pedido derruba o laco: vira {"ok": false, "erro"} e o worker segue.
    print() de qualquer biblioteca durante um pedido vai para `log`, nunca
    para `saida` (sujaria o protocolo).
    """
    saida.write(_linha({"evento": "pronto", "protocolo": PROTOCOLO_DAEMON, "versao": VERSAO}))
    saida.flush()
    while True:
        linha = entrada.readline()
        if not linha:
            return
        if not linha.strip():
            continue
        id_pedido = None
        try:
            pedido = json.loads(linha)
            if not isinstance(pedido, dict):
                raise ValueError("pedido precisa ser um objeto JSON")
            id_pedido = pedido.get("id")
            if pedido.get("op") == "sair":
                saida.write(_linha({"id": id_pedido, "ok": True, "resultado": None}))
                saida.flush()
                return
            with contextlib.redirect_stdout(log):
                resposta = {"id": id_pedido, "ok": True, "resultado": _executar(pedido)}
        except Exception as e:
            resposta = {"id": id_pedido, "ok": False, "erro": f"{e.__class__.__name__}: {str(e)[:200]}"}
        saida.write(_linha(resposta))
        saida.flush()


def aquecer(log):
    """Paga no inicio do worker o que antes se pagava a cada chamada: o import
    preguicoso do pypdfium2 (miniatura) e a busca do Tesseract (OCR)."""
    try:
        import pypdfium2  # noqa: F401
    except ImportError as e:
        print(f"aquecimento: pypdfium2 indisponivel ({e}); miniatura de PDF vai falhar", file=log)
    if TEM_PYTESSERACT and not resolver_tesseract():
        print("aquecimento: Tesseract nao encontrado; OCR de imagem vai falhar", file=log)


def rodar_daemon():
    """Modo --daemon: pipes em UTF-8 (no Windows abrem em cp1252) e sys.stdout
    desviado para stderr, para que nenhum print perdido corrompa o protocolo."""
    sys.stdin.reconfigure(encoding="utf-8-sig", newline="\n")
    saida = sys.stdout
    saida.reconfigure(encoding="utf-8", newline="\n", write_through=True)
    sys.stdout = sys.stderr
    try:
        aquecer(sys.stderr)
        laco_daemon(sys.stdin, saida, log=sys.stderr)
    finally:
        sys.stdout = saida


def main():
    if "--daemon" in sys.argv[1:]:
        rodar_daemon()
        return

    # Checado ANTES do parser com --raiz obrigatorio: ao contrario do -h
    # embutido do argparse (que sai antes da checagem de obrigatorios), um
    # --version customizado via add_argument seria pego pelo parser mas so
    # DEPOIS que --raiz ausente ja teria disparado erro. Existe so para o
    # lado Rust (extracao_status) continuar tendo uma "versao" pra mostrar
    # depois que o processo deixou de ser um interpretador Python generico
    # (que respondia --version sozinho) e virou o proprio sidecar compilado.
    if "--version" in sys.argv[1:]:
        print(VERSAO)
        return

    p = argparse.ArgumentParser()
    p.add_argument("--raiz", help="obrigatorio, exceto com --miniatura")
    p.add_argument("--ano")
    p.add_argument("--mes")
    p.add_argument("--tudo", action="store_true")
    p.add_argument("--cache", help="JSON existente; arquivos com mesmo tamanho sao reaproveitados")
    p.add_argument("--arquivo", help="processa um unico arquivo (ignora --ano/--mes/--tudo/--cache)")
    p.add_argument("--miniatura", help="gera miniatura .webp de um unico arquivo (modo isolado)")
    p.add_argument("--miniatura-saida", help="caminho de saida .webp, usado com --miniatura")
    args = p.parse_args()

    if args.miniatura:
        gerar_miniatura(args.miniatura, args.miniatura_saida)
        return

    if not args.raiz:
        print(json.dumps({"_erro": "--raiz e obrigatorio (exceto com --miniatura)"}), flush=True)
        sys.exit(1)

    if args.arquivo:
        sys.stdout.reconfigure(encoding="utf-8")
        print(json.dumps(processar_arquivo(args.raiz, args.arquivo), ensure_ascii=False, indent=1))
        return

    saida = varrer(args.raiz, args.ano, args.mes, args.tudo, args.cache)
    sys.stdout.reconfigure(encoding="utf-8")
    print(json.dumps(saida, ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main()
