import { useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useQueryClient } from "@tanstack/react-query";
import { useContaOverrideLimpar, useDataSave, type OverridePatch } from "@/hooks/useContas";
import type { VisaoGeralScan } from "@/hooks/useScan";
import { useHoje } from "@/hooks/useHoje";
import { useTravaDeEnvio } from "@/hooks/useAcaoInline";
import { useDevolverFoco } from "@/hooks/useDevolverFoco";
import { valorExibido } from "@/lib/contas";
import { avisarErro, avisarGravado } from "@/lib/feedback";
import { oferecerDesfazer } from "@/lib/desfazerProtecao";
import { formatCentavosInput, parseCentavosInput } from "@/lib/format";
import { mensagemErroExtrato } from "@/lib/mensagemErroExtrato";
import type { ContaSaida, FaixaPagamento, TipoFaixa } from "@/types/domain";

const MAX_FAIXAS = 8;
const MAX_OBSERVACAO = 2000;

interface ItemFaixaForm {
  id: string;
  ate: string;
  valor: string;
  tipo: TipoFaixa;
}

/**
 * Cada campo só entra no patch se o usuário de fato alterou seu valor em
 * relação à conta aberta. Campo em branco significa "não mexer" (preserva
 * o valor já salvo via `COALESCE` no backend), nunca "apagar". Sem mudanças,
 * o patch fica vazio e o diálogo fecha sem chamar o IPC (`data_save`).
 * Exceção: com valores divergentes, o valor vai mesmo igual — salvar é a
 * única forma de confirmar o valor mostrado, e o backend limpa a divergência.
 */
function montarPatch(
  conta: ContaSaida,
  valor: string,
  vencimento: string,
  observacao: string,
  faixas: ItemFaixaForm[],
  faixasModificadas: boolean,
  valorBaseCentavos?: number | null,
): OverridePatch {
  const patch: OverridePatch = {};
  // Mesmo parser pt-BR do resto do app: "1.500,00" vira 150000, não 150.
  const centavos = parseCentavosInput(valor);
  const valorReferencia = valorBaseCentavos !== undefined ? valorBaseCentavos : conta.valorFinal;
  const valorMudou = centavos !== (valorReferencia ?? null);
  if (centavos !== null && !Number.isNaN(centavos) && (valorMudou || conta.valoresDivergentes)) {
    patch.valorCentavos = centavos;
  }
  const vencimentoLimpo = vencimento.trim();
  const vencimentoInicial = (conta.vencimento ?? "").trim();
  if (vencimentoLimpo !== "" && vencimentoLimpo !== vencimentoInicial) {
    patch.vencimento = vencimentoLimpo;
  }
  const observacaoLimpa = observacao.trim();
  const observacaoInicial = (conta.observacaoManual ?? "").trim();
  if (observacaoLimpa !== "" && observacaoLimpa !== observacaoInicial) {
    patch.observacao = observacaoLimpa;
  }
  if (faixasModificadas) {
    const lista: FaixaPagamento[] = [];
    for (const f of faixas) {
      const cent = parseCentavosInput(f.valor);
      if (cent !== null && !Number.isNaN(cent)) {
        lista.push({
          ate: f.ate.trim() !== "" ? f.ate.trim() : null,
          valorCentavos: cent,
          tipo: f.tipo,
        });
      }
    }
    patch.faixas = lista;
  }
  return patch;
}

export function EditarContaDialog({
  conta,
  open,
  onOpenChange,
}: {
  conta: ContaSaida;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  useDevolverFoco();
  const hoje = useHoje();
  const valorLinha = valorExibido(conta, hoje);
  const [valor, setValor] = useState(() => formatCentavosInput(valorLinha));
  const [vencimento, setVencimento] = useState(() => conta.vencimento ?? "");
  const [observacao, setObservacao] = useState(() => conta.observacaoManual ?? "");
  const [faixas, setFaixas] = useState<ItemFaixaForm[]>(() =>
    (conta.faixas ?? []).map((f, i) => ({
      id: `faixa-${i}-${Date.now()}`,
      ate: f.ate ?? "",
      valor: formatCentavosInput(f.valorCentavos),
      tipo: f.tipo,
    })),
  );
  const [faixasModificadas, setFaixasModificadas] = useState(false);
  const [erroValor, setErroValor] = useState(false);
  const [erroFaixa, setErroFaixa] = useState<number | null>(null);
  const dataSave = useDataSave();
  const contaOverrideLimpar = useContaOverrideLimpar();
  const queryClient = useQueryClient();
  const travar = useTravaDeEnvio();

  function limparErroServidor() {
    if (dataSave.isError) dataSave.reset();
  }

  function adicionarFaixa() {
    if (faixas.length >= MAX_FAIXAS) return;
    setFaixas((prev) =>
      prev.length >= MAX_FAIXAS
        ? prev
        : [
            ...prev,
            {
              id: `faixa-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
              ate: "",
              valor: "",
              tipo: "normal",
            },
          ],
    );
    setFaixasModificadas(true);
    setErroFaixa(null);
  }

  function removerFaixa(id: string) {
    setFaixas((prev) => prev.filter((f) => f.id !== id));
    setFaixasModificadas(true);
    setErroFaixa(null);
    const alvo = document.getElementById("editar-valor");
    alvo?.focus();
    requestAnimationFrame(() => {
      const ativo = document.activeElement;
      if (ativo === null || ativo === document.body) {
        document.getElementById("editar-valor")?.focus();
      }
    });
  }

  function atualizarFaixa(id: string, patch: Partial<ItemFaixaForm>) {
    setFaixas((prev) => prev.map((f) => (f.id === id ? { ...f, ...patch } : f)));
    setFaixasModificadas(true);
    setErroFaixa(null);
    limparErroServidor();
  }

  function salvar() {
    travar((liberar) => {
      if (Number.isNaN(parseCentavosInput(valor))) {
        setErroValor(true);
        setErroFaixa(null);
        document.getElementById("editar-valor")?.focus();
        liberar();
        return;
      }
      if (faixasModificadas) {
        for (let i = 0; i < faixas.length; i++) {
          const f = faixas[i];
          if (f.valor.trim() !== "" && Number.isNaN(parseCentavosInput(f.valor))) {
            setErroValor(false);
            setErroFaixa(i);
            document.getElementById(`editar-faixa-${i + 1}-valor`)?.focus();
            liberar();
            return;
          }
        }
      }
      setErroValor(false);
      setErroFaixa(null);

      const patch = montarPatch(conta, valor, vencimento, observacao, faixas, faixasModificadas, valorLinha);
      if (Object.keys(patch).length === 0) {
        onOpenChange(false);
        liberar();
        return;
      }

      dataSave.mutate(
        {
          id: conta.id,
          patch,
        },
        {
          onSettled: liberar,
          onSuccess: () => {
            onOpenChange(false);

            queryClient.setQueriesData<ContaSaida[]>({ queryKey: ["scan", "month"] }, (contas) =>
              contas?.map((c) =>
                c.id === conta.id
                  ? {
                      ...c,
                      ...(patch.valorCentavos !== undefined
                        ? { valorFinal: patch.valorCentavos, valorManual: true }
                        : {}),
                      ...(patch.observacao !== undefined ? { observacaoManual: patch.observacao } : {}),
                    }
                  : c,
              ),
            );
            queryClient.setQueriesData<VisaoGeralScan>({ queryKey: ["scan", "visao-geral"] }, (vg) =>
              vg
                ? {
                    ...vg,
                    contasDoMes: vg.contasDoMes.map((c) =>
                      c.id === conta.id
                        ? {
                            ...c,
                            ...(patch.valorCentavos !== undefined
                              ? { valorFinal: patch.valorCentavos, valorManual: true }
                              : {}),
                            ...(patch.observacao !== undefined ? { observacaoManual: patch.observacao } : {}),
                          }
                        : c,
                    ),
                  }
                : vg,
            );

            if (patch.vencimento !== undefined || patch.faixas !== undefined) {
              avisarGravado(`${conta.entidadeNome} atualizada.`);
              return;
            }

            const desfazer = async () => {
              const contaNoScanMonth = queryClient
                .getQueriesData<ContaSaida[]>({ queryKey: ["scan", "month"] })
                .flatMap(([, dados]) => dados ?? [])
                .find((c) => c.id === conta.id);
              const contaNaVisaoGeral = queryClient
                .getQueriesData<VisaoGeralScan>({ queryKey: ["scan", "visao-geral"] })
                .flatMap(([, dados]) => dados?.contasDoMes ?? [])
                .find((c) => c.id === conta.id);
              const atual = contaNoScanMonth ?? contaNaVisaoGeral;

              if (atual) {
                const valorMudou =
                  patch.valorCentavos !== undefined && atual.valorFinal !== patch.valorCentavos;
                const obsMudou =
                  patch.observacao !== undefined &&
                  (atual.observacaoManual ?? "").trim() !== patch.observacao.trim();
                if (valorMudou || obsMudou) {
                  avisarErro("A conta mudou depois; não deu para desfazer");
                  return;
                }
              }

              try {
                const patchParaRegravar: OverridePatch = {};
                const camposParaLimpar: string[] = [];

                if (patch.valorCentavos !== undefined) {
                  if (conta.valorManual) {
                    patchParaRegravar.valorCentavos = conta.valorFinal ?? 0;
                  } else {
                    camposParaLimpar.push("valor");
                  }
                }

                if (patch.observacao !== undefined) {
                  if (conta.observacaoManual && conta.observacaoManual.trim() !== "") {
                    patchParaRegravar.observacao = conta.observacaoManual;
                  } else {
                    camposParaLimpar.push("observacao");
                  }
                }

                const promessas: Promise<unknown>[] = [];
                if (Object.keys(patchParaRegravar).length > 0) {
                  promessas.push(dataSave.mutateAsync({ id: conta.id, patch: patchParaRegravar }));
                }
                if (camposParaLimpar.length > 0) {
                  promessas.push(
                    contaOverrideLimpar.mutateAsync({ id: conta.id, campos: camposParaLimpar }),
                  );
                }

                await Promise.all(promessas);
                avisarGravado(`${conta.entidadeNome}: alteração desfeita.`);
              } catch (erro) {
                avisarErro(`Não foi possível desfazer: ${mensagemErroExtrato(erro)}`);
              }
            };

            oferecerDesfazer(`${conta.entidadeNome} atualizada.`, desfazer);
          },
        },
      );
    });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] overflow-y-auto overflow-x-clip sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Editar {conta.entidadeNome}</DialogTitle>
        </DialogHeader>

        {/* Formulário: Enter num campo salva. */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            salvar();
          }}
        >
        <div className="space-y-3">
          <div className="space-y-1">
            <Label htmlFor="editar-valor">Valor (R$)</Label>
            <Input
              id="editar-valor"
              inputMode="decimal"
              placeholder="0,00"
              autoFocus
              className="font-mono tabular-nums"
              value={valor}
              onChange={(e) => {
                setValor(e.target.value);
                setErroValor(false);
                setErroFaixa(null);
                limparErroServidor();
              }}
              aria-invalid={erroValor}
              aria-describedby={erroValor ? "editar-valor-erro" : undefined}
            />
            {(erroValor || erroFaixa !== null) && (
              <p
                id={erroFaixa !== null ? `editar-faixa-${erroFaixa + 1}-erro` : "editar-valor-erro"}
                role="alert"
                className="text-sm text-negative"
              >
                {erroFaixa !== null
                  ? `Valor da faixa ${erroFaixa + 1} inválido.`
                  : "Digite um valor válido, ou deixe em branco pra não alterar."}
              </p>
            )}
          </div>

          <div className="space-y-1">
            <Label htmlFor="editar-vencimento">Vencimento</Label>
            <Input
              id="editar-vencimento"
              type="date"
              value={vencimento}
              onChange={(e) => {
                setVencimento(e.target.value);
                limparErroServidor();
              }}
            />
          </div>

          <div className="space-y-2 pt-1" role="group" aria-labelledby="editar-faixas-titulo">
            <div className="flex items-center justify-between">
              <span id="editar-faixas-titulo" className="text-sm font-medium leading-none">
                Faixas de pagamento
              </span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 text-xs"
                onClick={adicionarFaixa}
                aria-disabled={faixas.length >= MAX_FAIXAS}
                title={faixas.length >= MAX_FAIXAS ? "Limite máximo de 8 faixas atingido" : undefined}
              >
                <Plus className="mr-1 size-3" />
                Adicionar faixa
              </Button>
            </div>

            {faixas.length === 0 ? (
              <p className="text-xs text-fg-subtle">
                Nenhuma faixa configurada.
              </p>
            ) : (
              <div className="space-y-2">
                {faixas.map((faixa, index) => (
                  <div
                    key={faixa.id}
                    className="flex items-center gap-1.5 rounded-md border border-border bg-surface p-1.5"
                  >
                    <div className="w-24 shrink-0">
                      <select
                        aria-label={`Tipo da faixa ${index + 1}`}
                        value={faixa.tipo}
                        onChange={(e) => atualizarFaixa(faixa.id, { tipo: e.target.value as TipoFaixa })}
                        className="h-8 w-full rounded border border-field-border bg-bg px-1.5 text-xs text-fg focus:outline-none focus:ring-1 focus:ring-cta"
                      >
                        <option value="desconto">Desconto</option>
                        <option value="normal">Normal</option>
                        <option value="encargo">Encargo</option>
                      </select>
                    </div>

                    <div className="min-w-0 flex-1">
                      <Input
                        aria-label={`Data limite da faixa ${index + 1}`}
                        type="date"
                        className="h-8 font-mono text-xs tabular-nums"
                        value={faixa.ate}
                        onChange={(e) => atualizarFaixa(faixa.id, { ate: e.target.value })}
                        title="Pagar até esta data (vazio = sem limite)"
                      />
                    </div>

                    <div className="w-24 shrink-0">
                      <Input
                        id={`editar-faixa-${index + 1}-valor`}
                        aria-label={`Valor da faixa ${index + 1}`}
                        inputMode="decimal"
                        placeholder="0,00"
                        className="h-8 text-right font-mono text-xs tabular-nums"
                        value={faixa.valor}
                        onChange={(e) => {
                          atualizarFaixa(faixa.id, { valor: e.target.value });
                          setErroValor(false);
                          setErroFaixa(null);
                        }}
                        aria-invalid={erroFaixa === index}
                        aria-describedby={erroFaixa === index ? `editar-faixa-${index + 1}-erro` : undefined}
                      />
                    </div>

                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      className="size-8 text-fg-muted hover:text-negative"
                      onClick={() => removerFaixa(faixa.id)}
                      title="Remover faixa"
                      aria-label={`Remover faixa ${index + 1}`}
                    >
                      <Trash2 className="size-3.5" />
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="space-y-1">
            <Label htmlFor="editar-observacao">Observação</Label>
            <Textarea
              id="editar-observacao"
              value={observacao}
              maxLength={MAX_OBSERVACAO}
              onChange={(e) => {
                setObservacao(e.target.value);
                limparErroServidor();
              }}
            />
          </div>

          {dataSave.isError && (
            <p role="alert" className="text-sm text-negative">Falha ao salvar: {mensagemErroExtrato(dataSave.error)}</p>
          )}
        </div>

        <DialogFooter className="mt-4">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            Cancelar
          </Button>
          <Button type="submit" aria-disabled={dataSave.isPending} aria-busy={dataSave.isPending || undefined}>
            {dataSave.isPending ? "Salvando…" : "Salvar"}
          </Button>
        </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
