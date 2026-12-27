"""Data de pagamento em comprovante cujo rotulo e "Feito em" (Banco Exemplo).

Caso de teste: o sample-receipt.png (transferencia Pix do Banco Exemplo) trazia
"Feito em 01/01/2026 as 12:00:00" e a Caixa de entrada mostrava "Data ilegivel".

    python -m unittest discover -s src-tauri/resources/python -p "test_*.py" -v
"""

import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import extrator_valores as ev  # noqa: E402

BANCO_TRANSFERENCIA = """banco exemplo
Comprovante de transferência
Feito em 01/01/2026 às 12:00:00
Valor
R$ 150,00
Para
Sample Restaurant Ltda
CNPJ: 00.000.000/0001-00
Banco Exemplo S.A.
De
Pessoa Exemplo
ID da transação
Transação por Pix
"""


class DataFeitoEm(unittest.TestCase):
    def test_banco_feito_em_le_a_data_do_pagamento(self):
        self.assertEqual(ev.avaliar_data_pagamento(BANCO_TRANSFERENCIA), "2026-01-01")

    def test_feito_em_com_ano_de_2_digitos(self):
        texto = BANCO_TRANSFERENCIA.replace("01/01/2026", "01/01/26")
        self.assertEqual(ev.avaliar_data_pagamento(texto), "2026-01-01")

    def test_feito_em_com_data_impossivel_nao_inventa_data(self):
        texto = BANCO_TRANSFERENCIA.replace("01/01/2026", "32/13/2026")
        self.assertIsNone(ev.avaliar_data_pagamento(texto))


if __name__ == "__main__":
    unittest.main()
