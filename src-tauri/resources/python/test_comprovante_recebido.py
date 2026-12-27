"""Sentido e remetente de comprovante recebido (Pix/transferencia).

    python -m unittest discover -s src-tauri/resources/python -p "test_*.py" -v
"""

import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import extrator_valores as ev  # noqa: E402

PIX_RECEBIDO_SINTETICO = """Comprovante de Pix
Pix recebido
R$ 123,45
Quem pagou
Nome Fulano de Tal *CHAVE ALEATORIA 1234
CPF ***.111.222-**
Data do pagamento 25/10/2026 14:00
"""

PIX_RECEBIDO_VOCE_RECEBEU = """Notificacao
Voce recebeu
R$ 250,00
Remetente
Ciclano de Sousa
Data de pagamento 20/10/2026
"""

TRANSFERENCIA_RECEBIDA_SINTETICA = """Transferencia
Transferencia recebida
R$ 350,50
De
Beltrano da Silva
Data 21/10/2026
"""

PIX_ENVIADO_SINTETICO = """Comprovante de pagamento
Pix enviado
Valor R$ 80,00
Beneficiario
Padaria Exemplo Ltda
Data de pagamento 22/10/2026
"""

TRANSFERENCIA_ENVIADA_SINTETICA = """Comprovante
Transferencia enviada
Valor R$ 90,00
Quem recebeu
Farmacia Modelo
Data de pagamento 23/10/2026
"""

PAGAMENTO_REALIZADO_SINTETICO = """Recibo
Pagamento realizado
Valor R$ 100,00
Para
Supermercado Teste
Data de pagamento 24/10/2026
"""

AMBIGUO_RECEBIDO_E_ENVIADO = """Transacao
Pix recebido R$ 50,00
Pix enviado R$ 50,00
"""

REMETENTE_ROTULO_SEM_NOME = """Comprovante
Pix recebido
R$ 123,45
Quem pagou
Nome
"""


class ComprovanteRecebidoSentido(unittest.TestCase):
    def test_avaliar_sentido_recebido(self):
        self.assertEqual(ev.avaliar_sentido(PIX_RECEBIDO_SINTETICO), "recebido")
        self.assertEqual(ev.avaliar_sentido(PIX_RECEBIDO_VOCE_RECEBEU), "recebido")
        self.assertEqual(ev.avaliar_sentido(TRANSFERENCIA_RECEBIDA_SINTETICA), "recebido")

    def test_avaliar_sentido_enviado(self):
        self.assertEqual(ev.avaliar_sentido(PIX_ENVIADO_SINTETICO), "enviado")
        self.assertEqual(ev.avaliar_sentido(TRANSFERENCIA_ENVIADA_SINTETICA), "enviado")
        self.assertEqual(ev.avaliar_sentido(PAGAMENTO_REALIZADO_SINTETICO), "enviado")

    def test_avaliar_sentido_ambiguo_ou_vazio_ou_nenhum(self):
        self.assertIsNone(ev.avaliar_sentido(AMBIGUO_RECEBIDO_E_ENVIADO))
        self.assertIsNone(ev.avaliar_sentido(""))
        self.assertIsNone(ev.avaliar_sentido(None))
        self.assertIsNone(ev.avaliar_sentido("Fatura de Agua\nTotal a pagar R$ 50,00"))


class ComprovanteRecebidoRemetente(unittest.TestCase):
    def test_remetente_corta_no_asterisco(self):
        self.assertEqual(ev.avaliar_remetente(PIX_RECEBIDO_SINTETICO), "Fulano de Tal")

    def test_remetente_rotulos_diferentes(self):
        self.assertEqual(ev.avaliar_remetente(PIX_RECEBIDO_VOCE_RECEBEU), "Ciclano de Sousa")
        self.assertEqual(ev.avaliar_remetente(TRANSFERENCIA_RECEBIDA_SINTETICA), "Beltrano da Silva")

    def test_remetente_com_rotulo_sem_nome_e_none(self):
        self.assertIsNone(ev.avaliar_remetente(REMETENTE_ROTULO_SEM_NOME))
        self.assertIsNone(ev.avaliar_remetente("Quem pagou\n*123"))
        self.assertIsNone(ev.avaliar_remetente(""))
        self.assertIsNone(ev.avaliar_remetente(None))


class ComprovanteRecebidoCamposPrazo(unittest.TestCase):
    def test_campos_de_prazo_comprovante_recebido(self):
        prazo = ev.campos_de_prazo(r"C:\Docs\Caixa de entrada\Pix_recebido.jpg", [PIX_RECEBIDO_SINTETICO], 123.45, None)
        self.assertEqual(prazo["sentido"], "recebido")
        self.assertEqual(prazo["destinatario"], "Fulano de Tal")
        self.assertEqual(prazo["dataPagamento"], "2026-10-25")

    def test_campos_de_prazo_comprovante_enviado(self):
        prazo = ev.campos_de_prazo(r"C:\Docs\Caixa de entrada\Pix_enviado.jpg", [PIX_ENVIADO_SINTETICO], 80.00, None)
        self.assertEqual(prazo["sentido"], "enviado")
        self.assertEqual(prazo["destinatario"], "Padaria Exemplo Ltda")

    def test_campos_de_prazo_comprovante_ambiguo_ou_sem_sentido(self):
        prazo = ev.campos_de_prazo(r"C:\Docs\Caixa de entrada\Comprovante.jpg", ["Comprovante simples"], 10.0, None)
        self.assertIsNone(prazo["sentido"])

    def test_campos_de_prazo_outros_ramos_sentido_none(self):
        prazo_conta = ev.campos_de_prazo(r"C:\Docs\2026\Contas\OUT\Luz.pdf", ["Total a pagar R$ 100,00"], 100.0, None)
        self.assertIsNone(prazo_conta["sentido"])

        prazo_anual = ev.campos_de_prazo(r"C:\Proventos\Comprovantes de Rendimento Anual\2026.pdf", ["Informe 2026"], None, None)
        self.assertIsNone(prazo_anual["sentido"])

        prazo_holerite = ev.campos_de_prazo(r"C:\Proventos\Contracheques de Pagamento\Holerite_OUT26.pdf", ["Demonstrativo de Pagamento"], None, None)
        self.assertIsNone(prazo_holerite["sentido"])

        self.assertIsNone(ev.sem_leitura("motivo")["sentido"])


class ComprovanteRecebidoExtracaoValor(unittest.TestCase):
    def test_valor_lido_em_pix_recebido(self):
        v, conf, motivo = ev.avaliar(PIX_RECEBIDO_SINTETICO)
        self.assertEqual(v, 123.45)
        self.assertIn("pix recebido", motivo)

    def test_schema_extrator_14(self):
        self.assertEqual(ev.SCHEMA_EXTRATOR, 18)


if __name__ == "__main__":
    unittest.main()
