import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useAnotacoesAdicionarItem } from "@/hooks/useAnotacoes";
import { useTravaDeEnvio } from "@/hooks/useAcaoInline";
import { desfazerUltima, ehCtrlZ } from "@/lib/desfazerProtecao";
import { mensagemDeErro } from "@/lib/erros";
import { avisarErro, avisarGravado } from "@/lib/feedback";

/** Campo que o estado vazio das Anotações foca em "Escrever a primeira". */
export const ID_CAMPO_NOVA_CONTA = "anotacoes-novo-nome";

export function FormNovaConta({ mes }: { mes?: string | null } = {}) {
  const [novoNome, setNovoNome] = useState("");
  const [novoDia, setNovoDia] = useState("");
  const [erroDia, setErroDia] = useState(false);
  const adicionarItem = useAnotacoesAdicionarItem(mes);
  const { reset: resetAdicionar } = adicionarItem;
  const travar = useTravaDeEnvio();

  const mesAnteriorRef = useRef(mes);
  useEffect(() => {
    if (mesAnteriorRef.current === mes) return;
    mesAnteriorRef.current = mes;
    resetAdicionar();
  }, [mes, resetAdicionar]);

  function falharDia(liberar: () => void) {
    setErroDia(true);
    document.getElementById("anotacoes-novo-dia")?.focus();
    liberar();
  }

  function adicionar() {
    travar((liberar) => {
      const nomeLimpo = novoNome.trim();
      if (!nomeLimpo) {
        liberar();
        return;
      }

      let diaNum: number | null = null;
      const diaLimpo = novoDia.trim();
      if (diaLimpo) {
        if (!/^\d{1,2}$/.test(diaLimpo)) {
          falharDia(liberar);
          return;
        }
        const n = parseInt(diaLimpo, 10);
        if (n < 1 || n > 31) {
          falharDia(liberar);
          return;
        }
        diaNum = n;
      }
      setErroDia(false);

      adicionarItem.mutate(
        { nome: nomeLimpo, dia: diaNum, valorCentavos: null, mes },
        {
          onSettled: liberar,
          onSuccess: (resultado) => {
            if (resultado.ok) {
              setNovoNome("");
              setNovoDia("");
              // O botão "Adicionar" fica inerte com o campo vazio; o foco volta ao
              // campo para a próxima conta, sem cair no body.
              document.getElementById(ID_CAMPO_NOVA_CONTA)?.focus();
              avisarGravado(`"${nomeLimpo}" adicionada.`);
            }
          },
          onError: (erro) => avisarErro(`Não foi possível adicionar "${nomeLimpo}": ${mensagemDeErro(erro)}`),
        },
      );
    });
  }

  const ultimaOperacao = adicionarItem.data;

  function aoTeclar(e: KeyboardEvent<HTMLInputElement>) {
    if (e.repeat) return;
    if (e.key === "Enter" && !e.nativeEvent.isComposing && e.keyCode !== 229) {
      adicionar();
      return;
    }
    if (e.key === "Escape") {
      if (novoNome || novoDia || erroDia || ultimaOperacao?.erro || adicionarItem.isError) {
        e.preventDefault();
        setNovoNome("");
        setNovoDia("");
        setErroDia(false);
        if (!adicionarItem.isPending) resetAdicionar();
      }
      return;
    }
    if (ehCtrlZ(e) && !novoNome && !novoDia && desfazerUltima()) {
      e.preventDefault();
    }
  }

  return (
    <>
      <div className="mb-2 flex items-end gap-2">
        <div className="flex-1 space-y-1">
          <Label htmlFor={ID_CAMPO_NOVA_CONTA} className="sr-only">
            Nova conta
          </Label>
          <Input
            id={ID_CAMPO_NOVA_CONTA}
            placeholder="+ conta"
            value={novoNome}
            onChange={(e) => {
              setNovoNome(e.target.value);
              if (ultimaOperacao?.erro || adicionarItem.isError) resetAdicionar();
            }}
            onKeyDown={aoTeclar}
          />
        </div>
        <div className="w-24 space-y-1">
          <Label htmlFor="anotacoes-novo-dia" className="sr-only">
            Dia do vencimento
          </Label>
          <Input
            id="anotacoes-novo-dia"
            placeholder="Dia"
            inputMode="numeric"
            value={novoDia}
            onChange={(e) => {
              setNovoDia(e.target.value);
              setErroDia(false);
              if (ultimaOperacao?.erro || adicionarItem.isError) resetAdicionar();
            }}
            onKeyDown={aoTeclar}
            aria-invalid={erroDia}
            aria-describedby={erroDia ? "anotacoes-novo-dia-erro" : undefined}
          />
          {erroDia && (
            <p id="anotacoes-novo-dia-erro" role="alert" className="text-xs text-negative">
              Dia deve ser entre 1 e 31.
            </p>
          )}
        </div>
        <Button
          variant="cta"
          size="sm"
          onClick={adicionar}
          aria-disabled={!novoNome.trim() || adicionarItem.isPending}
        >
          Adicionar
        </Button>
      </div>

      {ultimaOperacao?.erro && (
        <div role="alert" className="flex items-center justify-between gap-2 pb-2 text-sm text-negative">
          <p>{ultimaOperacao.conflito ? ultimaOperacao.erro : `Não salvou — ${ultimaOperacao.erro}`}</p>
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label="Dispensar erro"
            onClick={() => {
              resetAdicionar();
              document.getElementById(ID_CAMPO_NOVA_CONTA)?.focus();
            }}
          >
            <X aria-hidden="true" />
          </Button>
        </div>
      )}
    </>
  );
}
