import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { avisarErro, avisarGravado } from "@/lib/feedback";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { CHAVE_POSICOES, usePortfolioAtivoVender, usePortfolioVendaDesfazer } from "@/hooks/usePortfolio";
import { useDevolverFoco } from "@/hooks/useDevolverFoco";
import { executarDesfazer, oferecerDesfazer } from "@/lib/desfazerProtecao";
import {
  formatCentavosComSinal,
  formatCentavosInput,
  formatMoedaCentavos,
  formatQuantidadeMicros,
  parseCentavosInput,
  parseMicrosInput,
} from "@/lib/format";
import { mensagemErroCarteira } from "@/lib/mensagemErroCarteira";
import type { PosicaoComCotacao, VendaRegistrada } from "@/types/domain";
import { usePrivacidade } from "@/hooks/usePrivacidade";

/** Toast da venda: em reais quando há câmbio; em dólar, dito, quando não há PTAX. */
export function mensagemVenda(ticker: string, moeda: string, venda: VendaRegistrada): string {
  const resultado =
    venda.resultadoRealizadoCentavosBrl !== null
      ? formatCentavosComSinal(venda.resultadoRealizadoCentavosBrl)
      : `${formatMoedaCentavos(venda.resultadoRealizadoCentavos, moeda)} (sem câmbio para converter)`;
  return `Venda de ${ticker} registrada. Resultado realizado: ${resultado}.`;
}

/**
 * Venda com preço. Diferente de "Remover" (lançamento errado): registra por
 * quanto saiu, para o resultado realizado não sumir da história. Montado só
 * enquanto há uma venda em curso (`Carteira.tsx`), então o estado nasce do
 * `posicao` no mount — quantidade inteira e o preço atual, se houver.
 */
export function VenderAtivoDialog({
  posicao,
  open,
  onOpenChange,
  onVendaZerou,
}: {
  posicao: PosicaoComCotacao;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onVendaZerou?: () => void;
}) {
  useDevolverFoco();
  usePrivacidade();
  const [quantidade, setQuantidade] = useState(() => formatQuantidadeMicros(posicao.quantidadeMicros));
  const [precoVenda, setPrecoVenda] = useState(() => formatCentavosInput(posicao.precoAtualCentavos));
  const [erro, setErro] = useState<{ campo: "quantidade" | "preco"; mensagem: string } | null>(null);
  const vender = usePortfolioAtivoVender();
  const desfazerVenda = usePortfolioVendaDesfazer();
  const queryClient = useQueryClient();

  const vendendoRef = useRef(false);
  const desfazendoRef = useRef(false);
  const qtdRef = useRef<HTMLInputElement>(null);
  const precoRef = useRef<HTMLInputElement>(null);

  function limparErro() {
    setErro(null);
    if (!vender.isPending) vender.reset();
  }

  function controlarAbertura(proximoAberto: boolean) {
    if (!proximoAberto) {
      if (vendendoRef.current || vender.isPending) return;
      vender.reset();
    }
    onOpenChange(proximoAberto);
  }

  useEffect(() => {
    if (open) {
      qtdRef.current?.focus();
      qtdRef.current?.select();
    }
  }, [open]);

  function confirmar() {
    if (vendendoRef.current || vender.isPending) return;
    const quantidadeMicros = parseMicrosInput(quantidade);
    if (quantidadeMicros === null || Number.isNaN(quantidadeMicros) || quantidadeMicros <= 0) {
      setErro({ campo: "quantidade", mensagem: "Digite uma quantidade válida, maior que zero." });
      qtdRef.current?.focus();
      return;
    }
    if (quantidadeMicros > posicao.quantidadeMicros) {
      setErro({
        campo: "quantidade",
        mensagem: `Você tem ${formatQuantidadeMicros(posicao.quantidadeMicros)}; não dá para vender mais que isso.`,
      });
      qtdRef.current?.focus();
      return;
    }
    const precoVendaCentavos = parseCentavosInput(precoVenda);
    if (precoVendaCentavos === null || Number.isNaN(precoVendaCentavos)) {
      setErro({ campo: "preco", mensagem: "Digite o preço de venda por unidade." });
      precoRef.current?.focus();
      return;
    }

    const zerou = quantidadeMicros >= posicao.quantidadeMicros;
    setErro(null);
    vendendoRef.current = true;
    vender.mutate(
      { id: posicao.id, venda: { quantidadeMicros, precoVendaCentavos } },
      {
        onSuccess: (resultado) => {
          vendendoRef.current = false;
          if (!resultado.ok || !resultado.venda) return;
          const venda = resultado.venda;
          const vendaId = venda.id;
          const restanteEsperado = posicao.quantidadeMicros - quantidadeMicros;
          if (zerou) onVendaZerou?.();
          onOpenChange(false);
          if (posicao.controladoB3) {
            avisarGravado(mensagemVenda(posicao.ticker, posicao.moeda, venda));
            return;
          }
          oferecerDesfazer(
            mensagemVenda(posicao.ticker, posicao.moeda, venda),
            () => {
              if (desfazendoRef.current) return;
              const posicoesAtuais = queryClient.getQueryData<PosicaoComCotacao[]>(CHAVE_POSICOES);
              const atual = posicoesAtuais?.find((p) => p.id === posicao.id);
              if (zerou) {
                if (atual || posicoesAtuais?.some((p) => p.ticker === posicao.ticker && p.controladoB3)) {
                  avisarErro(mensagemErroCarteira("posição mudou depois da venda"));
                  return;
                }
              } else {
                if (
                  !atual ||
                  atual.quantidadeMicros !== restanteEsperado ||
                  atual.precoMedioCentavos !== posicao.precoMedioCentavos
                ) {
                  avisarErro(mensagemErroCarteira("posição mudou depois da venda"));
                  return;
                }
              }
              return executarDesfazer(
                desfazendoRef,
                () => desfazerVenda.mutateAsync({ vendaId }),
                "Venda desfeita.",
              );
            },
          );
        },
        onError: () => {
          vendendoRef.current = false;
        },
      },
    );
  }

  const erroServidor = vender.isError
    ? String(vender.error)
    : vender.data && !vender.data.ok
      ? vender.data.erro
      : null;

  return (
    <Dialog open={open} onOpenChange={controlarAbertura}>
      <DialogContent initialFocus={qtdRef}>
        <DialogHeader>
          <DialogTitle>Vender {posicao.ticker}</DialogTitle>
          <DialogDescription>
            Você tem {formatQuantidadeMicros(posicao.quantidadeMicros)} a preço médio de{" "}
            {formatMoedaCentavos(posicao.precoMedioCentavos, posicao.moeda)}. O preço médio do que sobrar não muda.
          </DialogDescription>
        </DialogHeader>

        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            confirmar();
          }}
        >
          <div className="space-y-1">
            <Label htmlFor="vender-ativo-quantidade">Quantidade vendida</Label>
            <Input
              id="vender-ativo-quantidade"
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
                  ? "vender-ativo-erro"
                  : !erro && erroServidor
                    ? "vender-ativo-erro-servidor"
                    : undefined
              }
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="vender-ativo-preco">Preço de venda por unidade ({posicao.moeda})</Label>
            <Input
              id="vender-ativo-preco"
              ref={precoRef}
              onFocus={(e) => e.currentTarget.select()}
              inputMode="decimal"
              className="font-mono tabular-nums"
              value={precoVenda}
              onChange={(e) => {
                setPrecoVenda(e.target.value);
                limparErro();
              }}
              aria-invalid={erro?.campo === "preco" ? true : undefined}
              aria-describedby={
                erro?.campo === "preco"
                  ? "vender-ativo-erro"
                  : !erro && erroServidor
                    ? "vender-ativo-erro-servidor"
                    : undefined
              }
            />
          </div>
          {erro && (
            <p id="vender-ativo-erro" role="alert" className="text-sm text-negative">
              {erro.mensagem}
            </p>
          )}
          {erroServidor && (
            <p id="vender-ativo-erro-servidor" role="alert" className="text-sm text-negative">
              {mensagemErroCarteira(erroServidor)}
            </p>
          )}

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              aria-disabled={vender.isPending || undefined}
              onClick={() => controlarAbertura(false)}
            >
              Cancelar
            </Button>
            <Button
              type="submit"
              aria-disabled={vender.isPending || undefined}
              aria-busy={vender.isPending || undefined}
            >
              {vender.isPending ? "Vendendo…" : "Registrar venda"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
