"""Testes do modo --daemon (NDJSON), sem subprocesso: o laco recebe
arquivos em memoria. Rode da raiz do projeto:

    python -m unittest discover -s src-tauri/resources/python -p "test_*.py" -v
"""

import io
import json
import os
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import extrator_valores as ev  # noqa: E402


def conversar(*pedidos):
    """Roda o laco com os pedidos dados; devolve as linhas de saida decodificadas.
    Pedido str entra cru (para testar linha invalida); dict vira JSON + '\\n'."""
    texto = "".join(p if isinstance(p, str) else json.dumps(p) + "\n" for p in pedidos)
    saida = io.StringIO()
    ev.laco_daemon(io.StringIO(texto), saida, log=io.StringIO())
    return [json.loads(linha) for linha in saida.getvalue().splitlines()]


class LacoDaemon(unittest.TestCase):
    def test_primeira_linha_e_o_aviso_de_pronto_com_protocolo_e_versao(self):
        self.assertEqual(conversar(), [
            {"evento": "pronto", "protocolo": ev.PROTOCOLO_DAEMON, "versao": ev.VERSAO},
        ])

    def test_responde_versao_com_o_mesmo_id(self):
        _, resposta = conversar({"id": 7, "op": "versao"})
        self.assertEqual(resposta, {"id": 7, "ok": True, "resultado": ev.VERSAO})

    def test_linha_que_nao_e_json_vira_erro_e_o_laco_continua(self):
        _, erro, seguinte = conversar("isto nao e json\n", {"id": 2, "op": "versao"})
        self.assertEqual((erro["id"], erro["ok"]), (None, False))
        self.assertIn("JSONDecodeError", erro["erro"])
        self.assertEqual((seguinte["id"], seguinte["ok"]), (2, True))

    def test_pedido_que_nao_e_objeto_vira_erro(self):
        _, erro = conversar("[1, 2]\n")
        self.assertFalse(erro["ok"])

    def test_op_desconhecida_vira_erro_com_o_id_do_pedido(self):
        _, erro = conversar({"id": 5, "op": "formatar_disco"})
        self.assertEqual((erro["id"], erro["ok"]), (5, False))
        self.assertIn("formatar_disco", erro["erro"])

    def test_linha_em_branco_e_ignorada(self):
        linhas = conversar("\n", "   \n", {"id": 1, "op": "versao"})
        self.assertEqual(len(linhas), 2)

    def test_excecao_no_extrator_nao_derruba_o_laco(self):
        pedido = {"id": 1, "op": "extrair", "raiz": "C:/x", "arquivo": "C:/x/a.pdf"}
        with mock.patch.object(ev, "extrair_valor", side_effect=MemoryError("pdf gigante")):
            _, erro, seguinte = conversar(pedido, {"id": 2, "op": "versao"})
        self.assertEqual((erro["id"], erro["ok"]), (1, False))
        self.assertIn("MemoryError", erro["erro"])
        self.assertTrue(seguinte["ok"])

    def test_pdf_invalido_responde_confianca_nenhuma(self):
        with tempfile.TemporaryDirectory() as raiz:
            caminho = os.path.join(raiz, "Março falso.pdf")
            with open(caminho, "wb") as f:
                f.write(b"isto nao e um pdf")
            _, resposta = conversar({"id": 3, "op": "extrair", "raiz": raiz, "arquivo": caminho})
        self.assertTrue(resposta["ok"])
        entrada = resposta["resultado"]["março falso.pdf"]
        self.assertEqual(entrada["confianca"], "nenhuma")
        self.assertEqual(entrada["schemaExtrator"], ev.SCHEMA_EXTRATOR)

    def test_varrer_pasta_vazia_devolve_dict_vazio(self):
        with tempfile.TemporaryDirectory() as raiz:
            _, resposta = conversar({"id": 4, "op": "varrer", "raiz": raiz, "ano": None, "mes": None})
        self.assertEqual(resposta, {"id": 4, "ok": True, "resultado": {}})

    def test_print_acidental_vai_para_o_log_e_nao_para_a_saida(self):
        def barulhento(raiz, arquivo, senhas=None):
            print("ruido de biblioteca")
            return {}
        log, saida = io.StringIO(), io.StringIO()
        pedido = json.dumps({"id": 1, "op": "extrair", "raiz": "r", "arquivo": "a"}) + "\n"
        with mock.patch.object(ev, "processar_arquivo", side_effect=barulhento):
            ev.laco_daemon(io.StringIO(pedido), saida, log=log)
        self.assertNotIn("ruido", saida.getvalue())
        self.assertIn("ruido", log.getvalue())

    def test_sair_responde_e_encerra_sem_ler_o_resto(self):
        linhas = conversar({"id": 1, "op": "sair"}, {"id": 2, "op": "versao"})
        self.assertEqual(linhas[1], {"id": 1, "ok": True, "resultado": None})
        self.assertEqual(len(linhas), 2)

    def test_cada_mensagem_ocupa_uma_linha_so_e_preserva_acento(self):
        linha = ev._linha({"a": {"b": [1, 2]}, "c": "Administração"})
        self.assertEqual(linha.count("\n"), 1)
        self.assertTrue(linha.endswith("\n"))
        self.assertIn("Administração", linha)

    def test_varrer_daemon_com_cache_inalterado_devolve_vazio_e_so_retorna_novos(self):
        with tempfile.TemporaryDirectory() as raiz:
            pasta = os.path.join(raiz, "2026", "Contas", "OUT")
            os.makedirs(pasta)
            arq_a = os.path.join(pasta, "Agua OUT26.pdf")
            arq_b = os.path.join(pasta, "Luz OUT26.pdf")
            for p, conteudo in ((arq_a, b"pdf-a"), (arq_b, b"pdf-b")):
                with open(p, "wb") as f:
                    f.write(conteudo)

            chave_a = ev.chave_relativa(raiz, arq_a)
            chave_b = ev.chave_relativa(raiz, arq_b)
            cache = os.path.join(raiz, "cache.json")
            entrada_a = {
                "valor": 50.0,
                "confianca": "alta",
                "motivo": "ok",
                "tamanho": os.path.getsize(arq_a),
                "arquivo": "Agua OUT26.pdf",
                "schemaExtrator": ev.SCHEMA_EXTRATOR,
            }
            with open(cache, "w", encoding="utf-8") as f:
                json.dump({chave_a: entrada_a}, f)

            extraido_b = {
                "valor": 80.0,
                "confianca": "alta",
                "vencimento": None,
                "descontoValor": None,
                "descontoAte": None,
                "motivo": "ok",
            }
            with mock.patch.object(ev, "extrair_valor", return_value=dict(extraido_b)) as m:
                _, resp1 = conversar({"id": 1, "op": "varrer", "raiz": raiz, "ano": None, "mes": None, "cache": cache})
                self.assertTrue(resp1["ok"])
                self.assertEqual(m.call_count, 1)
                self.assertNotIn(chave_a, resp1["resultado"], "cache reaproveitado não deve voltar no daemon")
                self.assertIn(chave_b, resp1["resultado"], "arquivo novo deve voltar no daemon")

                entrada_b = {
                    **extraido_b,
                    "tamanho": os.path.getsize(arq_b),
                    "arquivo": "Luz OUT26.pdf",
                    "schemaExtrator": ev.SCHEMA_EXTRATOR,
                }
                with open(cache, "w", encoding="utf-8") as f:
                    json.dump({chave_a: entrada_a, chave_b: entrada_b}, f)

                _, resp2 = conversar({"id": 2, "op": "varrer", "raiz": raiz, "ano": None, "mes": None, "cache": cache})
                self.assertEqual(resp2["resultado"], {})
                self.assertEqual(m.call_count, 1)


if __name__ == "__main__":
    unittest.main()
