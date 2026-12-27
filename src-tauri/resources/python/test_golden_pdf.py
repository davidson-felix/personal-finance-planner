"""Golden sintetico de PDF para o extrator_valores.

Gera PDFs em memoria usando apenas a biblioteca padrao do Python
(uma pagina A4, Helvetica com WinAnsiEncoding, xref com offsets calculados)
para validar a extracao real via pdfplumber sem precisar de PDFs reais
nem bibliotecas externas de geracao de PDF (reportlab, fpdf, etc.).
"""

import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import extrator_valores as ev  # noqa: E402
import test_faixas as tf  # noqa: E402


def pdf_de_texto(texto: str) -> bytes:
    """Gera um PDF 1.4 minimalista e valido contendo o texto dado."""
    def esc(s: str) -> bytes:
        s = s.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")
        return s.encode("latin-1", errors="replace")

    linhas = texto.splitlines()
    stream_parts = [
        b"BT\n",
        b"/F1 10 Tf\n",
        b"14 TL\n",
        b"50 800 Td\n",
    ]
    for i, linha in enumerate(linhas):
        if i > 0:
            stream_parts.append(b"T*\n")
        stream_parts.append(b"(" + esc(linha) + b") Tj\n")
    stream_parts.append(b"ET\n")
    stream_bytes = b"".join(stream_parts)

    header = b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n"
    obj1 = b"1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n"
    obj2 = b"2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n"
    obj3 = (
        b"3 0 obj\n"
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595.28 841.89] "
        b"/Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\n"
        b"endobj\n"
    )
    obj4 = (
        f"4 0 obj\n<< /Length {len(stream_bytes)} >>\nstream\n".encode("ascii")
        + stream_bytes
        + b"endstream\nendobj\n"
    )
    obj5 = (
        b"5 0 obj\n"
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>\n"
        b"endobj\n"
    )

    offset1 = len(header)
    offset2 = offset1 + len(obj1)
    offset3 = offset2 + len(obj2)
    offset4 = offset3 + len(obj3)
    offset5 = offset4 + len(obj4)
    xref_offset = offset5 + len(obj5)

    xref = (
        "xref\n"
        "0 6\n"
        "0000000000 65535 f \n"
        f"{offset1:010d} 00000 n \n"
        f"{offset2:010d} 00000 n \n"
        f"{offset3:010d} 00000 n \n"
        f"{offset4:010d} 00000 n \n"
        f"{offset5:010d} 00000 n \n"
    ).encode("ascii")

    trailer = (
        "trailer\n"
        "<< /Size 6 /Root 1 0 R >>\n"
        "startxref\n"
        f"{xref_offset}\n"
        "%%EOF\n"
    ).encode("ascii")


    return header + obj1 + obj2 + obj3 + obj4 + obj5 + xref + trailer


class TestGoldenPdf(unittest.TestCase):
    def test_golden_trechos_reais(self):
        # Faixas escritas a mao (as mesmas de test_faixas.py): comparar com
        # ev.avaliar_faixas aqui seria o extrator conferindo a si mesmo.
        faixa = tf.faixa
        casos = [
            (
                "Fatura Clube Exemplo DEZ25.pdf",
                tf.CLUBE_EXEMPLO,
                200.00,
                "2025-12-10",
                [
                    faixa("2025-12-05", 190.00, "desconto"),
                    faixa("2025-12-10", 200.00, "normal"),
                    faixa("2025-12-18", 200.00, "encargo"),
                ],
            ),
            (
                "Multa 30MAR26.pdf",
                tf.MULTA_TRANSITO,
                80.00,
                "2026-05-20",
                [faixa("2026-05-20", 80.00, "normal"), faixa(None, 100.00, "encargo")],
            ),
            (
                "Boleto Aluguel AGO25.pdf",
                tf.ALUGUEL,
                1500.00,
                "2025-08-15",
                [
                    faixa("2025-08-15", 1500.00, "normal"),
                    faixa("2025-10-13", 1650.00, "encargo", {"multaBp": 1000, "jurosMesBp": 100, "jurosDia": 0.50}),
                ],
            ),
            (
                "Boleto Saude Exemplo FEV25.pdf",
                tf.SAUDE,
                500.00,
                "2025-02-15",
                [
                    faixa("2025-02-15", 500.00, "normal"),
                    faixa("2025-04-16", 510.00, "encargo", {"multaBp": 200, "jurosMesBp": 100, "jurosDia": 0.20}),
                ],
            ),
            (
                "Boleto_001.PDF",
                tf.DENTAL.replace("24.06.2023", "24/06/2023"),
                80.00,
                "2023-06-24",
                [faixa("2023-06-24", 80.00, "normal"), faixa(None, 80.00, "encargo", {"jurosDia": 0.10})],
            ),
            (
                "Fatura Claro JUN25.pdf",
                tf.CLARO,
                100.00,
                "2025-06-10",
                [
                    faixa("2025-06-10", 100.00, "normal"),
                    faixa(None, 100.00, "encargo", {"multaBp": 200, "jurosDiaPpm": 330}),
                ],
            ),
            (
                "Fatura Oi FEV25.pdf",
                tf.OI + "\nvencimento 11/02/2025",
                90.00,
                "2025-02-11",
                [
                    faixa("2025-02-11", 90.00, "normal"),
                    faixa(None, 90.00, "encargo", {"multaBp": 200, "jurosMesBp": 100}),
                ],
            ),
        ]


        with tempfile.TemporaryDirectory() as tmpdir:
            for nome_arquivo, texto, valor_esperado, vencimento_esperado, faixas_esperadas in casos:
                with self.subTest(arquivo=nome_arquivo):
                    pdf_bytes = pdf_de_texto(texto)
                    caminho = os.path.join(tmpdir, nome_arquivo)
                    with open(caminho, "wb") as f:
                        f.write(pdf_bytes)

                    r = ev.extrair_valor(caminho)

                    self.assertEqual(r["valor"], valor_esperado)
                    self.assertEqual(r["vencimento"], vencimento_esperado)
                    self.assertIsNone(r["dataPagamento"])

                    self.assertEqual(r["faixas"], faixas_esperadas)

    def test_arquivo_corrompido(self):
        pdf_valido = pdf_de_texto(tf.CLUBE_EXEMPLO)
        pdf_metade = pdf_valido[: len(pdf_valido) // 2]
        pdf_lixo_20b = b"%PDF-1.4\n1234567890\n"

        with tempfile.TemporaryDirectory() as tmpdir:
            for nome, conteudo in [("cortado.pdf", pdf_metade), ("lixo.pdf", pdf_lixo_20b)]:
                with self.subTest(caso=nome):
                    caminho = os.path.join(tmpdir, nome)
                    with open(caminho, "wb") as f:
                        f.write(conteudo)

                    r = ev.extrair_valor(caminho)
                    self.assertEqual(r["confianca"], "nenhuma")
                    self.assertIsNone(r["valor"])
                    self.assertTrue(r["motivo"], "motivo nao deve ser vazio")

    def test_texto_com_acento_latin1(self):
        pdf_bytes = pdf_de_texto("vencimento 10/12/2025 não pague após\ntotal a pagar r$ 100,00")

        with tempfile.TemporaryDirectory() as tmpdir:
            caminho = os.path.join(tmpdir, "conta_acentuada.pdf")
            with open(caminho, "wb") as f:
                f.write(pdf_bytes)

            r = ev.extrair_valor(caminho)
            self.assertEqual(r["vencimento"], "2025-12-10")


if __name__ == "__main__":
    unittest.main()
