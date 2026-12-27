"""Extracao de liquido e mes/ano de holerite mensal (Contracheques de Pagamento).

    python -m unittest discover -s src-tauri/resources/python -p "test_*.py" -v
"""

import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import extrator_valores as ev  # noqa: E402

HOLERITE_SINTETICO_PADRAO = """EMPRESA FICTICIA EXEMPLO LTDA
CNPJ: 00.111.222/0001-33
CONTRACHEQUE DE PAGAMENTO
Mês de Referência: 05/2026
Nome: PESSOA EXEMPLO
Cargo: Especialista em Sistemas
ID do funcionário: 12345

Vencimentos:
001 Salário Base          R$ 8.500,00
005 Adicional Noturno     R$   500,00
Total Vencimentos:        R$ 9.000,00

Descontos:
101 Previdência Oficial   R$ 1.000,00
102 Imposto de Renda      R$ 1.000,00
Total Descontos:          R$ 2.000,00

Valor Líquido: R$ 7.000,00
"""

HOLERITE_SINTETICO_VARIANTE = """EMPRESA MODELO S.A.
DEMONSTRATIVO DE PAGAMENTO MENSAL
Referente a: Maio/2026
Funcionário: PESSOA EXEMPLO

Total de Proventos: 7.200,00
Total de Descontos: 1.500,00
Líquido a Receber: 5.700,00
"""

HOLERITE_SINTETICO_MES_EXTENSO = """RECIBO DE PAGAMENTO DE SALARIO
Referencia: Maio de 2026
Colaborador: PESSOA EXEMPLO
Total Líquido:
R$ 4.321,00
"""

FATURA_ENERGIA = """CONCESSIONARIA DE ENERGIA S.A.
Fatura de Energia Eletrica
Vencimento: 10/05/2026
Total a pagar: R$ 150,00
"""

HOLERITE_SEM_LIQUIDO = """EMPRESA FICTICIA EXEMPLO LTDA
CONTRACHEQUE DE PAGAMENTO
Mês de Referência: 05/2026
Nome: PESSOA EXEMPLO
Total Vencimentos: R$ 5.000,00
"""

# Layout sintetico do contracheque (valores inventados): o mes vem na linha
# abaixo de "Mês de Pagamento", com espaco dos dois lados da barra.
CONTRACHEQUE_EXEMPLO = """DEPARTAMENTO PESSOAL Mês de Pagamento
Março / 2026
Este documento foi impresso às 15:33:35, no dia 22/10/2026 pelo usuário 1234567.
SALARIO BASE 5.000,00 100
COPARTICIPACAO SAUDE 50,00 01/2026
EMPRESTIMO CONSIGNADO 100,00 09/2028
Totais em R$ 9.000,00 2.000,00 Total líquido 7.000,00
"""

HOLERITE_SEM_MES_ANO = """EMPRESA FICTICIA EXEMPLO LTDA
CONTRACHEQUE DE PAGAMENTO
Nome: PESSOA EXEMPLO
Valor Líquido: R$ 4.500,00
"""

CONTRACHEQUE_EMPREGADOR_COLUNAS = """DEPARTAMENTO PESSOAL FOLHA-EX Mês de Pagamento - Novembro / 2026
SALARIO BASE 10.000,00
AD NATALINO 5.000,00
INSS - 1.500,00
PLANO DE SAUDE - 400,00
IMP RENDA - 1.800,00
IMP RENDA 13 - 800,00
TOTAIS EM R$
TOTAL PAGAMENTO TOTAL DESCONTO TOTAL LÍQUIDO
R$ 15.000,00 R$ 4.500,00 R$ 10.500,00
"""

CONTRACHEQUE_EMPREGADOR_EMPILHADO = """DEPARTAMENTO PESSOAL FOLHA-EX Mês de Pagamento - Novembro / 2026
SALARIO BASE 10.000,00
AD NATALINO 5.000,00
INSS - 1.500,00
PLANO DE SAUDE - 400,00
IMP RENDA - 1.800,00
IMP RENDA 13 - 800,00
TOTAL PAGAMENTO
R$ 15.000,00
TOTAL DESCONTO
R$ 4.500,00
TOTAL LÍQUIDO
R$ 10.500,00
"""


class ProventosHolerite(unittest.TestCase):
    def test_schema_e_pelo_menos_10(self):
        self.assertGreaterEqual(ev.SCHEMA_EXTRATOR, 10)

    def test_eh_holerite_detecta_subpasta_contracheques_de_pagamento(self):
        self.assertTrue(ev.eh_holerite(r"C:\Proventos\Contracheques de Pagamento\Holerite.pdf"))
        self.assertTrue(ev.eh_holerite("C:/proventos/contracheques de pagamento/2026-05.pdf"))
        self.assertFalse(ev.eh_holerite(r"C:\Contas\OUT\Holerite.pdf"))
        self.assertFalse(ev.eh_holerite(None))
        self.assertFalse(ev.eh_holerite(""))

    def test_holerite_padrao_extrai_tres_campos(self):
        caminho = r"C:\Proventos\Contracheques de Pagamento\Holerite_2026_05.pdf"
        res = ev.avaliar_holerite(caminho, HOLERITE_SINTETICO_PADRAO)
        self.assertEqual(res["liquidoCentavos"], 700000)
        self.assertEqual(res["mesReferencia"], "05")
        self.assertEqual(res["anoReferencia"], "2026")

    def test_holerite_variante_com_liquido_a_receber_e_mes_barra_ano(self):
        caminho = "C:/Docs/contracheques de pagamento/05-2026.pdf"
        res = ev.avaliar_holerite(caminho, HOLERITE_SINTETICO_VARIANTE)
        self.assertEqual(res["liquidoCentavos"], 570000)
        self.assertEqual(res["mesReferencia"], "05")
        self.assertEqual(res["anoReferencia"], "2026")

    def test_holerite_com_mes_por_extenso(self):
        caminho = r"C:\Docs\Contracheques de Pagamento\holerite.pdf"
        res = ev.avaliar_holerite(caminho, HOLERITE_SINTETICO_MES_EXTENSO)
        self.assertEqual(res["liquidoCentavos"], 432100)
        self.assertEqual(res["mesReferencia"], "05")
        self.assertEqual(res["anoReferencia"], "2026")

    def test_fora_da_subpasta_contracheques_de_pagamento_devolve_none(self):
        caminho = r"C:\Docs\Caixa de entrada\Holerite.pdf"
        res = ev.avaliar_holerite(caminho, HOLERITE_SINTETICO_PADRAO)
        self.assertIsNone(res["liquidoCentavos"])
        self.assertIsNone(res["mesReferencia"])
        self.assertIsNone(res["anoReferencia"])

    def test_texto_sem_rotulo_de_holerite_devolve_none(self):
        caminho = r"C:\Docs\Contracheques de Pagamento\Fatura.pdf"
        res = ev.avaliar_holerite(caminho, FATURA_ENERGIA)
        self.assertIsNone(res["liquidoCentavos"])
        self.assertIsNone(res["mesReferencia"])
        self.assertIsNone(res["anoReferencia"])

    def test_texto_vazio_ou_nulo_devolve_none(self):
        caminho = r"C:\Docs\Contracheques de Pagamento\arquivo.pdf"
        res1 = ev.avaliar_holerite(caminho, "")
        self.assertIsNone(res1["liquidoCentavos"])
        self.assertIsNone(res1["mesReferencia"])
        self.assertIsNone(res1["anoReferencia"])
        res2 = ev.avaliar_holerite(caminho, None)
        self.assertIsNone(res2["liquidoCentavos"])
        self.assertIsNone(res2["mesReferencia"])
        self.assertIsNone(res2["anoReferencia"])

    def test_sem_liquido_devolve_none_no_liquido(self):
        caminho = r"C:\Docs\Contracheques de Pagamento\arquivo.pdf"
        res = ev.avaliar_holerite(caminho, HOLERITE_SEM_LIQUIDO)
        self.assertIsNone(res["liquidoCentavos"])
        self.assertEqual(res["mesReferencia"], "05")
        self.assertEqual(res["anoReferencia"], "2026")

    def test_contracheque_departamento_pessoal_le_mes_de_pagamento_com_barra_espacada(self):
        # Nome sem MMAAAA: prova que o mes vem do texto, nao da reserva pelo nome.
        # Contracheque emitido em marco cai no mes de pagamento seguinte (abril).
        caminho = r"C:\Casa\2026\Contracheques de Pagamento e Comprovante de Rendimento Anual\contracheque.pdf"
        res = ev.avaliar_holerite(caminho, CONTRACHEQUE_EXEMPLO)
        self.assertEqual(res["liquidoCentavos"], 700000)
        self.assertEqual((res["mesReferencia"], res["anoReferencia"]), ("04", "2026"))

    def test_referencia_cai_no_nome_cc_mmaaaa_quando_o_texto_nao_traz(self):
        caminho = r"C:\Casa\2025\Contracheques de Pagamento e Comprovantes de Rendimento Anual\cc1234567-112025.pdf"
        res = ev.avaliar_holerite(caminho, HOLERITE_SEM_MES_ANO)
        self.assertEqual((res["mesReferencia"], res["anoReferencia"]), ("12", "2025"))

    def test_nome_fora_do_padrao_cc_nao_inventa_referencia(self):
        for nome in ("cc1234567-132025.pdf", "extrato-112025.pdf", "cc1234567-112025-copia.pdf"):
            res = ev.avaliar_holerite(r"C:\Casa\2025\Contracheques de Pagamento\\" + nome, HOLERITE_SEM_MES_ANO)
            self.assertIsNone(res["mesReferencia"], nome)

    def test_sem_mes_ano_devolve_none_na_referencia(self):
        caminho = r"C:\Docs\Contracheques de Pagamento\arquivo.pdf"
        res = ev.avaliar_holerite(caminho, HOLERITE_SEM_MES_ANO)
        self.assertEqual(res["liquidoCentavos"], 450000)
        self.assertIsNone(res["mesReferencia"])
        self.assertIsNone(res["anoReferencia"])


    def test_holerite_padrao_extrai_totais_e_rubricas(self):
        caminho = r"C:\Proventos\Contracheques de Pagamento\Holerite_2026_05.pdf"
        res = ev.avaliar_holerite(caminho, HOLERITE_SINTETICO_PADRAO)
        self.assertEqual(res["brutoCentavos"], 900000)
        self.assertEqual(res["descontosCentavos"], 200000)
        self.assertEqual(res["liquidoCentavos"], 700000)
        self.assertEqual(res["previdenciaCentavos"], 100000)
        self.assertEqual(res["impostoCentavos"], 100000)
        self.assertEqual(res["saudeCentavos"], 0)
        self.assertEqual(res["emprestimoCentavos"], 0)
        self.assertEqual(len(res["rubricas"]), 2)

    def test_holerite_variante_extrai_totais(self):
        caminho = "C:/Docs/contracheques de pagamento/05-2026.pdf"
        res = ev.avaliar_holerite(caminho, HOLERITE_SINTETICO_VARIANTE)
        self.assertEqual(res["brutoCentavos"], 720000)
        self.assertEqual(res["descontosCentavos"], 150000)
        self.assertEqual(res["liquidoCentavos"], 570000)

    def test_contracheque_departamento_pessoal_extrai_totais_e_descontos_especificos(self):
        caminho = r"C:\Casa\2026\Contracheques de Pagamento e Comprovante de Rendimento Anual\contracheque.pdf"
        res = ev.avaliar_holerite(caminho, CONTRACHEQUE_EXEMPLO)
        self.assertEqual(res["brutoCentavos"], 900000)
        self.assertEqual(res["descontosCentavos"], 200000)
        self.assertEqual(res["liquidoCentavos"], 700000)
        self.assertEqual(res["saudeCentavos"], 5000)
        self.assertEqual(res["emprestimoCentavos"], 10000)
        self.assertEqual(len(res["rubricas"]), 2)

    def test_campos_de_prazo_traz_decomposicao_de_holerite(self):
        caminho = r"C:\Docs\Contracheques de Pagamento\Holerite.pdf"
        prazo = ev.campos_de_prazo(caminho, [HOLERITE_SINTETICO_PADRAO], None, None)
        self.assertEqual(prazo["brutoCentavos"], 900000)
        self.assertEqual(prazo["descontosCentavos"], 200000)
        self.assertEqual(prazo["previdenciaCentavos"], 100000)
        self.assertEqual(prazo["impostoCentavos"], 100000)

    def test_campos_de_prazo_traz_campos_de_holerite(self):
        caminho = r"C:\Docs\Contracheques de Pagamento\Holerite.pdf"
        prazo = ev.campos_de_prazo(caminho, [HOLERITE_SINTETICO_PADRAO], None, None)
        self.assertEqual(prazo["liquidoCentavos"], 700000)
        self.assertEqual(prazo["mesReferencia"], "05")
        self.assertEqual(prazo["anoReferencia"], "2026")
        self.assertIsNone(prazo["vencimento"])
        self.assertIsNone(prazo["dataPagamento"])

    def test_eh_pasta_de_renda_por_ano(self):
        self.assertTrue(ev.eh_pasta_de_renda_por_ano(
            r"C:/Raiz/2026/Contracheques de Pagamento e Comprovante de Rendimento Anual/x.pdf"
        ))
        self.assertTrue(ev.eh_pasta_de_renda_por_ano(
            r"C:\Raiz\2026\Contracheques de Pagamento e Comprovante de Rendimento Anual\x.pdf"
        ))
        self.assertTrue(ev.eh_pasta_de_renda_por_ano(
            "2023/Comprovante de Rendimento Anual/informe.pdf"
        ))
        # Nao passa: diretorio acima nao e 4 digitos
        self.assertFalse(ev.eh_pasta_de_renda_por_ano(
            r"C:/Raiz/2025/Locações/Locação Exemplo/Documentação/Contracheques de Pagamento/x.pdf"
        ))
        # Nao passa: nome da pasta nao comeca com contracheque ou comprovante
        self.assertFalse(ev.eh_pasta_de_renda_por_ano(
            r"C:/Raiz/2026/Outros/x.pdf"
        ))
        # Nao passa: pasta antiga Proventos (acima nao e ano)
        self.assertFalse(ev.eh_pasta_de_renda_por_ano(
            r"Proventos/Contracheques de Pagamento/x.pdf"
        ))
        self.assertFalse(ev.eh_pasta_de_renda_por_ano(
            r"C:\Proventos\Contracheques de Pagamento\x.pdf"
        ))
        # Pasta de ano com nome parecido, mas que nao e de renda
        self.assertFalse(ev.eh_pasta_de_renda_por_ano(
            r"C:/Raiz/2026/Comprovantes de Despesas Medicas/x.pdf"
        ))
        self.assertFalse(ev.eh_pasta_de_renda_por_ano(
            r"C:/Raiz/2025/__EXC_CONTRACHEQUES_PASSAGEM__/x.pdf"
        ))
        # Vazios
        self.assertFalse(ev.eh_pasta_de_renda_por_ano(None))
        self.assertFalse(ev.eh_pasta_de_renda_por_ano(""))

    def test_eh_holerite_aceita_pasta_de_renda_por_ano(self):
        self.assertTrue(ev.eh_holerite(
            r"C:\Raiz\2026\Contracheques de Pagamento e Comprovante de Rendimento Anual\Holerite.pdf"
        ))

    def test_campos_de_prazo_em_pasta_por_ano_com_contracheque(self):
        caminho = r"C:\Raiz\2026\Contracheques de Pagamento e Comprovante de Rendimento Anual\Holerite.pdf"
        prazo = ev.campos_de_prazo(caminho, [HOLERITE_SINTETICO_PADRAO], None, None)
        self.assertEqual(prazo["liquidoCentavos"], 700000)
        self.assertEqual(prazo["mesReferencia"], "05")
        self.assertEqual(prazo["anoReferencia"], "2026")
        self.assertIsNone(prazo["mesesDoInforme"])

    def test_pasta_por_ano_com_texto_sem_cabecalho_nem_liquido_cai_em_contracheque_sem_valor(self):
        caminho = r"C:\Raiz\2026\Contracheques de Pagamento e Comprovante de Rendimento Anual\arquivo.pdf"
        prazo = ev.campos_de_prazo(caminho, ["texto qualquer"], None, None)
        self.assertIsNone(prazo["liquidoCentavos"])
        self.assertIsNone(prazo["mesesDoInforme"])
        self.assertIsNone(prazo["mesReferencia"])
        self.assertIsNone(prazo["anoReferencia"])

    def test_linha_de_base_de_calculo_nao_conta_como_desconto(self):
        texto = "BASE CALC IMP RENDA 8.000,00\nIMP RENDA 1.200,00"
        r = ev.avaliar_decomposicao_descontos(texto)
        self.assertEqual(r["impostoCentavos"], 120000)
        self.assertFalse(any("BASE" in rubrica["nome"] for rubrica in r["rubricas"]))

    def test_contracheque_empregador_colunas_extrai_liquido_bruto_descontos_e_mes(self):
        caminho = r"C:\Casa\2026\Contracheques de Pagamento\contracheque_empregador.pdf"
        res = ev.avaliar_holerite(caminho, CONTRACHEQUE_EMPREGADOR_COLUNAS)
        self.assertEqual(res["liquidoCentavos"], 1050000)
        self.assertNotEqual(res["liquidoCentavos"], 1500000)
        self.assertEqual(res["brutoCentavos"], 1500000)
        self.assertEqual(res["descontosCentavos"], 450000)
        self.assertEqual(res["mesReferencia"], "12")
        self.assertEqual(res["anoReferencia"], "2026")
        self.assertEqual(res["previdenciaCentavos"], 150000)
        self.assertEqual(res["saudeCentavos"], 40000)
        self.assertEqual(res["impostoCentavos"], 260000)

    def test_contracheque_empregador_empilhado_pypdf_extrai_liquido_bruto_e_descontos(self):
        caminho = r"C:\Casa\2026\Contracheques de Pagamento\contracheque_empregador_pypdf.pdf"
        res = ev.avaliar_holerite(caminho, CONTRACHEQUE_EMPREGADOR_EMPILHADO)
        self.assertEqual(res["liquidoCentavos"], 1050000)
        self.assertEqual(res["brutoCentavos"], 1500000)
        self.assertEqual(res["descontosCentavos"], 450000)
        self.assertEqual(res["mesReferencia"], "12")
        self.assertEqual(res["anoReferencia"], "2026")

    def test_contracheque_referencia_com_travessao_e_espacos_na_barra(self):
        self.assertEqual(ev.avaliar_referencia_holerite("Mês de Pagamento \u2013 11 / 2026"), ("11", "2026"))

    def test_liquido_zero_devolve_none(self):
        self.assertIsNone(
            ev.avaliar_liquido_holerite(
                "TOTAL PAGAMENTO TOTAL DESCONTO TOTAL LÍQUIDO\nR$ 1.000,00 R$ 1.000,00 R$ 0,00"
            )
        )
        self.assertIsNone(ev.avaliar_liquido_holerite("Total líquido R$ 0,00"))

    def test_contracheque_empregador_dezembro_vira_janeiro_do_ano_seguinte(self):
        texto_dez = (
            "EMPRESA EXEMPLO LTDA\nContracheque de Pagamento\n"
            "Mês de Pagamento - Dezembro / 2025\n"
            "TOTAL LÍQUIDO: R$ 8.000,00\n"
        )
        res_texto = ev.avaliar_holerite(r"C:\Casa\2025\Contracheques de Pagamento\contracheque.pdf", texto_dez)
        self.assertEqual((res_texto["mesReferencia"], res_texto["anoReferencia"]), ("01", "2026"))

        res_nome = ev.avaliar_holerite(
            r"C:\Casa\2024\Contracheques de Pagamento\cc1234567-122024.pdf",
            HOLERITE_SEM_MES_ANO,
        )
        self.assertEqual((res_nome["mesReferencia"], res_nome["anoReferencia"]), ("01", "2025"))

    def test_contracheque_empregador_outubro_e_novembro_viram_novembro_e_dezembro(self):
        texto_out = (
            "EMPRESA EXEMPLO LTDA\nContracheque de Pagamento\n"
            "Mês de Pagamento - Outubro / 2026\n"
            "TOTAL LÍQUIDO: R$ 8.000,00\n"
        )
        res_out = ev.avaliar_holerite(r"C:\Casa\2026\Contracheques de Pagamento\cc1234567-102026.pdf", texto_out)
        self.assertEqual((res_out["mesReferencia"], res_out["anoReferencia"]), ("11", "2026"))

        res_nov = ev.avaliar_holerite(
            r"C:\Casa\2026\Contracheques de Pagamento\cc1234567-112026.pdf",
            CONTRACHEQUE_EMPREGADOR_COLUNAS,
        )
        self.assertEqual((res_nov["mesReferencia"], res_nov["anoReferencia"]), ("12", "2026"))

    def test_holerite_generico_nao_orgao_mantem_mes_de_referencia(self):
        caminho = r"C:\Proventos\Contracheques de Pagamento\Holerite_2026_05.pdf"
        res = ev.avaliar_holerite(caminho, HOLERITE_SINTETICO_PADRAO)
        self.assertEqual((res["mesReferencia"], res["anoReferencia"]), ("05", "2026"))


class CategoriaDeRubrica(unittest.TestCase):
    """Rubrica de provento não pode cair numa categoria de desconto só por conter um pedaço do nome."""

    def test_provento_com_pedaco_de_palavra_nao_vira_desconto(self):
        for nome in ("ADICIONAL NOTURNO", "HORA EXTRA", "COMISSAO",
                     "AUXILIO TRANSPORTE", "VALE ALIMENTACAO", "EMPREGADOR"):
            with self.subTest(nome=nome):
                self.assertIsNone(ev.categorizar_rubrica(nome))

    def test_desconto_de_verdade_continua_categorizado(self):
        casos = {
            "PLANO DE SAUDE": "saude", "AUXILIO SAUDE": "saude",
            "EMPRESTIMO BANCO EXEMPLO": "emprestimo", "EMP BANCO": "emprestimo", "DESC CONSIGNADO": "emprestimo",
            "INSS": "previdencia", "PREVIDENCIA COMPL": "previdencia", "PREVIDENCIA": "previdencia",
            "IMP RENDA RET FONTE": "imposto", "IRRF": "imposto",
        }
        for nome, categoria in casos.items():
            with self.subTest(nome=nome):
                self.assertEqual(ev.categorizar_rubrica(nome), categoria)

    def test_soma_do_empréstimo_ignora_o_provento_de_tempo_de_servico(self):
        texto = "ADICIONAL NOTURNO 1.500,00\nEMPRESTIMO BANCO EXEMPLO 300,00\nPLANO DE SAUDE 200,00"
        r = ev.avaliar_decomposicao_descontos(texto)
        self.assertEqual(r["emprestimoCentavos"], 30000)
        self.assertEqual(r["saudeCentavos"], 20000)
        self.assertEqual([x["nome"] for x in r["rubricas"]], ["EMPRESTIMO BANCO EXEMPLO", "PLANO DE SAUDE"])

    def test_decomposicao_ignora_percentual_apos_valor_da_rubrica(self):
        texto = "EMPRESTIMO CONSIGNADO 1.200,00 15,00%\nIMP RENDA 300,00 7,50 %"
        r = ev.avaliar_decomposicao_descontos(texto)
        self.assertEqual(r["emprestimoCentavos"], 120000)
        self.assertEqual(r["impostoCentavos"], 30000)


class AjusteHoleriteEmOcrEWord(unittest.TestCase):
    def test_ocr_imagem_de_holerite_aplica_liquido_e_mantem_confianca_baixa(self):
        import tempfile
        from unittest import mock

        texto_ocr = (
            "CONTRACHEQUE DE PAGAMENTO\n"
            "Mês de Referência: 05/2026\n"
            "SALARIO BASE 9.000,00\n"
            "Total Vencimentos: R$ 9.000,00\n"
            "Total Descontos: R$ 2.000,00\n"
            "Valor Líquido: R$ 7.000,00\n"
        )
        with tempfile.TemporaryDirectory() as tmp:
            pasta = os.path.join(tmp, "2026", "Contracheques de Pagamento")
            os.makedirs(pasta)
            arq = os.path.join(pasta, "holerite.png")
            with open(arq, "wb") as f:
                f.write(b"fake")

            fake_img = mock.MagicMock()
            fake_img.mode = "RGB"
            fake_ctx = mock.MagicMock()
            fake_ctx.__enter__.return_value = fake_img
            fake_ctx.__exit__.return_value = False

            with mock.patch.object(ev, "TEM_PYTESSERACT", True), \
                 mock.patch.object(ev, "resolver_tesseract", return_value="tesseract"), \
                 mock.patch.object(ev, "resolver_tessdata", return_value=None), \
                 mock.patch.object(ev, "Image") as mock_image, \
                 mock.patch.object(ev, "pytesseract") as mock_pt:
                mock_image.open.return_value = fake_ctx
                mock_pt.image_to_string.return_value = texto_ocr
                res = ev.extrair_valor_imagem(arq)

        self.assertEqual(res["liquidoCentavos"], 700000)
        self.assertEqual(res["valor"], 7000.0)
        self.assertEqual(res["confianca"], "baixa")

    def test_ocr_pdf_de_holerite_aplica_liquido_e_mantem_confianca_baixa(self):
        import tempfile
        from unittest import mock

        texto_ocr = (
            "CONTRACHEQUE DE PAGAMENTO\n"
            "Mês de Referência: 05/2026\n"
            "SALARIO BASE 9.000,00\n"
            "Total Vencimentos: R$ 9.000,00\n"
            "Valor Líquido: R$ 7.000,00\n"
        )
        with tempfile.TemporaryDirectory() as tmp:
            pasta = os.path.join(tmp, "2026", "Contracheques de Pagamento")
            os.makedirs(pasta)
            arq = os.path.join(pasta, "holerite_scan.pdf")
            with open(arq, "wb") as f:
                f.write(b"%PDF-1.4\n")

            with mock.patch.object(ev, "verificar_protecao", return_value=None), \
                 mock.patch.object(ev, "texto_plumber", return_value=("", None)), \
                 mock.patch.object(ev, "texto_pypdf", return_value=("", None)), \
                 mock.patch.object(ev, "extrair_texto_ocr_pdf", return_value=(texto_ocr, None)):
                res = ev.extrair_valor(arq)

        self.assertEqual(res["liquidoCentavos"], 700000)
        self.assertEqual(res["valor"], 7000.0)
        self.assertEqual(res["confianca"], "baixa")

    def test_word_docx_de_holerite_aplica_liquido(self):
        import tempfile
        import zipfile

        doc_xml = (
            '<?xml version="1.0" encoding="UTF-8"?>'
            '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
            '<w:body>'
            '<w:p><w:r><w:t>CONTRACHEQUE DE PAGAMENTO</w:t></w:r></w:p>'
            '<w:p><w:r><w:t>Mês de Referência: 05/2026</w:t></w:r></w:p>'
            '<w:p><w:r><w:t>Total Vencimentos: R$ 9.000,00</w:t></w:r></w:p>'
            '<w:p><w:r><w:t>Valor Líquido: R$ 7.000,00</w:t></w:r></w:p>'
            '</w:body></w:document>'
        )
        with tempfile.TemporaryDirectory() as tmp:
            pasta = os.path.join(tmp, "2026", "Contracheques de Pagamento")
            os.makedirs(pasta)
            arq = os.path.join(pasta, "holerite.docx")
            with zipfile.ZipFile(arq, "w") as z:
                z.writestr("word/document.xml", doc_xml)

            res = ev.extrair_valor(arq)

        self.assertEqual(res["liquidoCentavos"], 700000)
        self.assertEqual(res["valor"], 7000.0)
        self.assertEqual(res["confianca"], "alta")


if __name__ == "__main__":
    unittest.main()
