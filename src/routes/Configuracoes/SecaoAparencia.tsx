import { aumentarZoom, definirZoom, diminuirZoom, redefinirZoom, useZoomFator } from "@/hooks/useZoom";
import { proximoNivelZoom, ZOOM_MAXIMO, ZOOM_MINIMO, ZOOM_PADRAO } from "@/lib/zoom";
import { oferecerDesfazer } from "@/lib/desfazerProtecao";
import { BOTAO_SECUNDARIO, LinhaConfig, PassoZoom } from "./SecaoConfig";

export interface SecaoAparenciaProps {
  parte: "basico";
}

/**
 * Nos limites o botão fica `aria-disabled`, não `disabled`: quem chega a 100%
 * pelo "Redefinir" (ou ao mínimo/máximo) continua com o foco no botão.
 */
export function SecaoAparencia(_props: SecaoAparenciaProps) {
  const fator = useZoomFator();
  const noMinimo = fator <= ZOOM_MINIMO;
  const noMaximo = fator >= ZOOM_MAXIMO;
  const noPadrao = fator === ZOOM_PADRAO;

  function aoDiminuir() {
    if (noMinimo) return;
    const anterior = fator;
    const proximo = Math.round(proximoNivelZoom(fator, -1) * 100);
    diminuirZoom();
    oferecerDesfazer(`Tamanho de tudo: ${proximo}%.`, () => {
      definirZoom(anterior);
    });
  }

  function aoAumentar() {
    if (noMaximo) return;
    const anterior = fator;
    const proximo = Math.round(proximoNivelZoom(fator, 1) * 100);
    aumentarZoom();
    oferecerDesfazer(`Tamanho de tudo: ${proximo}%.`, () => {
      definirZoom(anterior);
    });
  }

  function aoRedefinir() {
    if (noPadrao) return;
    const anterior = fator;
    redefinirZoom();
    oferecerDesfazer("Tamanho de tudo: 100%.", () => {
      definirZoom(anterior);
    });
  }

  const controleZoom = (
    <div className="flex flex-wrap items-center gap-2">
      <PassoZoom
        valor={Math.round(fator * 100)}
        noMinimo={noMinimo}
        noMaximo={noMaximo}
        aoDiminuir={aoDiminuir}
        aoAumentar={aoAumentar}
        rotuloDiminuir="Diminuir zoom"
        rotuloAumentar="Aumentar zoom"
      />
      <button
        type="button"
        onClick={aoRedefinir}
        aria-disabled={noPadrao || undefined}
        className={BOTAO_SECUNDARIO}
      >
        Redefinir
      </button>
    </div>
  );

  return (
    <LinhaConfig
      rotulo="Tamanho de tudo"
      detalhe="Também com Ctrl + roda do mouse. Ctrl 0 volta a 100%."
    >
      {controleZoom}
    </LinhaConfig>
  );
}
