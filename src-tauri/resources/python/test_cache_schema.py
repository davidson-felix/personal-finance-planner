"""Mudanca de SCHEMA_EXTRATOR invalida o cache por tamanho do varrer().

Rode da raiz do projeto:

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


class CachePorSchema(unittest.TestCase):
    def test_schema_e_pelo_menos_4(self):
        # 4: a correcao da 2a ocorrencia de "total a pagar" (agua SET26) precisa
        # invalidar o cache gravado com o schema 3.
        self.assertGreaterEqual(ev.SCHEMA_EXTRATOR, 4)

    def test_entrada_de_schema_antigo_com_mesmo_tamanho_e_reextraida(self):
        with tempfile.TemporaryDirectory() as raiz:
            pasta = os.path.join(raiz, "2026", "Contas", "SET")
            os.makedirs(pasta)
            caminho = os.path.join(pasta, "Fatura Agua SET26.pdf")
            with open(caminho, "wb") as f:
                f.write(b"%PDF-1.4 qualquer")
            chave = ev.chave_relativa(raiz, caminho)
            tam = os.path.getsize(caminho)
            cache = os.path.join(raiz, "cache.json")
            velho = {"valor": 0.0, "confianca": "alta", "motivo": "total a pagar", "tamanho": tam}

            novo = {"valor": 139.39, "confianca": "alta", "vencimento": None, "descontoValor": None,
                    "descontoAte": None, "motivo": "total a pagar"}
            with mock.patch.object(ev, "extrair_valor", return_value=dict(novo)) as extrair:
                with open(cache, "w", encoding="utf-8") as f:
                    json.dump({chave: {**velho, "schemaExtrator": ev.SCHEMA_EXTRATOR - 1}}, f)
                r = ev.varrer(raiz, cache=cache)
                self.assertEqual(extrair.call_count, 1, "schema antigo precisa reextrair")
                self.assertEqual(r[chave]["valor"], 139.39)
                self.assertEqual(r[chave]["schemaExtrator"], ev.SCHEMA_EXTRATOR)

                with open(cache, "w", encoding="utf-8") as f:
                    json.dump({chave: {**velho, "schemaExtrator": ev.SCHEMA_EXTRATOR}}, f)
                r = ev.varrer(raiz, cache=cache)
                self.assertEqual(extrair.call_count, 1, "schema atual e mesmo tamanho reaproveita")
                self.assertEqual(r[chave]["valor"], 0.0)



class ColetaComSubpasta(unittest.TestCase):
    def test_coleta_um_nivel_de_subpasta(self):
        with tempfile.TemporaryDirectory() as raiz:
            mes = os.path.join(raiz, "2026", "Contas", "OUT")
            os.makedirs(os.path.join(mes, "Alimentação", "Fundo"))
            for rel in ("Luz.pdf", os.path.join("Alimentação", "iFood pago.jpg"),
                        os.path.join("Alimentação", "Fundo", "nao.jpg")):
                with open(os.path.join(mes, rel), "wb") as f:
                    f.write(b"x")
            nomes = sorted(os.path.relpath(c, mes).replace("\\", "/") for c in ev.coletar_pdfs(raiz))
            self.assertEqual(nomes, ["Alimentação/iFood pago.jpg", "Luz.pdf"])

if __name__ == "__main__":
    unittest.main()
