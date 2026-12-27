"""Destinatario do comprovante e caixa de entrada sempre como comprovante.

    python -m unittest discover -s src-tauri/resources/python -p "test_*.py" -v
"""

import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import extrator_valores as ev  # noqa: E402

OCR_99PAY = """Comprovante de pagamento
Concluido
Beneficiário
Nome SAMPLEFOOD.COM *RESTAURANTES
CNPJ 11.111.111/0001-11
Pagador
Nome PESSOA EXEMPLO
Valor R$ 96,91
Data de pagamento 10/10/2026 20:25:11
"""

OCR_INTER = """Pix enviado
Quem recebeu
Nome Padaria Pão Quente Ltda
CPF/CNPJ ***.123.456-**
Data do pagamento sexta, 09/10/2026
"""

OCR_PICPAY = """Comprovante de Pix
Para
Mercado Bom Preço
Valor R$ 42,10
"""

# OCR real (11/10/2026): o 99Pay em colunas deixa "Nome" sozinho e o boleto do
# Inter lista "Beneficiário" sem nome logo abaixo de "Quem recebeu".
OCR_99PAY_COLUNAS = """Beneficiário
Nome

CPF

Nome da agência
"""

OCR_INTER_BOLETO = """Quem recebeu

Beneficiário

Quem pagou
Nome
PESSOA EXEMPLO
"""


class Destinatario(unittest.TestCase):
    def test_99pay_corta_no_asterisco(self):
        self.assertEqual(ev.avaliar_destinatario(OCR_99PAY), "SAMPLEFOOD.COM")

    def test_99pay_nao_confunde_com_o_pagador(self):
        self.assertNotIn("PESSOA", ev.avaliar_destinatario(OCR_99PAY))

    def test_inter_quem_recebeu(self):
        self.assertEqual(ev.avaliar_destinatario(OCR_INTER), "Padaria Pão Quente Ltda")

    def test_picpay_para(self):
        self.assertEqual(ev.avaliar_destinatario(OCR_PICPAY), "Mercado Bom Preço")

    def test_sem_rotulo_e_none(self):
        self.assertIsNone(ev.avaliar_destinatario("Fatura de energia\nTotal a pagar R$ 100,00"))
        self.assertIsNone(ev.avaliar_destinatario(""))
        self.assertIsNone(ev.avaliar_destinatario(None))

    def test_nome_com_menos_de_duas_letras_e_none(self):
        self.assertIsNone(ev.avaliar_destinatario("Beneficiário\nNome *123"))

    def test_limita_a_60_caracteres(self):
        self.assertEqual(len(ev.avaliar_destinatario("Beneficiário\nNome " + "A" * 100)), 60)

    def test_ocr_em_colunas_com_nome_sozinho_e_none(self):
        self.assertIsNone(ev.avaliar_destinatario(OCR_99PAY_COLUNAS))

    def test_boleto_inter_sem_nome_do_beneficiario_e_none(self):
        self.assertIsNone(ev.avaliar_destinatario(OCR_INTER_BOLETO))


class CaixaSempreComprovante(unittest.TestCase):
    def test_arquivo_generico_na_caixa_e_comprovante(self):
        self.assertTrue(ev.eh_comprovante(r"C:\Docs\Caixa de entrada\IMG-20261010-WA0094.jpg"))
        self.assertTrue(ev.eh_comprovante("C:/Docs/caixa de entrada/Screenshot_1.png"))

    def test_fora_da_caixa_continua_pelo_nome(self):
        self.assertFalse(ev.eh_comprovante(r"C:\Docs\2026\Contas\OUT\IMG-20261010-WA0094.jpg"))
        self.assertTrue(ev.eh_comprovante(r"C:\Docs\2026\Contas\OUT\iFood pago.jpg"))

    def test_campos_de_prazo_da_caixa_traz_data_e_destinatario(self):
        prazo = ev.campos_de_prazo(r"C:\Docs\Caixa de entrada\IMG-1.jpg", [OCR_99PAY], 96.91, None)
        self.assertEqual(prazo["dataPagamento"], "2026-10-10")
        self.assertEqual(prazo["destinatario"], "SAMPLEFOOD.COM")

    def test_conta_que_nao_e_comprovante_tem_destinatario_none(self):
        prazo = ev.campos_de_prazo(r"C:\Docs\2026\Contas\OUT\Luz OUT26.pdf", ["Total a pagar R$ 10,00"], 10.0, None)
        self.assertIsNone(prazo["destinatario"])

    def test_sem_leitura_tem_a_chave(self):
        self.assertIn("destinatario", ev.sem_leitura("x"))
        self.assertIsNone(ev.sem_leitura("x")["destinatario"])

    def test_schema_9(self):
        self.assertGreaterEqual(ev.SCHEMA_EXTRATOR, 9)


if __name__ == "__main__":
    unittest.main()
