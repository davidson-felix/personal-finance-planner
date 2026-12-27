import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { usePortfolioAtivoAtualizar } from "@/hooks/usePortfolio";
import { useDevolverFoco } from "@/hooks/useDevolverFoco";
import { oferecerDesfazer } from "@/lib/desfazerProtecao";
import { avisarErro, avisarGravado } from "@/lib/feedback";
import { formatCentavosInput, formatQuantidadeMicros, parseCentavosInput, parseMicrosInput } from "@/lib/format";
import { mensagemErroCarteira } from "@/lib/mensagemErroCarteira";
import type { PosicaoComCotacao } from "@/types/domain";
import { usePrivacidade } from "@/hooks/usePrivacidade";

/**
 * Montado só enquanto há um ativo em edição (`Carteira.tsx` renderiza
 * `{editando && ...}`), então o estado nasce do `posicao` recebido no
 * mount — sem useEffect de "reset ao abrir", que custava um render extra.
 * Pré-preenchimento e parse usam o mesmo formato pt-BR de `lib/format`:
 * `toFixed(6)` ("0.500000", ponto com 6 dígitos) não é decimal nem milhar
 * para `parseMicrosInput` e salvar sem editar daria erro.
 */
export function EditarAtivoDialog({
  posicao,
  open,
  onOpenChange,
  onRemover,
}: {
  posicao: PosicaoComCotacao;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onRemover?: () => void;
}) {
  useDevolverFoco();
  usePrivacidade();
  const [quantidade, setQuantidade] = useState(() => formatQuantidadeMicros(posicao.quantidadeMicros));
  const [precoMedio, setPrecoMedio] = useState(() => formatCentavosInput(posicao.precoMedioCentavos));
  const [erro, setErro] = useState<{ campo: "quantidade" | "preco"; mensagem: string } | null>(null);
  const atualizar = usePortfolioAtivoAtualizar();
  const queryClient = useQueryClient();

  const salvandoRef = useRef(false);
  const desfazendoRef = useRef(false);
  const qtdRef = useRef<HTMLInputElement>(null);
  const precoRef = useRef<HTMLInputElement>(null);

  function limparErro() {
    setErro(null);
    if (!atualizar.isPending) atualizar.reset();
  }

  function controlarAbertura(proximoAberto: boolean) {
    if (!proximoAberto) {
      if (salvandoRef.current || atualizar.isPending) return;
      atualizar.reset();
    }
    onOpenChange(proximoAberto);
  }

  useEffect(() => {
    if (open) {
      qtdRef.current?.focus();
      qtdRef.current?.select();
    }
  }, [open]);

  function salvar() {
    if (salvandoRef.current || atualizar.isPending) return;
    const quantidadeMicros = parseMicrosInput(quantidade);
    if (quantidadeMicros === null || Number.isNaN(quantidadeMicros) || quantidadeMicros <= 0) {
      setErro({ campo: "quantidade", mensagem: "Digite uma quantidade válida, maior que zero." });
      qtdRef.current?.focus();
      return;
    }
    const precoMedioCentavos = parseCentavosInput(precoMedio);
    if (precoMedioCentavos === null || Number.isNaN(precoMedioCentavos)) {
      setErro({ campo: "preco", mensagem: "Digite um preço médio válido." });
      precoRef.current?.focus();
      return;
    }

    setErro(null);
    // Nada mudou: fecha sem escrever — poupa o IPC e o refetch em cascata
    // de ["portfolio"] (posições + sugestão de aporte).
    if (quantidadeMicros === posicao.quantidadeMicros && precoMedioCentavos === posicao.precoMedioCentavos) {
      onOpenChange(false);
      return;
    }

    salvandoRef.current = true;
    atualizar.mutate(
      { id: posicao.id, patch: { quantidadeMicros, precoMedioCentavos } },
      {
        onSuccess: (resultado) => {
          salvandoRef.current = false;
          if (resultado.ok) {
            onOpenChange(false);
            oferecerDesfazer(`${posicao.ticker} atualizado.`, async () => {
              if (desfazendoRef.current) return;
              // Venda ou nova edição dentro dos 5 s: voltar ao valor antigo apagaria essa mudança.
              const atual = queryClient
                .getQueryData<PosicaoComCotacao[]>(["portfolio"])
                ?.find((p) => p.id === posicao.id);
              if (
                !atual ||
                atual.quantidadeMicros !== quantidadeMicros ||
                atual.precoMedioCentavos !== precoMedioCentavos
              ) {
                avisarErro("Esse ativo mudou depois da edição. Edite de novo se precisar.");
                return;
              }
              desfazendoRef.current = true;
              try {
                const res = await atualizar.mutateAsync({
                  id: posicao.id,
                  patch: {
                    quantidadeMicros: posicao.quantidadeMicros,
                    precoMedioCentavos: posicao.precoMedioCentavos,
                  },
                });
                if (!res.ok) {
                  avisarErro("Não foi possível desfazer. Tente editar de novo.");
                } else {
                  avisarGravado("Edição desfeita.");
                }
              } catch {
                avisarErro("Não foi possível desfazer. Tente editar de novo.");
              } finally {
                desfazendoRef.current = false;
              }
            });
          }
        },
        onError: () => {
          salvandoRef.current = false;
        },
      },
    );
  }

  const erroServidor = atualizar.isError
    ? String(atualizar.error)
    : atualizar.data && !atualizar.data.ok
      ? atualizar.data.erro
      : null;

  return (
    <Dialog open={open} onOpenChange={controlarAbertura}>
      <DialogContent initialFocus={qtdRef}>
        <DialogHeader>
          <DialogTitle>Editar {posicao.ticker}</DialogTitle>
        </DialogHeader>

        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            salvar();
          }}
        >
          <div className="space-y-1">
            <Label htmlFor="editar-ativo-quantidade">Quantidade</Label>
            <Input
              id="editar-ativo-quantidade"
              ref={qtdRef}
              autoFocus
              onFocus={(e) => e.currentTarget.select()}
              inputMode="decimal"
              className="font-mono tabular-nums"
              value={quantidade}
              onChange={(e) => {
                setQuantidade(e.target.value);
                limparErro();
              }}
              aria-invalid={erro?.campo === "quantidade" ? true : undefined}
              aria-describedby={
                erro?.campo === "quantidade"
                  ? "editar-ativo-erro"
                  : !erro && erroServidor
                    ? "editar-ativo-erro-servidor"
                    : undefined
              }
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="editar-ativo-preco-medio">Preço médio ({posicao.moeda})</Label>
            <Input
              id="editar-ativo-preco-medio"
              ref={precoRef}
              onFocus={(e) => e.currentTarget.select()}
              inputMode="decimal"
              className="font-mono tabular-nums"
              value={precoMedio}
              onChange={(e) => {
                setPrecoMedio(e.target.value);
                limparErro();
              }}
              aria-invalid={erro?.campo === "preco" ? true : undefined}
              aria-describedby={
                erro?.campo === "preco"
                  ? "editar-ativo-erro"
                  : !erro && erroServidor
                    ? "editar-ativo-erro-servidor"
                    : undefined
              }
            />
          </div>
          {erro && (
            <p id="editar-ativo-erro" role="alert" className="text-sm text-negative">
              {erro.mensagem}
            </p>
          )}
          {erroServidor && (
            <p id="editar-ativo-erro-servidor" role="alert" className="text-sm text-negative">
              {mensagemErroCarteira(erroServidor)}
            </p>
          )}

          <DialogFooter className="flex flex-row items-center justify-between sm:justify-between">
            {onRemover ? (
              <button
                type="button"
                aria-disabled={atualizar.isPending || undefined}
                onClick={() => {
                  if (salvandoRef.current || atualizar.isPending) return;
                  onOpenChange(false);
                  onRemover();
                }}
                className="inline-flex min-h-6 items-center px-1 -mx-1 text-xs text-negative underline-offset-2 hover:underline cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta/60 rounded-xs"
              >
                Remover lançamento errado
              </button>
            ) : (
              <span />
            )}
            <div className="flex gap-2">
              <Button
                type="button"
                variant="outline"
                aria-disabled={atualizar.isPending || undefined}
                onClick={() => controlarAbertura(false)}
              >
                Cancelar
              </Button>
              <Button
                type="submit"
                aria-disabled={atualizar.isPending || undefined}
                aria-busy={atualizar.isPending || undefined}
              >
                {atualizar.isPending ? "Salvando…" : "Salvar"}
              </Button>
            </div>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
