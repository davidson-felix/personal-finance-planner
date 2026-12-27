"""PDF com senha de abertura (motivo explicito e senha por emissor).

Os PDFs cifrados sao gerados na hora com o proprio pypdf (RC4-128, o mesmo
formato comum de faturas de concessionarias) — nenhuma fatura real no repo.
Rode da raiz do projeto:

    python -m unittest discover -s src-tauri/resources/python -p "test_*.py" -v
"""

import io
import json
import os
import sys
import tempfile
import unittest

import pypdf

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import extrator_valores as ev  # noqa: E402

SENHA = "123456"


def pdf_cifrado(caminho, senha=SENHA, algoritmo="RC4-128"):
    escritor = pypdf.PdfWriter()
    escritor.add_blank_page(width=200, height=200)
    escritor.encrypt(user_password=senha, owner_password="dono", algorithm=algoritmo)
    with open(caminho, "wb") as f:
        escritor.write(f)


def pdf_so_permissao(caminho):
    """Senha de usuario vazia: abre sem pedir nada (so restringe permissao)."""
    escritor = pypdf.PdfWriter()
    escritor.add_blank_page(width=200, height=200)
    escritor.encrypt(user_password="", owner_password="dono", algorithm="RC4-128")
    with open(caminho, "wb") as f:
        escritor.write(f)


class PdfComSenha(unittest.TestCase):
    def setUp(self):
        self._dir = tempfile.TemporaryDirectory()
        self.raiz = self._dir.name
        self.caminho = os.path.join(self.raiz, "Fatura Claro AGO25.pdf")
        pdf_cifrado(self.caminho)

    def tearDown(self):
        self._dir.cleanup()

    def test_sem_senha_o_motivo_e_protegido_por_senha(self):
        r = ev.extrair_valor(self.caminho)
        self.assertEqual(r["motivo"], ev.MOTIVO_PROTEGIDO)
        self.assertEqual(r["motivo"], "protegido por senha")
        self.assertEqual(r["confianca"], "nenhuma")
        self.assertIsNone(r["valor"])
        self.assertNotIn("PdfminerException", r["motivo"])

    def test_senha_errada_vira_senha_incorreta(self):
        r = ev.extrair_valor(self.caminho, senha="errada")
        self.assertEqual(r["motivo"], "senha incorreta")
        self.assertEqual(r["confianca"], "nenhuma")

    def test_senha_certa_abre_nos_dois_motores(self):
        r = ev.extrair_valor(self.caminho, senha=SENHA)
        self.assertNotIn(r["motivo"], (ev.MOTIVO_PROTEGIDO, ev.MOTIVO_SENHA_INCORRETA))
        self.assertNotIn("PdfminerException", r["motivo"])
        self.assertNotIn("protegido", r["motivo"])
        self.assertEqual(ev.texto_plumber(self.caminho, SENHA)[1], None)
        self.assertEqual(ev.texto_pypdf(self.caminho, SENHA)[1], None)

    def test_pdf_so_com_senha_de_permissao_continua_abrindo_sem_senha(self):
        caminho = os.path.join(self.raiz, "Fatura Light.pdf")
        pdf_so_permissao(caminho)
        r = ev.extrair_valor(caminho)
        self.assertNotIn(r["motivo"], (ev.MOTIVO_PROTEGIDO, ev.MOTIVO_SENHA_INCORRETA))

    def test_senha_para_casa_o_padrao_sem_acento_e_sem_caixa(self):
        senhas = [{"padrao": "light", "senha": "x"}, {"padrao": "CLÁRO", "senha": SENHA}]
        self.assertEqual(ev.senha_para(self.caminho, senhas), SENHA)
        self.assertIsNone(ev.senha_para(os.path.join(self.raiz, "Agua.pdf"), senhas))
        self.assertIsNone(ev.senha_para(self.caminho, None))
        self.assertIsNone(ev.senha_para(self.caminho, [{"padrao": "  ", "senha": "x"}]))

    def test_pedido_extrair_do_daemon_leva_as_senhas_pelo_stdin(self):
        pedido = {"id": 1, "op": "extrair", "raiz": self.raiz, "arquivo": self.caminho,
                  "senhas": [{"padrao": "claro", "senha": SENHA}]}
        saida = io.StringIO()
        ev.laco_daemon(io.StringIO(json.dumps(pedido) + "\n"), saida, log=io.StringIO())
        resposta = json.loads(saida.getvalue().splitlines()[1])
        entrada = resposta["resultado"]["fatura claro ago25.pdf"]
        self.assertNotIn(entrada["motivo"], (ev.MOTIVO_PROTEGIDO, ev.MOTIVO_SENHA_INCORRETA))
        self.assertNotIn(SENHA, saida.getvalue(), "a senha nunca volta na resposta")

    def test_varrer_reextrai_arquivo_em_cache_como_protegido_quando_chega_a_senha(self):
        pasta = os.path.join(self.raiz, "2025", "Contas", "AGO")
        os.makedirs(pasta)
        caminho = os.path.join(pasta, "Fatura Claro AGO25.pdf")
        pdf_cifrado(caminho)
        chave = ev.chave_relativa(self.raiz, caminho)
        cache = os.path.join(self.raiz, "cache.json")
        with open(cache, "w", encoding="utf-8") as f:
            json.dump({chave: {"tamanho": os.path.getsize(caminho), "schemaExtrator": ev.SCHEMA_EXTRATOR,
                               "motivo": ev.MOTIVO_PROTEGIDO, "confianca": "nenhuma"}}, f)

        sem_senha = ev.varrer(self.raiz, cache=cache)
        self.assertEqual(sem_senha[chave]["motivo"], ev.MOTIVO_PROTEGIDO)

        com_senha = ev.varrer(self.raiz, cache=cache, senhas=[{"padrao": "claro", "senha": SENHA}])
        self.assertNotEqual(com_senha[chave]["motivo"], ev.MOTIVO_PROTEGIDO)


SOBREPOSTAS = [{"padrao": "claro", "senha": "111"}, {"padrao": "claro movel", "senha": "222"}]


class PadroesSobrepostos(unittest.TestCase):
    """"claro" e "claro movel" casam o mesmo arquivo; o PDF e da Claro Movel."""

    def setUp(self):
        self._dir = tempfile.TemporaryDirectory()
        self.raiz = self._dir.name
        pasta = os.path.join(self.raiz, "2025", "Contas", "AGO")
        os.makedirs(pasta)
        self.caminho = os.path.join(pasta, "Fatura Claro Movel AGO25.pdf")
        pdf_cifrado(self.caminho, senha="222")

    def tearDown(self):
        self._dir.cleanup()

    def test_b10_extrair_abre_com_a_senha_do_padrao_mais_longo(self):
        r = ev.extrair_valor(self.caminho, ev.senha_para(self.caminho, SOBREPOSTAS))
        self.assertNotIn(r["motivo"], ev.MOTIVOS_SENHA)

    def test_b10_varrer_abre_com_a_senha_do_padrao_mais_longo(self):
        saida = ev.varrer(self.raiz, senhas=SOBREPOSTAS)
        chave = ev.chave_relativa(self.raiz, self.caminho)
        self.assertNotIn(saida[chave]["motivo"], ev.MOTIVOS_SENHA)

    def test_com_o_padrao_mais_longo_primeiro_ja_abre(self):
        senhas = list(reversed(SOBREPOSTAS))
        r = ev.extrair_valor(self.caminho, ev.senha_para(self.caminho, senhas))
        self.assertNotIn(r["motivo"], ev.MOTIVOS_SENHA)

    def test_senha_do_padrao_mais_longo_errada_cai_para_a_do_mais_curto(self):
        pdf_cifrado(self.caminho, senha="111")
        self.assertEqual(ev.senha_para(self.caminho, SOBREPOSTAS), "111")

    def test_nenhuma_candidata_abre_fica_a_do_mais_longo_e_senha_incorreta(self):
        erradas = [{"padrao": "claro", "senha": "000"}, {"padrao": "claro movel", "senha": "999"}]
        self.assertEqual(ev.senha_para(self.caminho, erradas), "999")
        r = ev.extrair_valor(self.caminho, ev.senha_para(self.caminho, erradas))
        self.assertEqual(r["motivo"], ev.MOTIVO_SENHA_INCORRETA)

    def test_arquivo_inexistente_fica_com_a_do_mais_longo(self):
        inexistente = os.path.join(self.raiz, "Fatura Claro Movel SET25.pdf")
        self.assertEqual(ev.senha_para(inexistente, SOBREPOSTAS), "222")

    def test_padroes_do_mesmo_tamanho_seguem_a_ordem_da_lista(self):
        inexistente = os.path.join(self.raiz, "Fatura Claro Movel SET25.pdf")
        empate = [{"padrao": "claro", "senha": "a"}, {"padrao": "movel", "senha": "b"}]
        self.assertEqual(ev.senha_para(inexistente, empate), "a")
        self.assertEqual(ev.senha_para(inexistente, list(reversed(empate))), "b")


class CifrasReais(unittest.TestCase):
    """As tres cifras que um banco pode usar; AES vem do `cryptography` que o pdfminer.six traz."""

    def setUp(self):
        self._dir = tempfile.TemporaryDirectory()
        self.raiz = self._dir.name

    def tearDown(self):
        self._dir.cleanup()

    def _pdf(self, algoritmo, senha=SENHA):
        caminho = os.path.join(self.raiz, f"Fatura {algoritmo}.pdf")
        pdf_cifrado(caminho, senha=senha, algoritmo=algoritmo)
        return caminho

    def test_sem_senha_certa_e_errada_em_cada_cifra(self):
        for algoritmo in ("RC4-128", "AES-128", "AES-256"):
            with self.subTest(algoritmo=algoritmo):
                caminho = self._pdf(algoritmo)
                self.assertEqual(ev.extrair_valor(caminho)["motivo"], ev.MOTIVO_PROTEGIDO)
                self.assertNotIn(ev.extrair_valor(caminho, senha=SENHA)["motivo"], ev.MOTIVOS_SENHA)
                self.assertEqual(ev.extrair_valor(caminho, senha="errada")["motivo"], ev.MOTIVO_SENHA_INCORRETA)

    def test_senha_com_acento_abre_so_com_o_acento(self):
        for algoritmo in ("RC4-128", "AES-256"):
            with self.subTest(algoritmo=algoritmo):
                caminho = self._pdf(algoritmo, senha="çé1234")
                self.assertNotIn(ev.extrair_valor(caminho, senha="çé1234")["motivo"], ev.MOTIVOS_SENHA)
                self.assertEqual(ev.extrair_valor(caminho, senha="ce1234")["motivo"], ev.MOTIVO_SENHA_INCORRETA)

    def test_cifrado_cortado_ao_meio_com_a_senha_certa_nao_levanta(self):
        caminho = self._pdf("AES-256")
        with open(caminho, "rb") as f:
            bruto = f.read()
        with open(caminho, "wb") as f:
            f.write(bruto[: len(bruto) // 2])
        r = ev.extrair_valor(caminho, senha=SENHA)
        self.assertEqual(r["confianca"], "nenhuma")
        self.assertIsNone(r["valor"])
        self.assertTrue(r["motivo"])


GOLDEN_PADROES = os.path.join(os.path.dirname(os.path.abspath(__file__)), "golden", "padroes_senha.json")


class PadroesGolden(unittest.TestCase):
    """Mesma tabela que o Rust le em `extracao/senhas.rs` (`padroes_golden`): os dois casam igual."""

    def test_padroes_golden(self):
        with open(GOLDEN_PADROES, encoding="utf-8") as f:
            casos = json.load(f)
        self.assertGreater(len(casos), 0)
        for caso in casos:
            with self.subTest(**caso):
                senha = ev.senha_para(caso["nome"], [{"padrao": caso["padrao"], "senha": "x"}])
                self.assertEqual(bool(senha), caso["casa"])


if __name__ == "__main__":
    unittest.main()
