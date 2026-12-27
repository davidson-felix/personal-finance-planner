"""Resolucao de tessdata/idioma OCR, limpeza de ruido no destinatario e auto-cura de falha no OCR.

    python -m unittest discover -s src-tauri/resources/python -p "test_*.py" -v
"""

import json
import os
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import extrator_valores as ev  # noqa: E402


class TessdataEIdiomaOcr(unittest.TestCase):
    def setUp(self):
        self._env_antes = os.environ.get("TESSDATA_PREFIX")
        ev._tessdata_resolvido = None
        ev._idioma_ocr_resolvido = None

    def tearDown(self):
        if self._env_antes is None:
            os.environ.pop("TESSDATA_PREFIX", None)
        else:
            os.environ["TESSDATA_PREFIX"] = self._env_antes
        ev._tessdata_resolvido = None
        ev._idioma_ocr_resolvido = None

    def test_ignora_tessdata_sem_por_e_usa_pasta_com_por_traineddata(self):
        with tempfile.TemporaryDirectory() as tmp:
            sem_por = os.path.join(tmp, "tesseract", "tessdata")
            com_por = os.path.join(tmp, "app", "tessdata")
            os.makedirs(sem_por)
            os.makedirs(com_por)
            with open(os.path.join(sem_por, "eng.traineddata"), "wb") as f:
                f.write(b"eng")
            with open(os.path.join(com_por, "por.traineddata"), "wb") as f:
                f.write(b"por")

            os.environ["TESSDATA_PREFIX"] = sem_por
            with mock.patch.object(ev, "_candidatas_tessdata", return_value=[sem_por, com_por]):
                pasta = ev.resolver_tessdata(None)
                idioma = ev.resolver_idioma_ocr(None)

            self.assertEqual(pasta, com_por)
            self.assertEqual(os.environ.get("TESSDATA_PREFIX"), com_por)
            self.assertEqual(idioma, "por")

    def test_sem_por_em_nenhum_lugar_cai_para_eng(self):
        with tempfile.TemporaryDirectory() as tmp:
            so_eng = os.path.join(tmp, "tesseract", "tessdata")
            os.makedirs(so_eng)
            with open(os.path.join(so_eng, "eng.traineddata"), "wb") as f:
                f.write(b"eng")

            os.environ["TESSDATA_PREFIX"] = so_eng
            with mock.patch.object(ev, "_candidatas_tessdata", return_value=[so_eng]):
                pasta = ev.resolver_tessdata(None)
                idioma = ev.resolver_idioma_ocr(None)

            self.assertEqual(pasta, so_eng)
            self.assertEqual(os.environ.get("TESSDATA_PREFIX"), so_eng)
            self.assertEqual(idioma, "eng")


class AutoCuraCacheFalhaOcr(unittest.TestCase):
    def test_varrer_reextrai_cache_atual_com_falha_no_ocr_e_reaproveita_lido(self):
        with tempfile.TemporaryDirectory() as raiz:
            pasta = os.path.join(raiz, "2026", "Contas", "DEZ")
            os.makedirs(pasta)
            arq_falha = os.path.join(pasta, "recibo-falha.jpg")
            arq_ok = os.path.join(pasta, "recibo-ok.jpg")
            with open(arq_falha, "wb") as f:
                f.write(b"img-falha")
            with open(arq_ok, "wb") as f:
                f.write(b"img-ok")

            chave_falha = ev.chave_relativa(raiz, arq_falha)
            chave_ok = ev.chave_relativa(raiz, arq_ok)
            cache = os.path.join(raiz, "cache.json")
            with open(cache, "w", encoding="utf-8") as f:
                json.dump(
                    {
                        chave_falha: {
                            "valor": None,
                            "confianca": "nenhuma",
                            "motivo": "falha no OCR: TesseractError: missing por.traineddata",
                            "tamanho": os.path.getsize(arq_falha),
                            "schemaExtrator": ev.SCHEMA_EXTRATOR,
                        },
                        chave_ok: {
                            "valor": 50.0,
                            "confianca": "baixa",
                            "motivo": "frase-chave",
                            "tamanho": os.path.getsize(arq_ok),
                            "schemaExtrator": ev.SCHEMA_EXTRATOR,
                        },
                    },
                    f,
                )

            curado = {
                "valor": 80.65,
                "confianca": "baixa",
                "vencimento": None,
                "descontoValor": None,
                "descontoAte": None,
                "motivo": "frase-chave [ocr]",
            }
            with mock.patch.object(ev, "extrair_valor", return_value=dict(curado)) as extrair:
                r = ev.varrer(raiz, cache=cache)

            self.assertEqual(extrair.call_count, 1)
            self.assertEqual(r[chave_falha]["valor"], 80.65)
            self.assertEqual(r[chave_ok]["valor"], 50.0)


class LimpezaRuidoDestinatario(unittest.TestCase):
    def test_remove_barra_vertical_e_ruido_de_borda_no_destinatario(self):
        ocr = "Beneficiário\nNome | AMAZON SERVICOS DE VAREJO DO BRASIL LTDA -\nValor R$ 27,69\n"
        self.assertEqual(ev.avaliar_destinatario(ocr), "AMAZON SERVICOS DE VAREJO DO BRASIL LTDA")


if __name__ == "__main__":
    unittest.main()
