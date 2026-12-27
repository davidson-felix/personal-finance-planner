import { INFO_BUILD, rotuloVersao } from "@/lib/versao";
import { CLASSE_INF, LinhaConfig } from "./SecaoConfig";

export interface SecaoSobreProps {
  parte: "basico";
}

/** Versão e data do build em execução. */
export function SecaoSobre(_props: SecaoSobreProps) {
  const [ano, mes, dia] = INFO_BUILD.dataIso.slice(0, 10).split("-");
  const dataPtBr = `${dia}/${mes}/${ano}`;
  const valorMono = `${rotuloVersao(INFO_BUILD)} · ${dataPtBr}`;

  return (
    <LinhaConfig
      rotulo="Versão"
      detalhe="Build aberto agora."
    >
      <span className={CLASSE_INF}>{valorMono}</span>
    </LinhaConfig>
  );
}
