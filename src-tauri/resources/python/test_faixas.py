"""Faixas de pagamento (desconto, valor cheio, encargos) e comprovantes.

Fixtures: trechos sinteticos normalizados (sem acento, minusculas) com
nomes/CNPJs/valores ficticios. Os testes nao dependem de PDFs em disco.
Rode da raiz do projeto:

    python -m unittest discover -s src-tauri/resources/python -p "test_*.py" -v
"""

import os
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import extrator_valores as ev  # noqa: E402

# 2025/Contas/DEZ/Fatura Clube Exemplo DEZ25.pdf
CLUBE_EXEMPLO = """clube exemplo
referente a: mensalidade 11/2025
este boleto podera ser pago ate 8 dias apos o vencimento em qualquer banco.
pagamentos por cartao de credito ja tem 5% de desconto incluido no valor do boleto (nao cumulativo).
- para pagamento ate 05/12/2025 conceder desconto de r$ 10,00.
- valor do boleto com desconto: r$ 190,00.
total veiculo: r$ 200,00
numero do documento nosso numero data emissao data vencimento agencia/codigo beneficiario carteira valor documento
000001 00000001-0 25/11/2025 10/12/2025 0000/00000-0 109 200,00
o banco esta autorizado a receber ate 8 dias apos o vencimento!!! (-) outras deducoes
"""

# 2026/Contas/ABR/Multa 30MAR26.pdf
MULTA_TRANSITO = """senatran sne ordem de pagamento de infracao de transito
dados da infracao
auto de infracao: rd00000000 valor: r$ 100,00
codigo da infracao: 5550 desdobramento: 0
dados para pagamento
valor a pagar: r$ 80,00 data de vencimento: 20/05/2026
pagamento nao permitido apos a data de vencimento. apos esta data gerar novamente a ordem de pagamento da infracao (sem desconto) pelo sistema
sne.
"""

# 2025/Contas/AGO/Boleto Aluguel AGO25.pdf
ALUGUEL = """cobranca de aluguel
valor da cobranca r$ 1.500,00
data de vencimento 15/08/2025
pagamento apos vencimento, multa de 10,00% (valor unico: r$ 150,00), juros de 1,00% a.m.
(valor dia: r$ 0,50). pagavel ate 13/10/2025.
valor total r$ 1.500,00
"""

# 2025/Contas/FEV/Boleto Saude Exemplo FEV25.pdf
SAUDE = """codigo nome da empresa vencimento valor
000001 fulano 15/02/2025 500,00
instrucoes cod.cip valor de desconto ate com.permanencia p/dia (-) desconto
o pagamento desta mensalidade nao quita possiveis debitos anteriores. (+) mora multa
apos vencimento, multa de r$ 10,00 (2%) + juros de r$ 0,20 ao dia (1% a.m). nao receber apos 60 dias de atraso.
(+) outros acrescimos
"""

# 2023/Contas/Dental Boletos/Boleto_001.PDF
DENTAL = """local de pagamento vencimento
pagavel em qualquer banco 24.06.2023
25.04.2023 000000001-0 dm n 26.04.2023 80,00
apos o vencimento cobrar juros de r$ 0,10 ao dia. (=) valor cobrado
"""

# 2025/Contas/JUN/Fatura Claro JUN25.pdf
CLARO = """pagamentos apos o vencimento serao cobrados juros diarios de 0,033% e multa de 2%. os encargos de pagamentos efetuados apos o vencimento serao cobrados na proxima fatura.
cliente identificacao para debito mes referencia vencimento valor
fulano net servicos 0000000000000 maio/2025 10/06/2025 100,00
"""

# 2025/Contas/FEV/Fatura Oi FEV25.pdf
OI = """fique atento! mantenha seus pagamentos em dia e
evite: cobranca de multa de 2% + juros de 1% ao mes
pro rata/die. suspensao dos servicos: parcial, 15 dias
total a pagar oi 90,00
"""

# Falsos positivos da pesquisa (FIES e IPVA).
FIES = "(-) desconto pagamento permitido ate 05/08/2023 apos o vencimento gerar novo boleto"
IPVA = "comunicar a sefaz-ex qualquer desconto r$ 0,00 opte pelo pagamento integral (cota unica)"

# Comprovantes sinteticos (pagamento Pix e recibo de aluguel).
COMP_PIX = """comprovante de pix
03/jan/2026 - 174824
valor
r$ 200,00
para
sample pay
"""
COMP_BOLETO = """comprovante de pagamento
01/abr/2026 - 144439
seu pagamento foi enviado com sucesso!
valor banco liquidante
r$ 80,00
data de vencimento
20/mai/2026
valor do boleto
r$ 80,00
"""
COMP_ALUGUEL = """recibo de pagamento de aluguel
recebemos o pagamento do aluguel referente a setembro de 2025.
data de vencimento data do recebimento valor recebido forma de pagamento
15/10/2025 14/10/2025 r$ 1.500,00 pix
valor total r$ 1.500,00
cnpj 00.000.000/0001-00 | data de recebimento: 14/10/2025 as 20:46 | valide o pdf em: https://example.com/validate
"""

# Comprovantes em imagem (texto do OCR, 10/10/2026). 99Pay, com rotulo e
# valor na mesma linha: 2026/Contas/OUT/Fatura Claro OUT26 paga.jpeg.
COMP_99PAY = """99pay
valor total:r$70,00
concluido
detalhes da transacao
criado em 12:58:12 10/10/2026
status da transacao concluido
metodo de pagamento saldo
beneficiario
nome claro * *
"""
# 99Pay que o OCR leu em colunas (rotulos primeiro, valores depois):
# 2026/Contas/OUT/Ovo pago.jpeg.
COMP_99PAY_COLUNAS = """99pay
valor total:r$50,00
concluido
detalhes da transacao
criado em

status da transacao

metodo de pagamento

11:29:27 06/10/2026
concluido
saldo
id da solicitacao 0000000000000000000000000000001
"""
# 99Pay "transacao concluida", ano com 2 digitos:
# 2026/Contas/AGO/Fatura Aluguel AGO26 pago.jpeg.
COMP_99PAY_TRANSFERENCIA = """transacao concluida o *
r$1.500,00 sp
detalhes da transacao
transferir para sample rent ltda
data de pagamento 17/08/26 08:25:25
valor da conta r$1.500,00
"""
# Banco Inter, Pix: 2026/Contas/JUL/Boleto IPTU JUL26 pago.jpeg.
COMP_INTER_PIX = """inter
pix enviado
r$ 120,00
sobre a transacao
data do pagamento terca, 07/07/2026
horario oghs9
"""
# Banco Inter, boleto, rotulos em coluna: 2026/Contas/JUL/Fatura Claro
# JUL26 paga.jpeg (la as duas datas sao iguais; aqui o vencimento foi trocado
# para provar que vale a primeira, a do pagamento).
COMP_INTER_BOLETO = """inter
pagamento realizado
r$ 70,00
sobre a transacao
valor original
valor total
data do pagamento
data de vencimento

codigo de barras

r$ 70,00

quinta-feira, 09/07/2026

sexta-feira, 10/07/2026

84600000000-0 00000000000-0
"""
# Guia de imposto paga no cartao: 2026/Contas/JAN/IPVA - 1° Parcela pago.jpeg.
COMP_DARJ = """solicitacao processada com
sucesso e
r$350,00
detalhes da transacao
horario do pagamento | 25/01/26 09:40:55
solicitacao processada em 26/01/26
data de vencimento 26/01/2026
"""


def faixa(ate, valor, tipo, regra=None):
    f = {"ate": ate, "valor": valor, "tipo": tipo}
    if regra is not None:
        f["regra"] = regra
    return f


class Faixas(unittest.TestCase):
    def test_schema_5_reprocessa_o_cache(self):
        self.assertGreaterEqual(ev.SCHEMA_EXTRATOR, 5)

    def test_schema_8_rele_comprovantes_em_imagem_sem_data(self):
        self.assertGreaterEqual(ev.SCHEMA_EXTRATOR, 8)

    def test_sem_valor_ou_sem_vencimento_nao_ha_faixa(self):
        self.assertIsNone(ev.avaliar_faixas(ALUGUEL, None, "2025-08-15"))
        self.assertIsNone(ev.avaliar_faixas(ALUGUEL, 1500.00, None))
        self.assertIsNone(ev.avaliar_faixas("", 10.0, "2025-01-01"))

    def test_documento_comum_tem_so_a_faixa_normal(self):
        texto = "fatura qualquer total a pagar r$ 50,00 vencimento 10/01/2026"
        self.assertEqual(ev.avaliar_faixas(texto, 50.0, "2026-01-10"), [faixa("2026-01-10", 50.0, "normal")])

    def test_clube_exemplo_desconto_normal_e_tolerancia_de_8_dias(self):
        self.assertEqual(
            ev.avaliar_faixas(CLUBE_EXEMPLO, 200.00, "2025-12-10"),
            [
                faixa("2025-12-05", 190.00, "desconto"),
                faixa("2025-12-10", 200.00, "normal"),
                faixa("2025-12-18", 200.00, "encargo"),
            ],
        )

    def test_sne_valor_com_desconto_ate_o_vencimento_e_valor_cheio_depois(self):
        # 80,00 e o "valor a pagar" da guia com "data de vencimento"; depois
        # dela a guia nova sai "sem desconto" pelo valor da infracao.
        self.assertEqual(
            ev.avaliar_faixas(MULTA_TRANSITO, 80.00, "2026-05-20"),
            [faixa("2026-05-20", 80.00, "normal"), faixa(None, 100.00, "encargo")],
        )

    def test_sne_sem_a_frase_sem_desconto_nao_inventa_o_valor_depois(self):
        texto = MULTA_TRANSITO.replace("(sem desconto)", "")
        self.assertEqual(ev.avaliar_faixas(texto, 80.00, "2026-05-20"), [faixa("2026-05-20", 80.00, "normal")])

    def test_aluguel_multa_e_juros_explicitos_ate_pagavel_ate(self):
        self.assertEqual(
            ev.avaliar_faixas(ALUGUEL, 1500.00, "2025-08-15"),
            [
                faixa("2025-08-15", 1500.00, "normal"),
                faixa("2025-10-13", 1650.00, "encargo", {"multaBp": 1000, "jurosMesBp": 100, "jurosDia": 0.50}),
            ],
        )

    def test_saude_exemplo_multa_e_juros_explicitos_ate_60_dias(self):
        self.assertEqual(
            ev.avaliar_faixas(SAUDE, 500.00, "2025-02-15"),
            [
                faixa("2025-02-15", 500.00, "normal"),
                faixa("2025-04-16", 510.00, "encargo", {"multaBp": 200, "jurosMesBp": 100, "jurosDia": 0.20}),
            ],
        )

    def test_dental_exemplo_so_juros_por_dia_sem_limite(self):
        self.assertEqual(
            ev.avaliar_faixas(DENTAL, 80.00, "2023-06-24"),
            [faixa("2023-06-24", 80.00, "normal"), faixa(None, 80.00, "encargo", {"jurosDia": 0.10})],
        )

    def test_claro_percentual_grava_a_regra_e_nao_calcula_valor(self):
        self.assertEqual(
            ev.avaliar_faixas(CLARO, 100.00, "2025-06-10"),
            [
                faixa("2025-06-10", 100.00, "normal"),
                faixa(None, 100.00, "encargo", {"multaBp": 200, "jurosDiaPpm": 330}),
            ],
        )

    def test_oi_percentual_grava_a_regra_e_nao_calcula_valor(self):
        self.assertEqual(
            ev.avaliar_faixas(OI, 90.00, "2025-02-11"),
            [
                faixa("2025-02-11", 90.00, "normal"),
                faixa(None, 90.00, "encargo", {"multaBp": 200, "jurosMesBp": 100}),
            ],
        )

    def test_falsos_positivos_de_desconto_nao_viram_faixa(self):
        self.assertEqual(ev.avaliar_faixas(FIES, 100.0, "2023-08-05"), [faixa("2023-08-05", 100.0, "normal")])
        self.assertEqual(ev.avaliar_faixas(IPVA, 100.0, "2025-02-20"), [faixa("2025-02-20", 100.0, "normal")])


class Comprovantes(unittest.TestCase):
    def test_mesma_heuristica_de_nome_do_scanner(self):
        for nome in ["Fatura Energia DEZ25 paga.pdf", "Comprovante Pix.jpg", "Aluguel JUL25 pago.pdf",
                     "Boleto Aluguel SET25 pago (recibo).pdf", "Recibo Aluguel AGO25 pago.pdf",
                     "Comnprovante Luz.pdf", "Conta QUITADA.pdf"]:
            self.assertTrue(ev.eh_comprovante(nome), nome)
        for nome in ["Fatura Clube Exemplo DEZ25.pdf", "Pagamento agendado.pdf", "Fatura Pagamentos.pdf"]:
            self.assertFalse(ev.eh_comprovante(nome), nome)

    def test_data_de_pagamento_picpay_com_mes_por_extenso(self):
        self.assertEqual(ev.avaliar_data_pagamento(COMP_PIX), "2026-01-03")
        # O "data de vencimento 20/mai/2026" do boleto pago nao e a data de pagamento.
        self.assertEqual(ev.avaliar_data_pagamento(COMP_BOLETO), "2026-04-01")

    def test_data_de_pagamento_do_recibo_de_aluguel(self):
        self.assertEqual(ev.avaliar_data_pagamento(COMP_ALUGUEL), "2025-10-14")
        so_tabela = COMP_ALUGUEL.split("valor total")[0]
        self.assertEqual(ev.avaliar_data_pagamento(so_tabela), "2025-10-14")

    def test_data_de_pagamento_do_99pay(self):
        self.assertEqual(ev.avaliar_data_pagamento(COMP_99PAY), "2026-10-10")
        self.assertEqual(ev.avaliar_data_pagamento(COMP_99PAY_COLUNAS), "2026-10-06")
        self.assertEqual(ev.avaliar_data_pagamento(COMP_99PAY_TRANSFERENCIA), "2026-08-17")

    def test_99pay_sem_concluido_nao_e_pagamento(self):
        # "criado em" sozinho e so a criacao da transacao (pode estar pendente).
        pendente = COMP_99PAY.replace("concluido", "em processamento")
        self.assertIsNone(ev.avaliar_data_pagamento(pendente))

    def test_data_de_pagamento_do_banco_inter(self):
        self.assertEqual(ev.avaliar_data_pagamento(COMP_INTER_PIX), "2026-07-07")
        self.assertEqual(ev.avaliar_data_pagamento(COMP_INTER_BOLETO), "2026-07-09")

    def test_data_de_pagamento_do_darj_e_o_horario_do_pagamento(self):
        # Nao o "processada em" nem o vencimento.
        self.assertEqual(ev.avaliar_data_pagamento(COMP_DARJ), "2026-01-25")

    def test_comprovante_em_imagem_sai_com_data_de_pagamento(self):
        with tempfile.TemporaryDirectory() as raiz:
            caminho = os.path.join(raiz, "Fatura Claro OUT26 paga.jpeg")
            with open(caminho, "wb") as f:
                f.write(b"nao e imagem")
            with mock.patch.object(ev, "TEM_PYTESSERACT", True), \
                 mock.patch.object(ev, "resolver_tesseract", return_value="tesseract"), \
                 mock.patch.object(ev, "resolver_tessdata", return_value=None), \
                 mock.patch.object(ev, "Image", create=True) as img, \
                 mock.patch.object(ev, "pytesseract", create=True) as tess:
                img.open.return_value.__enter__.return_value.mode = "RGB"
                tess.image_to_string.return_value = COMP_99PAY
                r = ev.extrair_valor_imagem(caminho)
        self.assertEqual(r["valor"], 70.00)
        self.assertEqual(r["dataPagamento"], "2026-10-10")

    def test_sem_frase_de_pagamento_nao_ha_data(self):
        self.assertIsNone(ev.avaliar_data_pagamento("01/08/2024, 10:40 about:blank about:blank 1/1"))
        self.assertIsNone(ev.avaliar_data_pagamento(""))

    def _extrair(self, nome, texto):
        with tempfile.TemporaryDirectory() as raiz:
            caminho = os.path.join(raiz, nome)
            with open(caminho, "wb") as f:
                f.write(b"nao e pdf")
            with mock.patch.object(ev, "texto_plumber", return_value=(texto, None)):
                return ev.extrair_valor(caminho)

    def test_comprovante_sai_sem_vencimento_e_sem_faixas_mas_com_data_de_pagamento(self):
        r = self._extrair("Multa 30MAR26 paga.pdf", COMP_BOLETO)
        self.assertIsNone(r["vencimento"])
        self.assertIsNone(r["faixas"])
        self.assertIsNone(r["descontoValor"])
        self.assertIsNone(r["descontoAte"])
        self.assertEqual(r["dataPagamento"], "2026-04-01")
        self.assertEqual(r["valor"], 80.00)

    def test_documento_sai_com_faixas_e_sem_data_de_pagamento(self):
        r = self._extrair("Multa 30MAR26.pdf", MULTA_TRANSITO)
        self.assertEqual(r["vencimento"], "2026-05-20")
        self.assertEqual(r["faixas"], [faixa("2026-05-20", 80.00, "normal"), faixa(None, 100.00, "encargo")])
        self.assertIsNone(r["dataPagamento"])

    def test_clube_exemplo_mantem_colunas_antigas_derivadas_das_faixas(self):
        r = self._extrair("Fatura Clube Exemplo DEZ25.pdf", CLUBE_EXEMPLO)
        self.assertEqual(r["vencimento"], "2025-12-10")
        self.assertEqual(r["descontoValor"], 190.00)
        self.assertEqual(r["descontoAte"], "2025-12-05")
        self.assertEqual(r["faixas"][0], faixa("2025-12-05", 190.00, "desconto"))


class TestOcr(unittest.TestCase):
    def test_detecta_candidato_ocr_por_texto_vazio_curto_ou_about_blank(self):
        self.assertTrue(ev.eh_candidato_ocr_pdf("", ""))
        self.assertTrue(ev.eh_candidato_ocr_pdf("about:blank\n\n12:30", ""))
        self.assertTrue(ev.eh_candidato_ocr_pdf("texto muito curto", "12345"))
        self.assertFalse(ev.eh_candidato_ocr_pdf(CLUBE_EXEMPLO, CLUBE_EXEMPLO))

    def test_pdf_sem_texto_usa_ocr_com_confianca_baixa_e_motivo_ocr(self):
        with tempfile.TemporaryDirectory() as tmp:
            caminho = os.path.join(tmp, "Fatura Clube Exemplo DEZ25.pdf")
            with open(caminho, "wb") as f:
                f.write(b"%PDF-fake")
            with mock.patch.object(ev, "verificar_protecao", return_value=None):
                with mock.patch.object(ev, "texto_plumber", return_value=("", None)):
                    with mock.patch.object(ev, "texto_pypdf", return_value=("", None)):
                        with mock.patch.object(ev, "extrair_texto_ocr_pdf", return_value=(CLUBE_EXEMPLO, None)):
                            r = ev.extrair_valor(caminho)
                            self.assertEqual(r["valor"], 200.00)
                            self.assertEqual(r["confianca"], "baixa")
                            self.assertIn("[ocr]", r["motivo"].lower())
                            self.assertEqual(r["vencimento"], "2025-12-10")
                            self.assertIsNotNone(r["faixas"])

    def test_pdf_print_about_blank_recorre_ao_ocr(self):
        with tempfile.TemporaryDirectory() as tmp:
            caminho = os.path.join(tmp, "Fatura Energia AGO24.pdf")
            with open(caminho, "wb") as f:
                f.write(b"%PDF-fake")
            texto_ocr = "fatura energia total a pagar r$ 250,00 vencimento 11/08/2024"
            with mock.patch.object(ev, "verificar_protecao", return_value=None):
                with mock.patch.object(ev, "texto_plumber", return_value=("about:blank\n11/08/2024", None)):
                    with mock.patch.object(ev, "texto_pypdf", return_value=("about:blank", None)):
                        with mock.patch.object(ev, "extrair_texto_ocr_pdf", return_value=(texto_ocr, None)):
                            r = ev.extrair_valor(caminho)
                            self.assertEqual(r["valor"], 250.00)
                            self.assertEqual(r["confianca"], "baixa")
                            self.assertIn("[ocr]", r["motivo"].lower())
                            self.assertEqual(r["vencimento"], "2024-08-11")

    def test_imagem_pequena_sem_valor_tenta_de_novo_ampliada_em_fundo_branco(self):
        if not ev.TEM_PYTESSERACT:
            self.skipTest("pytesseract/Pillow ausentes")
        from PIL import Image
        with tempfile.TemporaryDirectory() as tmp:
            caminho = os.path.join(tmp, "Comprovante Energia FEV24 pago.png")
            Image.new("RGBA", (200, 100), (0, 0, 0, 0)).save(caminho)
            tamanhos = []

            def ocr_falso(img, lang=None):
                tamanhos.append((img.size, img.mode))
                return "" if len(tamanhos) == 1 else "valor total da fatura r$ 400,00"

            with mock.patch.object(ev, "resolver_tesseract", return_value="tesseract"):
                with mock.patch.object(ev, "resolver_tessdata", return_value=None):
                    with mock.patch.object(ev.pytesseract, "image_to_string", side_effect=ocr_falso):
                        r = ev.extrair_valor_imagem(caminho)
            self.assertEqual(r["valor"], 400.00)
            self.assertEqual(r["confianca"], "baixa")
            self.assertEqual(tamanhos[1], ((600, 300), "L"))

    def test_resolver_tessdata_encontra_pasta(self):
        binario = ev.resolver_tesseract()
        tessdata = ev.resolver_tessdata(binario)
        if binario and os.path.exists(r"C:\Program Files\Tesseract-OCR\tessdata"):
            self.assertIsNotNone(tessdata)
            self.assertTrue(os.path.isdir(tessdata))

    def test_ocr_nao_passa_config_com_aspas_ao_tesseract(self):
        # Regressao: --tessdata-dir com caminho contendo espaco/barra invertida quebrava o OCR.
        if not ev.TEM_PYTESSERACT or not ev.resolver_tesseract():
            self.skipTest("Tesseract nao instalado")
        from PIL import Image
        with tempfile.TemporaryDirectory() as tmp:
            caminho = os.path.join(tmp, "foto.png")
            Image.new("RGB", (60, 30), "white").save(caminho)
            with mock.patch.object(ev.pytesseract, "image_to_string", return_value="") as ocr:
                ev.extrair_valor_imagem(caminho)
            config = ocr.call_args.kwargs.get("config", "")
            self.assertNotIn('"', config)
            self.assertNotIn("--tessdata-dir", config)

    def test_ocr_real_em_imagem_nao_falha_por_tessdata(self):
        # Chama o Tesseract de verdade: pega erro de ambiente que o mock esconde.
        if not ev.TEM_PYTESSERACT or not ev.resolver_tesseract():
            self.skipTest("Tesseract nao instalado")
        from PIL import Image
        with tempfile.TemporaryDirectory() as tmp:
            caminho = os.path.join(tmp, "foto.png")
            Image.new("RGB", (300, 100), "white").save(caminho)
            r = ev.extrair_valor_imagem(caminho)
        self.assertIsNone(r["valor"])
        self.assertNotIn("falha no OCR", r["motivo"])

    def test_imagem_com_extensao_pdf_cai_para_leitura_de_imagem(self):
        if not ev.TEM_PILLOW:
            self.skipTest("Pillow nao instalado")
        from PIL import Image
        with tempfile.TemporaryDirectory() as tmp:
            caminho = os.path.join(tmp, "Fatura Energia SET23 paga.pdf")
            Image.new("RGB", (100, 100), "white").save(caminho, format="PNG")
            with mock.patch.object(ev, "extrair_valor_imagem", return_value={"valor": 190.00, "confianca": "baixa", "vencimento": None, "descontoValor": None, "descontoAte": None, "faixas": None, "dataPagamento": None, "motivo": "ocr"}):
                r = ev.extrair_valor(caminho)
                self.assertEqual(r["valor"], 190.00)

    def test_resolver_tesseract_usa_create_no_window_quando_disponivel(self):
        import shutil
        import subprocess
        anterior = ev._tesseract_resolvido
        ev._tesseract_resolvido = None
        try:
            with mock.patch.object(shutil, "which", return_value="tesseract"), \
                 mock.patch.object(ev, "resolver_tessdata", return_value=None), \
                 mock.patch.object(subprocess, "run") as mock_run:
                res = ev.resolver_tesseract()
            self.assertEqual(res, "tesseract")
            self.assertTrue(mock_run.called)
            _, kwargs = mock_run.call_args
            if hasattr(subprocess, "CREATE_NO_WINDOW"):
                self.assertEqual(kwargs.get("creationflags"), subprocess.CREATE_NO_WINDOW)
        finally:
            ev._tesseract_resolvido = anterior


# 2024/Contas/FEV/Fatura Energia FEV24.pdf (DANF3e): o rotulo "total a pagar" e
# desenho, o texto so traz a linha resumo "competencia vencimento r$ valor".
LIGHT_DANF3E = """danf3e - documento auxiliar da nota fulano de tal
protocolo de autorizacao: 0000000000000000 - 15/01/2024 as 12:05:27
jan/2024 14/02/2024 r$ 400,00
unid. quant. preco unit (r$) valor (r$) pis/cofins base calc. aliquota. icms tarifa
energia eletrica kwh kwh 346 1.16627 386,23 20,79 386,23 22,000 84,97 0,81062
total 20,79 386,23 84,97
14/02/2024 *******400,00 00000000 jan/2024 autenticacao mecanica
"""

# 2023/Contas/JUN/Energia JUN23.pdf: a linha de multa cita a conta ANTERIOR
# (r$ 380,00, maior numero do documento); o total a pagar e 240,00.
LIGHT_MULTA_ANTERIOR = """danf3e - documento auxiliar da nota fulano de tal
mai/2023 12/06/2023 r$ 240,00
energia eletrica kwh kwh 213 1.03938 221,36 8,86 221,36 18,000 39,84
multa 2% conta de 03/2023 sobre r$ 380,00 7,60
juros mora 1%am: 1 dia(s) sobre r$380,00 0,10
12/06/2023 *******240,00 00000000 mai/2023 autenticacao mecanica
"""

# 2023/Contas/AGO/Fatura Telecom.pdf
OI_VALOR_PRA_PAGAMENTO = """oi fibra fatura
valor pra pagamento: data de vencimento:
r$ 120,00 11/08/2023
"""

# 2026/Contas/MAR/IPTU MAR26 pago.pdf (comprovante de pix)
PIX_PICPAY = """comprovante de pix
06/mar/2026 - 082253
valor identificador
r$ 120,00
para
municipio exemplo
detalhes da cobranca
valor original
r$ 120,00
"""

# 2023/Contas/NOV/Passagem Aerea (Origem - Destino).pdf
LATAM = """voo r$ 300,00 cartao de credito
(1) br: r$ 30,00
total pago r$ 330,00
"""


class FrasesChave(unittest.TestCase):
    def test_light_danf3e_linha_resumo_e_alta(self):
        self.assertEqual(ev.avaliar(LIGHT_DANF3E)[:2], (400.00, "alta"))

    def test_light_nao_pega_valor_da_conta_anterior_citado_na_multa(self):
        self.assertEqual(ev.avaliar(LIGHT_MULTA_ANTERIOR)[:2], (240.00, "alta"))

    def test_oi_valor_pra_pagamento(self):
        self.assertEqual(ev.avaliar(OI_VALOR_PRA_PAGAMENTO)[:2], (120.00, "alta"))

    def test_comprovante_pix_picpay(self):
        self.assertEqual(ev.avaliar(PIX_PICPAY)[:2], (120.00, "alta"))

    def test_total_pago(self):
        self.assertEqual(ev.avaliar(LATAM)[:2], (330.00, "alta"))

    def test_frase_com_erro_de_ocr_so_casa_em_modo_ocr_e_nunca_alta(self):
        texto = "comprovante de pagamento\nValortoral R$ 400,00\ntarifa 1.200,00 kwh"
        valor, conf, motivo = ev.avaliar(texto, ocr=True)
        self.assertEqual((valor, conf), (400.00, "baixa"))
        self.assertIn("valor total", motivo)
        # Texto nativo: aproximacao nao vale, segue o fallback de sempre.
        self.assertEqual(ev.avaliar(texto)[:2], (1200.00, "baixa"))

    def test_ocr_tolera_espaco_perdido_e_1_no_lugar_de_l(self):
        valor, conf, _ = ev.avaliar("recibo\nva1or tota1: r$ 88,10\ncodigo 9.999,99", ocr=True)
        self.assertEqual((valor, conf), (88.10, "baixa"))
        valor, _, _ = ev.avaliar("recibo\ntotalapagar r$ 57,30\ncodigo 9.999,99", ocr=True)
        self.assertEqual(valor, 57.30)

    def test_ocr_aproximado_nao_casa_palavra_parecida_demais_distante(self):
        valor, conf, motivo = ev.avaliar("recibo\nvalor tarifa r$ 12,00\noutro 99,00", ocr=True)
        self.assertEqual((valor, conf), (99.00, "baixa"))
        self.assertIn("sem frase-chave", motivo)

    def test_imagem_ocr_com_valortoral_usa_a_frase(self):
        if not ev.TEM_PYTESSERACT:
            self.skipTest("pytesseract/Pillow ausentes")
        from PIL import Image
        with tempfile.TemporaryDirectory() as tmp:
            caminho = os.path.join(tmp, "Comprovante Energia FEV24 pago.png")
            Image.new("RGB", (50, 50), "white").save(caminho)
            with mock.patch.object(ev, "resolver_tesseract", return_value="tesseract"):
                with mock.patch.object(ev, "resolver_tessdata", return_value=None):
                    with mock.patch.object(ev.pytesseract, "image_to_string",
                                           return_value="Valortoral R$ 400,00\nconsumo 1.404,00"):
                        r = ev.extrair_valor_imagem(caminho)
        self.assertEqual(r["valor"], 400.00)
        self.assertEqual(r["confianca"], "baixa")
        self.assertIn("[ocr", r["motivo"])

    def test_frases_de_comprovante_vistas_no_ocr(self):
        # Trechos sinteticos de OCR (aluguel, gas, luz, banco exemplo);
        # 2023/Contas/NOV/Comprovante Fatura Gas NOV23 pago.jpg,
        # 2026/Contas/AGO/Fatura Energia AGO26 paga.jpeg, 2023/Contas/AGO/
        # Comprovante Bradesco.jpg); valor de outra linha maior, de proposito.
        casos = [
            ("pix enviado\nr$ 1.500,00\n\nhorario 07h48\nvalor original r$ 1.500,00", 1500.00, "pix enviado"),
            ("cashback r$1,16\nvalor do pagamento r$120,00\nlimite 5.000,00", 120.00, "valor do pagamento"),
            ("vzhj\nvalor da conta r$140,00\nlimite 5.000,00", 140.00, "valor da conta"),
            ("pagamento realizado\no * 3.000,00\nagencia 1234", 3000.00, "pagamento realizado"),
        ]
        for texto, valor, frase in casos:
            with self.subTest(frase=frase):
                v, _, motivo = ev.avaliar("comprovante\n" + texto, ocr=True)
                self.assertEqual(v, valor)
                self.assertIn(frase, motivo)

    def test_schema_7_reextrai_o_cache(self):
        self.assertGreaterEqual(ev.SCHEMA_EXTRATOR, 7)


class TestWord(unittest.TestCase):
    def test_docx_extrai_valor_vencimento_e_faixas(self):
        import zipfile
        with tempfile.TemporaryDirectory() as tmp:
            caminho = os.path.join(tmp, "Fatura Claro.docx")
            xml = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
            <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
                <w:body>
                    <w:p><w:r><w:t>Fatura Claro internet</w:t></w:r></w:p>
                    <w:p><w:r><w:t>Total a pagar: R$ 120,50</w:t></w:r></w:p>
                    <w:p><w:r><w:t>Vencimento: 15/10/2026</w:t></w:r></w:p>
                </w:body>
            </w:document>"""
            with zipfile.ZipFile(caminho, "w") as z:
                z.writestr("word/document.xml", xml)

            r = ev.extrair_valor(caminho)
            self.assertEqual(r["valor"], 120.50)
            self.assertEqual(r["confianca"], "alta")
            self.assertEqual(r["vencimento"], "2026-10-15")
            self.assertIsNotNone(r["faixas"])
            self.assertEqual(len(r["faixas"]), 1)


class BordasDeData(unittest.TestCase):
    def test_mais_dias_bissexto(self):
        self.assertEqual(ev._mais_dias("2028-02-25", 8), "2028-03-04")

    def test_mais_dias_ano_comum(self):
        self.assertEqual(ev._mais_dias("2027-02-25", 8), "2027-03-05")

    def test_mais_dias_virada_de_ano(self):
        self.assertEqual(ev._mais_dias("2025-12-28", 8), "2026-01-05")

    def test_para_iso_29_fevereiro_ano_comum_retorna_none(self):
        self.assertIsNone(ev.para_iso("29", "02", "2027"))

    def test_para_iso_29_fevereiro_ano_bissexto(self):
        self.assertEqual(ev.para_iso("29", "02", "2028"), "2028-02-29")

    def test_para_iso_dia_31_em_mes_de_30_retorna_none(self):
        self.assertIsNone(ev.para_iso("31", "04", "2026"))

    def test_para_iso_ano_dois_digitos_assume_20xx(self):
        self.assertEqual(ev.para_iso("10", "12", "25"), "2025-12-10")


class SomaEmReais(unittest.TestCase):
    def test_soma_em_reais_fecha_em_centavos(self):
        import json
        import random

        rng = random.Random(42)
        bordas_a = [0, 1, 99, 100, 10**9]
        bordas_b = [0, 1, 99, 100, 10**7]
        for a in bordas_a:
            for b in bordas_b:
                x = json.loads(json.dumps(round(a / 100 + b / 100, 2)))
                self.assertEqual(round(x * 100), a + b)

        for _ in range(10_000):
            a = rng.randint(0, 10**9)
            b = rng.randint(0, 10**7)
            x = json.loads(json.dumps(round(a / 100 + b / 100, 2)))
            self.assertEqual(round(x * 100), a + b)


if __name__ == "__main__":
    unittest.main()

