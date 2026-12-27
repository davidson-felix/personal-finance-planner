"""Golden do OCR nos comprovantes sinteticos da caixa (valor, data, destinatario).
Pula se o Tesseract nao estiver instalado nesta maquina."""

import json
import os
import shutil
import sys
import tempfile
import unicodedata
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import extrator_valores as ev  # noqa: E402

PASTA = os.path.join(os.path.dirname(os.path.abspath(__file__)), "golden", "caixa")


def sem_diacriticos(texto):
    """Remove apenas acentos combinantes (Mn), preservando letras, caixa e espaços.

    O modelo LSTM `por.traineddata` do Tesseract 5.5.6+ acentua palavras em
    português mesmo em imagens sem acento (ex.: FICTICIO -> FICTÍCIO). No app,
    `caixa_entrada::nome::chave_destinatario` já ignora acentos.
    """
    return "".join(
        ch for ch in unicodedata.normalize("NFKD", texto or "")
        if unicodedata.category(ch) != "Mn"
    )


def tesseract_disponivel():
    try:
        return bool(ev.resolver_tesseract())
    except Exception:
        return False


class NormalizacaoGoldenTest(unittest.TestCase):
    def test_sem_diacriticos_iguala_acento_mas_rejeita_diferenca_real(self):
        self.assertEqual(sem_diacriticos("MERCADO FICTÍCIO LTDA"), "MERCADO FICTICIO LTDA")
        self.assertNotEqual(sem_diacriticos("MERCADO FICTICIO LTDA"), "mercado ficticio ltda")
        self.assertNotEqual(sem_diacriticos("MERCADO FICTICIO LTDA |"), "MERCADO FICTICIO LTDA")


@unittest.skipUnless(tesseract_disponivel(), "Tesseract nao instalado")
class GoldenCaixa(unittest.TestCase):
    def test_cada_sintetico_le_valor_data_e_destinatario(self):
        with open(os.path.join(PASTA, "esperado.json"), encoding="utf-8") as f:
            esperados = json.load(f)
        with tempfile.TemporaryDirectory() as raiz:
            caixa = os.path.join(raiz, "Caixa de entrada")
            os.makedirs(caixa)
            for e in esperados:
                with self.subTest(arquivo=e["arquivo"]):
                    destino = os.path.join(caixa, e["arquivo"])
                    shutil.copy(os.path.join(PASTA, e["arquivo"]), destino)
                    r = ev.processar_arquivo(raiz, destino)
                    (entrada,) = r.values()
                    self.assertAlmostEqual(entrada["valor"], e["valor"], places=2)
                    self.assertEqual(entrada["dataPagamento"], e["dataPagamento"])
                    self.assertEqual(
                        sem_diacriticos(entrada["destinatario"]),
                        sem_diacriticos(e["destinatario"]),
                    )


if __name__ == "__main__":
    unittest.main()
