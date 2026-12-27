import { useRef, useState } from "react";
import { Switch } from "@/components/ui/switch";
import { useTravaDeEnvio } from "@/hooks/useAcaoInline";
import { useNotificacoesDefinir, useNotificacoesRead } from "@/hooks/useNotificacoes";
import {
  useFrasePreferencia,
  useFrasePreferenciaDefinir,
  useTickerPreferencia,
  useTickerPreferenciaDefinir,
} from "@/hooks/useTicker";
import { oferecerDesfazer } from "@/lib/desfazerProtecao";
import { avisarFalhaPreferencia, LinhaConfig } from "./SecaoConfig";

/*
 * Interruptores: `pendente` (não `disabled`) durante a gravação, para o foco do
 * teclado ficar no interruptor; `disabled` só quando a leitura falhou. A trava
 * síncrona segura o 2º toque do mesmo tick, antes de o `pendente` chegar.
 */

export interface SecaoNotificacoesProps {
  parte: "basico";
}

export function SecaoNotificacoes(_props: SecaoNotificacoesProps) {
  const { data, isPending, isError, refetch } = useNotificacoesRead();
  const definir = useNotificacoesDefinir();
  const travar = useTravaDeEnvio();
  const emVooRef = useRef(false);
  const [otimista, setOtimista] = useState<boolean | null>(null);

  const valorEfetivo = otimista ?? data?.ligadas ?? true;

  function alternar(ligadas: boolean) {
    const anterior = valorEfetivo;
    travar((liberar) => {
      emVooRef.current = true;
      setOtimista(ligadas);
      void definir
        .mutateAsync(ligadas)
        .then(() => {
          setOtimista(null);
          oferecerDesfazer(`Avisos de contas vencendo: ${ligadas ? "ligado" : "desligado"}.`, () => {
            if (emVooRef.current || definir.isPending) return Promise.resolve();
            return new Promise<void>((resolve) => {
              travar((liberarUndo) => {
                emVooRef.current = true;
                setOtimista(anterior);
                void definir
                  .mutateAsync(anterior)
                  .catch((erro) => avisarFalhaPreferencia(erro))
                  .finally(() => {
                    emVooRef.current = false;
                    setOtimista(null);
                    liberarUndo();
                    resolve();
                  });
              });
            });
          });
        })
        .catch((erro) => {
          setOtimista(null);
          avisarFalhaPreferencia(erro);
        })
        .finally(() => {
          emVooRef.current = false;
          liberar();
        });
    });
  }

  return (
    <LinhaConfig
      rotulo="Avisar contas vencendo"
      detalhe="Aviso do Windows quando uma conta pendente vence."
      htmlFor="cfg-notificacoes"
      falhouLeitura={isError}
      aoTentarDeNovo={() => void refetch()}
    >
      <Switch
        id="cfg-notificacoes"
        checked={valorEfetivo}
        carregando={isPending}
        pendente={definir.isPending}
        disabled={isError}
        onCheckedChange={alternar}
      />
    </LinhaConfig>
  );
}

function LinhaFrase() {
  const frase = useFrasePreferencia();
  const definirFrase = useFrasePreferenciaDefinir();
  const travar = useTravaDeEnvio();

  const valorEfetivo = frase.data ?? true;

  function alternar(proximo: boolean) {
    const anterior = valorEfetivo;
    travar((liberar) => {
      void definirFrase
        .mutateAsync(proximo)
        .then(() => {
          oferecerDesfazer(`Frase do dia no rodapé: ${proximo ? "ligado" : "desligado"}.`, async () => {
            try {
              await definirFrase.mutateAsync(anterior);
            } catch {
              /* avisado pelo onError de useFrasePreferenciaDefinir */
            }
          });
        })
        .catch(() => {
          /* avisado pelo onError de useFrasePreferenciaDefinir */
        })
        .finally(liberar);
    });
  }

  return (
    <LinhaConfig
      rotulo="Frase do dia no rodapé"
      detalhe="Clique na frase para ver a fonte."
      htmlFor="cfg-frase"
      falhouLeitura={frase.isError}
      aoTentarDeNovo={() => void frase.refetch()}
    >
      <Switch
        id="cfg-frase"
        checked={valorEfetivo}
        carregando={frase.isPending}
        pendente={definirFrase.isPending}
        disabled={frase.isError}
        onCheckedChange={alternar}
      />
    </LinhaConfig>
  );
}

function LinhaTicker() {
  const ticker = useTickerPreferencia();
  const definirTicker = useTickerPreferenciaDefinir();
  const travar = useTravaDeEnvio();

  const valorEfetivo = ticker.data ?? true;

  function alternar(proximo: boolean) {
    const anterior = valorEfetivo;
    travar((liberar) => {
      void definirTicker
        .mutateAsync(proximo)
        .then(() => {
          oferecerDesfazer(`Cotações no rodapé: ${proximo ? "ligado" : "desligado"}.`, async () => {
            try {
              await definirTicker.mutateAsync(anterior);
            } catch {
              /* avisado pelo onError de useTickerPreferenciaDefinir */
            }
          });
        })
        .catch(() => {
          /* avisado pelo onError de useTickerPreferenciaDefinir */
        })
        .finally(liberar);
    });
  }

  return (
    <LinhaConfig
      rotulo="Cotações no rodapé"
      detalhe="Faixa com dólar, Ibovespa e outros."
      htmlFor="cfg-ticker"
      falhouLeitura={ticker.isError}
      aoTentarDeNovo={() => void ticker.refetch()}
    >
      <Switch
        id="cfg-ticker"
        checked={valorEfetivo}
        carregando={ticker.isPending}
        pendente={definirTicker.isPending}
        disabled={ticker.isError}
        onCheckedChange={alternar}
      />
    </LinhaConfig>
  );
}

export interface SecaoRodapeProps {
  parte: "basico";
}

/** Cada linha é dona dos próprios hooks: ligar a frase não re-renderiza as cotações. */
export function SecaoRodape(_props: SecaoRodapeProps) {
  return (
    <>
      <LinhaFrase />
      <LinhaTicker />
    </>
  );
}
