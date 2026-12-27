"""Extracao de tabela de meses e valores de Comprovante de Rendimento Anual.

    python -m unittest discover -s src-tauri/resources/python -p "test_*.py" -v
"""

import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import extrator_valores as ev  # noqa: E402

COMPROVANTE_ANUAL_SINTETICO_COMPLETO = """EMPRESA FICTICIA EXEMPLO LTDA
CNPJ: 00.111.222/0001-33
COMPROVANTE DE RENDIMENTOS PAGOS E DE RETENCAO DE IMPOSTO DE RENDA
Ano-calendario: 2026
Exercicio: 2027
Nome do Beneficiario: PESSOA EXEMPLO
CPF: 000.111.222-33

QUADRO DE RENDIMENTOS LIQUIDOS MENSAIS
MES               RENDIMENTO BRUTO    DESCONTOS       VALOR LIQUIDO
Janeiro           R$ 8.500,00         R$ 2.400,00     R$ 6.100,00
Fevereiro         R$ 8.500,00         R$ 2.300,00     R$ 6.200,00
Marco             R$ 8.500,00         R$ 2.200,00     R$ 6.300,00
Abril             R$ 8.500,00         R$ 2.100,00     R$ 6.400,00
Maio              R$ 8.500,00         R$ 2.000,00     R$ 6.500,00
Junho             R$ 8.500,00         R$ 1.900,00     R$ 6.600,00
Julho             R$ 8.500,00         R$ 1.800,00     R$ 6.700,00
Agosto            R$ 8.500,00         R$ 1.700,00     R$ 6.800,00
Setembro          R$ 8.500,00         R$ 1.600,00     R$ 6.900,00
Outubro           R$ 8.500,00         R$ 1.500,00     R$ 7.000,00
Novembro          R$ 8.500,00         R$ 1.400,00     R$ 7.100,00
Dezembro          R$ 8.500,00         R$ 1.300,00     R$ 7.200,00

Total Anual: R$ 79.800,00
"""

COMPROVANTE_ANUAL_SINTETICO_PARCIAL = """EMPRESA MODELO S.A.
COMPROVANTE DE RENDIMENTOS 2026
Funcionario: PESSOA EXEMPLO

01 - Janeiro: R$ 6.100,00
02 - Fevereiro: R$ 6.200,00
03 - Marco: -
04 - Abril: R$ 6.400,00
05 - Maio:
06 - Junho: R$ 6.600,00
07 - Julho: R$ 6.700,00
08 - Agosto: R$ 6.800,00
09 - Setembro: R$ 6.900,00
10 - Outubro: R$ 7.000,00
11 - Novembro: R$ 7.100,00
12 - Dezembro: R$ 7.200,00
"""

COMPROVANTE_ANUAL_SEM_ANO = """EMPRESA FICTICIA EXEMPLO LTDA
COMPROVANTE DE RENDIMENTOS
Nome do Beneficiario: PESSOA EXEMPLO

Janeiro: R$ 6.100,00
Fevereiro: R$ 6.200,00
Marco: R$ 6.300,00
Abril: R$ 6.400,00
Maio: R$ 6.500,00
Junho: R$ 6.600,00
Julho: R$ 6.700,00
Agosto: R$ 6.800,00
Setembro: R$ 6.900,00
Outubro: R$ 7.000,00
Novembro: R$ 7.100,00
Dezembro: R$ 7.200,00
"""


COMPROVANTE_ANUAL_NUMERICO_COM_13 = """EMPRESA FICTICIA EXEMPLO LTDA
EXERCICIO 2026
Nome: PESSOA EXEMPLO

01    R$ 6.100,00
02    R$ 6.200,00
03    R$ 6.300,00
04    R$ 6.400,00
05    R$ 6.500,00
06    R$ 6.600,00
07    R$ 6.700,00
08    R$ 6.800,00
09    R$ 6.900,00
10    R$ 7.000,00
11    R$ 7.100,00
12    R$ 7.200,00
13o Salario: R$ 7.200,00
"""


class ProventosComprovanteAnual(unittest.TestCase):
    def test_constante_e_funcao_eh_comprovante_anual(self):
        self.assertEqual(ev.PASTA_COMPROVANTE_ANUAL, "comprovantes de rendimento anual")
        self.assertTrue(ev.eh_comprovante_anual(r"C:\Proventos\Comprovantes de Rendimento Anual\Informe_2026.pdf"))
        self.assertTrue(ev.eh_comprovante_anual("C:/proventos/comprovantes de rendimento anual/2026.pdf"))
        self.assertFalse(ev.eh_comprovante_anual(r"C:\Proventos\Contracheques de Pagamento\Holerite.pdf"))
        self.assertFalse(ev.eh_comprovante_anual(r"C:\Contas\OUT\Informe.pdf"))
        self.assertFalse(ev.eh_comprovante_anual(None))
        self.assertFalse(ev.eh_comprovante_anual(""))

    def test_tabela_completa_extrai_doze_meses(self):
        caminho = r"C:\Proventos\Comprovantes de Rendimento Anual\Informe_2026.pdf"
        res = ev.avaliar_comprovante_anual(caminho, COMPROVANTE_ANUAL_SINTETICO_COMPLETO)
        self.assertEqual(len(res), 12)
        meses_esperados = [f"{i:02d}" for i in range(1, 13)]
        valores_esperados = [
            610000, 620000, 630000, 640000,
            650000, 660000, 670000, 680000,
            690000, 700000, 710000, 720000,
        ]
        for item, mes, valor in zip(res, meses_esperados, valores_esperados):
            self.assertEqual(item["mesReferencia"], mes)
            self.assertEqual(item["anoReferencia"], "2026")
            self.assertEqual(item["liquidoCentavos"], valor)

    def test_tabela_parcial_so_devolve_meses_completos(self):
        caminho = "C:/proventos/comprovantes de rendimento anual/2026.pdf"
        res = ev.avaliar_comprovante_anual(caminho, COMPROVANTE_ANUAL_SINTETICO_PARCIAL)
        # Meses 03 e 05 sem valor legivel nao devem entrar
        self.assertEqual(len(res), 10)
        meses_presentes = [item["mesReferencia"] for item in res]
        self.assertNotIn("03", meses_presentes)
        self.assertNotIn("05", meses_presentes)
        self.assertIn("01", meses_presentes)
        self.assertIn("02", meses_presentes)
        self.assertIn("04", meses_presentes)
        self.assertIn("12", meses_presentes)
        for item in res:
            self.assertEqual(item["anoReferencia"], "2026")
            self.assertGreater(item["liquidoCentavos"], 0)

    def test_fora_da_subpasta_devolve_lista_vazia(self):
        caminho = r"C:\Proventos\Caixa de entrada\Informe_2026.pdf"
        res = ev.avaliar_comprovante_anual(caminho, COMPROVANTE_ANUAL_SINTETICO_COMPLETO)
        self.assertEqual(res, [])

    def test_documento_sem_ano_no_cabecalho_devolve_lista_vazia(self):
        caminho = r"C:\Proventos\Comprovantes de Rendimento Anual\Informe.pdf"
        res = ev.avaliar_comprovante_anual(caminho, COMPROVANTE_ANUAL_SEM_ANO)
        self.assertEqual(res, [])

    def test_texto_vazio_ou_nulo_devolve_lista_vazia(self):
        caminho = r"C:\Proventos\Comprovantes de Rendimento Anual\Informe_2026.pdf"
        self.assertEqual(ev.avaliar_comprovante_anual(caminho, ""), [])
        self.assertEqual(ev.avaliar_comprovante_anual(caminho, None), [])

    def test_tabela_numerica_e_ignora_decimo_terceiro(self):
        caminho = r"C:\Proventos\Comprovantes de Rendimento Anual\Informe_2026.pdf"
        res = ev.avaliar_comprovante_anual(caminho, COMPROVANTE_ANUAL_NUMERICO_COM_13)
        self.assertEqual(len(res), 12)
        meses = [item["mesReferencia"] for item in res]
        self.assertEqual(meses, [f"{i:02d}" for i in range(1, 13)])
        self.assertNotIn("13", meses)
        for item in res:
            self.assertEqual(item["anoReferencia"], "2026")

    def test_campos_de_prazo_traz_meses_do_informe(self):
        caminho = r"C:\Proventos\Comprovantes de Rendimento Anual\Informe_2026.pdf"
        prazo = ev.campos_de_prazo(caminho, [COMPROVANTE_ANUAL_SINTETICO_COMPLETO], None, None)
        meses = prazo["mesesDoInforme"]
        self.assertEqual(len(meses), 12)
        self.assertEqual(meses[0], {"mesReferencia": "01", "anoReferencia": "2026", "liquidoCentavos": 610000})
        self.assertEqual(meses[11]["liquidoCentavos"], 720000)
        # informe nao e contracheque de pagamento nem comprovante de conta: sem vencimento e sem liquido unico
        self.assertIsNone(prazo["vencimento"])
        self.assertIsNone(prazo["liquidoCentavos"])
        self.assertIsNone(prazo["mesReferencia"])

    def test_campos_de_prazo_usa_o_texto_que_leu_meses(self):
        caminho = r"C:\Proventos\Comprovantes de Rendimento Anual\Informe_2026.pdf"
        prazo = ev.campos_de_prazo(caminho, ["", COMPROVANTE_ANUAL_SINTETICO_PARCIAL], None, None)
        self.assertEqual(len(prazo["mesesDoInforme"]), 10)

    def test_informe_sem_leitura_de_meses_devolve_lista_vazia_nao_none(self):
        caminho = r"C:\Proventos\Comprovantes de Rendimento Anual\Informe.pdf"
        prazo = ev.campos_de_prazo(caminho, [COMPROVANTE_ANUAL_SEM_ANO], None, None)
        self.assertEqual(prazo["mesesDoInforme"], [])

    def test_outros_arquivos_nao_tem_meses_do_informe(self):
        for caminho in (r"C:\Docs\Contracheques de Pagamento\Holerite.pdf",
                        r"C:\Contas\OUT\Luz.pdf",
                        r"C:\Contas\Caixa de entrada\recibo.pdf"):
            prazo = ev.campos_de_prazo(caminho, ["texto qualquer"], None, None)
            self.assertIsNone(prazo["mesesDoInforme"], caminho)
        self.assertIsNone(ev.sem_leitura("x")["mesesDoInforme"])

    def test_schema_sobe_para_reler_informes_ja_em_cache(self):
        self.assertGreaterEqual(ev.SCHEMA_EXTRATOR, 11)

    def test_avaliar_comprovante_anual_em_pasta_por_ano(self):
        caminho = r"C:\Raiz\2026\Contracheques de Pagamento e Comprovante de Rendimento Anual\Informe_2026.pdf"
        res = ev.avaliar_comprovante_anual(caminho, COMPROVANTE_ANUAL_SINTETICO_COMPLETO)
        self.assertEqual(len(res), 12)

    def test_campos_de_prazo_em_pasta_por_ano_com_informe(self):
        caminho = r"C:\Raiz\2026\Contracheques de Pagamento e Comprovante de Rendimento Anual\Informe_2026.pdf"
        prazo = ev.campos_de_prazo(caminho, [COMPROVANTE_ANUAL_SINTETICO_COMPLETO], None, None)
        self.assertIsNotNone(prazo["mesesDoInforme"])
        self.assertEqual(len(prazo["mesesDoInforme"]), 12)
        self.assertIsNone(prazo["liquidoCentavos"])
        self.assertIsNone(prazo["mesReferencia"])
        self.assertIsNone(prazo["anoReferencia"])

    def test_caminho_brisa_com_texto_de_informe_devolve_none(self):
        caminho = r"C:\Raiz\2025\Locações\Locação Exemplo\Documentação\Contracheques de Pagamento\Informe_2025.pdf"
        prazo = ev.campos_de_prazo(caminho, [COMPROVANTE_ANUAL_SINTETICO_COMPLETO], None, None)
        self.assertIsNone(prazo["mesesDoInforme"])
        self.assertIsNone(prazo["liquidoCentavos"])

    def test_cc_na_pasta_combinada_com_exercicio_e_rubricas_mm_aaaa_nao_falsifica_informe(self):
        caminho = r"C:\Raiz\2026\Contracheques de Pagamento e Comprovante de Rendimento Anual\cc1234567-012026.pdf"
        texto_cc = (
            "EMPRESA EXEMPLO LTDA\n"
            "DEPARTAMENTO PESSOAL\n"
            "CONTRACHEQUE\n"
            "Exercício: 2026\n"
            "Mês de Pagamento: Janeiro / 2026\n"
            "SALARIO BASE 9.000,00 100\n"
            "COPARTICIPACAO SAUDE 50,00 01/2026\n"
            "EMPRESTIMO CONSIGNADO 100,00 09/2028\n"
            "Totais em R$ 9.000,00 2.000,00 Total líquido 7.000,00\n"
        )
        prazo = ev.campos_de_prazo(caminho, [texto_cc], 7000.0, None)
        self.assertIsNone(prazo["mesesDoInforme"])
        self.assertEqual(prazo["liquidoCentavos"], 700000)
        self.assertEqual(prazo["mesReferencia"], "02")
        self.assertEqual(prazo["anoReferencia"], "2026")


if __name__ == "__main__":
    unittest.main()
