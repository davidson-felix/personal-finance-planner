import { useRef, useState } from "react";
import { Switch } from "@/components/ui/switch";
import { useTravaDeEnvio } from "@/hooks/useAcaoInline";
import {
  useAutostart,
  useAutostartDefinir,
  useInterfacePreferencia,
  useInterfacePreferenciaDefinir,
} from "@/hooks/useSistema";
import { oferecerDesfazer } from "@/lib/desfazerProtecao";
import type { PreferenciaInterface } from "@/types/configuracoes";
import { avisarFalhaPreferencia, LinhaConfig } from "./SecaoConfig";

interface SecaoSistemaProps {
  parte: "interface" | "autostart";
}

interface LinhaAutostartProps {
  rotulo: string;
  detalhe: string;
}

/** Cada linha é dona dos próprios hooks: ligar uma não re-renderiza as outras. */
function LinhaAutostart({ rotulo, detalhe }: LinhaAutostartProps) {
  const autostart = useAutostart();
  const autostartDefinir = useAutostartDefinir();
  const travar = useTravaDeEnvio();
  const emVooRef = useRef(false);
  const [otimista, setOtimista] = useState<boolean | null>(null);

  const valorEfetivo = otimista ?? autostart.data ?? false;

  async function aplicarAutostart(ativo: boolean) {
    const resultado = await autostartDefinir.mutateAsync(ativo);
    if (!resultado.ok) {
      throw new Error(resultado.erro ?? "O Windows recusou a inicialização automática.");
    }
  }

  function definirAutostart(ativo: boolean) {
    const anterior = valorEfetivo;
    travar((liberar) => {
      emVooRef.current = true;
      setOtimista(ativo);
      void aplicarAutostart(ativo)
        .then(() => {
          setOtimista(null);
          oferecerDesfazer(`${rotulo}: ${ativo ? "ligado" : "desligado"}.`, () => {
            if (emVooRef.current || autostartDefinir.isPending) return Promise.resolve();
            return new Promise<void>((resolve) => {
              travar((liberarUndo) => {
                emVooRef.current = true;
                setOtimista(anterior);
                void aplicarAutostart(anterior)
                  .catch((e) => avisarFalhaPreferencia(e))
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
      rotulo={rotulo}
      detalhe={detalhe}
      htmlFor="cfg-autostart"
      falhouLeitura={autostart.isError}
      aoTentarDeNovo={() => void autostart.refetch()}
    >
      <Switch
        id="cfg-autostart"
        checked={valorEfetivo}
        carregando={autostart.isPending}
        pendente={autostartDefinir.isPending}
        disabled={autostart.isError}
        onCheckedChange={definirAutostart}
      />
    </LinhaConfig>
  );
}

interface LinhaInterfaceProps {
  preferencia: PreferenciaInterface;
  rotulo: string;
  detalhe: string;
}

function LinhaInterface({ preferencia, rotulo, detalhe }: LinhaInterfaceProps) {
  const ligado = useInterfacePreferencia(preferencia);
  const definir = useInterfacePreferenciaDefinir();
  const travar = useTravaDeEnvio();
  const id = `cfg-${preferencia}`;

  const valorEfetivo = ligado.data ?? false;

  function alternar(proximo: boolean) {
    const anterior = valorEfetivo;
    travar((liberar) => {
      void definir
        .mutateAsync({ preferencia, ligado: proximo })
        .then(() => {
          oferecerDesfazer(`${rotulo}: ${proximo ? "ligado" : "desligado"}.`, async () => {
            try {
              await definir.mutateAsync({ preferencia, ligado: anterior });
            } catch (e) {
              avisarFalhaPreferencia(e);
            }
          });
        })
        .catch((erro) => {
          avisarFalhaPreferencia(erro);
        })
        .finally(liberar);
    });
  }

  return (
    <LinhaConfig
      rotulo={rotulo}
      detalhe={detalhe}
      htmlFor={id}
      falhouLeitura={ligado.isError}
      aoTentarDeNovo={() => void ligado.refetch()}
    >
      <Switch
        id={id}
        checked={valorEfetivo}
        carregando={ligado.isPending}
        pendente={definir.isPending}
        disabled={ligado.isError}
        onCheckedChange={alternar}
      />
    </LinhaConfig>
  );
}

/** Iniciar com o Windows, modo compacto e só o essencial — portados do v1. */
export function SecaoSistema({ parte }: SecaoSistemaProps) {
  if (parte === "interface") {
    return (
      <>
        <LinhaInterface
          preferencia="compacto"
          rotulo="Modo compacto"
          detalhe="Menos espaço entre as linhas."
        />
        <LinhaInterface
          preferencia="essencial"
          rotulo="Só o essencial"
          detalhe="Esconde gráficos e detalhes extras nas outras abas."
        />
      </>
    );
  }

  return (
    <LinhaAutostart
      rotulo="Abrir junto com o Windows"
      detalhe="Fica na bandeja até você chamar."
    />
  );
}
