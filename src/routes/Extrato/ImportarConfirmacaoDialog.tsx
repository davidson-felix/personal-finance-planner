import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useDataSave } from "@/hooks/useContas";
import { useHoje } from "@/hooks/useHoje";
import { useTravaDeEnvio } from "@/hooks/useAcaoInline";
import { useDevolverFoco } from "@/hooks/useDevolverFoco";
import { valorExibido } from "@/lib/contas";
import { avisarGravado } from "@/lib/feedback";
import { formatCentavosInput, parseCentavosInput } from "@/lib/format";
import { mensagemErroExtrato } from "@/lib/mensagemErroExtrato";
import type { ContaSaida } from "@/types/domain";

/**
 * Modal de confirmação instantânea aberto logo após um drag-and-drop
 * (`ImportarDropZone`) — uma fila de `ContaSaida` (uma por conta tocada
 * pelos arquivos soltos, já com o que a extração conseguiu ler) em vez de um
 * item por vez avulso, porque soltar vários arquivos de uma vez é o caso
 * comum. "Confirmar" só grava um override quando o usuário de fato mexeu em
 * algo — se a extração já acertou tudo, fechar sem editar não deveria criar
 * um `conta_overrides` idêntico ao que o scanner já produziria sozinho.
 *
 * É um `<form>`: Enter num campo confirma e avança; Enter em "Fechar" fecha
 * (antes um `onKeyDown` no conteúdo inteiro confirmava até nesse botão).
 */
export function ImportarConfirmacaoDialog({ itens, onFechar }: { itens: ContaSaida[]; onFechar: () => void }) {
  useDevolverFoco();
  const [indice, setIndice] = useState(0);
  const [valor, setValor] = useState("");
  const [vencimento, setVencimento] = useState("");
  const [erroValor, setErroValor] = useState(false);
  const valorInputRef = useRef<HTMLInputElement>(null);
  const dataSave = useDataSave();
  const resetDataSave = dataSave.reset;
  const travar = useTravaDeEnvio();

  const hoje = useHoje();
  const conta = itens[indice];
  const valorLinha = conta ? valorExibido(conta, hoje) : null;
  const valorLinhaRef = useRef(valorLinha);
  const dataSaveEstadoRef = useRef({ isPending: false, isError: false });

  useEffect(() => {
    valorLinhaRef.current = valorLinha;
  }, [valorLinha]);

  useEffect(() => {
    dataSaveEstadoRef.current = { isPending: dataSave.isPending, isError: dataSave.isError };
  }, [dataSave.isPending, dataSave.isError]);

  useEffect(() => {
    if (!conta) return;
    setValor(formatCentavosInput(valorLinhaRef.current));
    setVencimento(conta.vencimento ?? "");
    setErroValor(false);
    if (!dataSaveEstadoRef.current.isPending && dataSaveEstadoRef.current.isError) {
      resetDataSave();
    }
    if (indice > 0) {
      const id = requestAnimationFrame(() => {
        valorInputRef.current?.focus();
        valorInputRef.current?.select();
      });
      return () => cancelAnimationFrame(id);
    }
    return undefined;
  }, [conta, indice, resetDataSave]);

  if (!conta) return null;

  function avancar() {
    if (indice + 1 < itens.length) {
      setIndice(indice + 1);
    } else {
      avisarGravado(itens.length > 1 ? `${itens.length} contas importadas e conferidas.` : "Conta importada e conferida.");
      onFechar();
    }
  }

  function confirmar() {
    travar((liberar) => {
      if (Number.isNaN(parseCentavosInput(valor))) {
        setErroValor(true);
        valorInputRef.current?.focus();
        liberar();
        return;
      }
      setErroValor(false);

      const patch: { valorCentavos?: number; vencimento?: string } = {};
      const centavos = parseCentavosInput(valor);
      const valorReferencia = valorLinha !== undefined ? valorLinha : conta.valorFinal;
      const valorMudou = centavos !== (valorReferencia ?? null);
      if (centavos !== null && !Number.isNaN(centavos) && valorMudou) {
        patch.valorCentavos = centavos;
      }
      if (vencimento.trim() !== "" && vencimento.trim() !== conta.vencimento) {
        patch.vencimento = vencimento.trim();
      }

      if (Object.keys(patch).length === 0) {
        avancar();
        liberar();
        return;
      }

      dataSave.mutate(
        { id: conta.id, patch },
        {
          onSettled: liberar,
          onSuccess: avancar,
        },
      );
    });
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onFechar()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            Confirmar importação
            {itens.length > 1 && (
              <span aria-live="polite">
                {" "}({indice + 1} de {itens.length})
                <span className="sr-only"> — {conta.entidadeNome}</span>
              </span>
            )}
          </DialogTitle>
        </DialogHeader>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            confirmar();
          }}
          onKeyDown={(e) => {
            // Enter segurado confirmaria a fila inteira sem ver cada item.
            if (e.key === "Enter" && e.repeat) e.preventDefault();
          }}
        >
        <div className="space-y-3">
          <div className="space-y-0.5">
            <span className="text-xs text-fg-muted">Emissor</span>
            <p className={conta.naoClassificado ? "italic text-fg-muted" : "font-medium text-fg"}>{conta.entidadeNome}</p>
          </div>

          <div className="space-y-1">
            <Label htmlFor="importar-valor">Valor (R$)</Label>
            <Input
              id="importar-valor"
              ref={valorInputRef}
              inputMode="decimal"
              placeholder="0,00"
              autoFocus
              className="font-mono tabular-nums"
              value={valor}
              onChange={(e) => {
                setValor(e.target.value);
                setErroValor(false);
                if (dataSave.isError) dataSave.reset();
              }}
              aria-invalid={erroValor}
              aria-describedby={erroValor ? "importar-valor-erro" : undefined}
            />
            {erroValor && (
              <p id="importar-valor-erro" role="alert" className="text-sm text-negative">
                Digite um valor válido, ou deixe em branco pra não alterar.
              </p>
            )}
          </div>

          <div className="space-y-1">
            <Label htmlFor="importar-vencimento">Vencimento</Label>
            <Input
              id="importar-vencimento"
              type="date"
              value={vencimento}
              onChange={(e) => {
                setVencimento(e.target.value);
                if (dataSave.isError) dataSave.reset();
              }}
            />
          </div>

          {dataSave.isError && (
            <p role="alert" className="text-sm text-negative">Falha ao salvar: {mensagemErroExtrato(dataSave.error)}</p>
          )}
        </div>

        <DialogFooter className="mt-4">
          <Button type="button" variant="outline" onClick={onFechar}>
            Fechar
          </Button>
          <Button type="submit" aria-disabled={dataSave.isPending} aria-busy={dataSave.isPending || undefined}>
            {dataSave.isPending
              ? "Salvando…"
              : indice + 1 < itens.length
                ? "Confirmar e avançar"
                : "Confirmar"}
          </Button>
        </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
