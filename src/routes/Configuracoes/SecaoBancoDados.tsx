import { useState } from "react";
import { useTravaDeEnvio } from "@/hooks/useAcaoInline";
import { useDadosExportarCsv, useDbAbrirPasta } from "@/hooks/useDb";
import { usePinParaExportar } from "@/hooks/usePinParaExportar";
import { mensagemDeErro } from "@/lib/erros";
import { avisarErro, avisarGravado } from "@/lib/feedback";
import type { ExportarDadosResultado } from "@/types/domain";
import { BOTAO_SECUNDARIO, LinhaConfig } from "./SecaoConfig";

interface SecaoBancoDadosProps {
  parte: "avancado";
}

export function SecaoBancoDados(_props: SecaoBancoDadosProps) {
  const dbAbrirPasta = useDbAbrirPasta();
  const exportarCsv = useDadosExportarCsv();
  const { executarComPin, dialogoPin } = usePinParaExportar({ idDoGatilho: "botao-exportar-csv" });
  const travarPasta = useTravaDeEnvio();
  const travarExportar = useTravaDeEnvio();
  const [exportado, setExportado] = useState<ExportarDadosResultado | null>(null);

  function abrirPasta() {
    travarPasta((liberar) =>
      dbAbrirPasta.mutate(undefined, {
        onError: (erro) => avisarErro(`Não foi possível abrir a pasta: ${mensagemDeErro(erro)}`),
        onSettled: liberar,
      }),
    );
  }

  /**
   * O toast some em 1,5 s; onde os arquivos foram parar também fica escrito na linha.
   * `mutateAsync`: o aviso sobrevive se o usuário trocar de categoria durante o export.
   */
  function exportar() {
    travarExportar((liberar) => {
      let levouPin = false;
      executarComPin((pin) => {
        if (pin) levouPin = true;
        return exportarCsv.mutateAsync(pin);
      })
        .then((resultado) => {
          if (resultado && !resultado.cancelado) {
            avisarGravado(`${resultado.arquivos} arquivos CSV exportados.`);
            setExportado(resultado);
          }
        })
        .catch((erro: unknown) => avisarErro(`Não foi possível exportar os dados: ${mensagemDeErro(erro)}`))
        .finally(() => {
          if (levouPin && !exportarCsv.isPending) exportarCsv.reset();
          liberar();
        });
    });
  }

  const linhaPastaBanco = (
    <LinhaConfig
      rotulo="Pasta do banco"
      detalhe="Para abrir no Power BI ou no DB Browser."
    >
      <button
        type="button"
        onClick={abrirPasta}
        aria-disabled={dbAbrirPasta.isPending || undefined}
        aria-busy={dbAbrirPasta.isPending || undefined}
        className={BOTAO_SECUNDARIO}
      >
        {dbAbrirPasta.isPending ? "Abrindo…" : "Abrir pasta"}
      </button>
    </LinhaConfig>
  );

  const linhaExportarCsv = (
    <LinhaConfig
      rotulo="Exportar dados"
      detalhe={
        <>
          Planilhas com gastos, carteira e orçamento.
          {exportado && (
            <span className="mt-1 block font-mono wrap-anywhere text-fg">
              Último export: {exportado.arquivos} arquivos em {exportado.pasta}
            </span>
          )}
        </>
      }
    >
      <button
        type="button"
        id="botao-exportar-csv"
        onClick={exportar}
        aria-disabled={exportarCsv.isPending || undefined}
        aria-busy={exportarCsv.isPending || undefined}
        className={BOTAO_SECUNDARIO}
      >
        {exportarCsv.isPending ? "Exportando…" : "Exportar CSV"}
      </button>
    </LinhaConfig>
  );

  return (
    <>
      {linhaPastaBanco}
      {linhaExportarCsv}
      {dialogoPin}
    </>
  );
}
