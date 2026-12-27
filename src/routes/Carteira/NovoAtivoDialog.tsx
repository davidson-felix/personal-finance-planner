import { useCallback, useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { usePortfolioAtivoCriar, usePortfolioAtivoRemover, usePortfolioListar, useTitulosTesouro } from "@/hooks/usePortfolio";
import { useDevolverFoco } from "@/hooks/useDevolverFoco";
import { oferecerDesfazer } from "@/lib/desfazerProtecao";
import { avisarErro, avisarGravado } from "@/lib/feedback";
import { formatCentavos, formatVencimento, parseCentavosInput, parseMicrosInput } from "@/lib/format";
import { mensagemErroCarteira } from "@/lib/mensagemErroCarteira";
import type { PosicaoComCotacao, TipoAtivo, TituloTesouro } from "@/types/domain";
import { BuscaAtivo, type EscolhaAtivo } from "./BuscaAtivo";
import { MOEDA_POR_TIPO, TIPO_LABEL } from "./tiposAtivo";
import { usePrivacidade } from "@/hooks/usePrivacidade";

const SEM_POSICOES: PosicaoComCotacao[] = [];

function rotuloTitulo(t: TituloTesouro): string {
  return `${t.titulo} · ${formatVencimento(t.vencimento, { comAno: true })}`;
}

interface CamposTesouroHandle {
  focus: () => void;
}

/**
 * Título do Tesouro escolhido de uma lista (o código precisa bater letra
 * por letra com o CSV do governo). Sem a lista — offline e sem cache —
 * cai para título e vencimento digitados, como antes.
 */
function CamposTesouro({
  ref,
  ticker,
  onTicker,
  invalido,
  erroId,
  erroServidorId,
}: {
  ref?: Ref<CamposTesouroHandle>;
  ticker: string;
  onTicker: (ticker: string) => void;
  invalido: boolean;
  erroId: string;
  erroServidorId?: string;
}) {
  const titulos = useTitulosTesouro(true);
  const [tituloLivre, setTituloLivre] = useState("");
  const [vencimentoLivre, setVencimentoLivre] = useState("");
  const selectTriggerRef = useRef<HTMLButtonElement>(null);
  const tituloLivreRef = useRef<HTMLInputElement>(null);
  const vencimentoLivreRef = useRef<HTMLInputElement>(null);

  useImperativeHandle(
    ref,
    () => ({
      focus() {
        if (titulos.data && titulos.data.length > 0) {
          selectTriggerRef.current?.focus();
        } else if (!tituloLivre.trim()) {
          tituloLivreRef.current?.focus();
        } else {
          vencimentoLivreRef.current?.focus();
        }
      },
    }),
    [titulos.data, tituloLivre],
  );

  if (titulos.isLoading) return <p className="text-sm text-fg-muted">Carregando títulos do Tesouro…</p>;

  // Lista vazia (CSV sem títulos) cai nos campos livres, como offline: nunca um Select sem saída.
  if (titulos.data && titulos.data.length > 0) {
    const porTicker = new Map(titulos.data.map((t) => [t.ticker, t]));
    return (
      <div className="space-y-1">
        <Label htmlFor="ativo-titulo-tesouro">Título</Label>
        <Select value={ticker} onValueChange={(v) => v && onTicker(v as string)}>
          <SelectTrigger
            ref={selectTriggerRef}
            id="ativo-titulo-tesouro"
            className="w-full"
            aria-invalid={invalido ? true : undefined}
            aria-describedby={invalido ? erroId : erroServidorId}
          >
            <SelectValue>
              {(v: string) => {
                const titulo = porTicker.get(v);
                return titulo ? rotuloTitulo(titulo) : "Escolha o título";
              }}
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            {titulos.data.map((t) => (
              <SelectItem key={t.ticker} value={t.ticker}>
                {rotuloTitulo(t)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    );
  }

  const atualizar = (titulo: string, vencimento: string) => {
    setTituloLivre(titulo);
    setVencimentoLivre(vencimento);
    onTicker(titulo.trim() && vencimento ? `${titulo.trim()} ${vencimento}` : "");
  };
  const tituloInvalido = invalido && !tituloLivre.trim();
  const vencimentoInvalido = invalido && Boolean(tituloLivre.trim()) && !vencimentoLivre;
  return (
    <>
      <p className="text-xs text-fg-muted">Lista de títulos indisponível agora; digite o nome exato do título.</p>
      <div className="space-y-1">
        <Label htmlFor="ativo-titulo-livre">Título</Label>
        <Input
          ref={tituloLivreRef}
          id="ativo-titulo-livre"
          placeholder="Tesouro Selic"
          value={tituloLivre}
          onChange={(e) => atualizar(e.target.value, vencimentoLivre)}
          aria-invalid={tituloInvalido ? true : undefined}
          aria-describedby={tituloInvalido ? erroId : erroServidorId}
        />
      </div>
      <div className="space-y-1">
        <Label htmlFor="ativo-vencimento-livre">Vencimento</Label>
        <Input
          ref={vencimentoLivreRef}
          id="ativo-vencimento-livre"
          type="date"
          value={vencimentoLivre}
          onChange={(e) => atualizar(tituloLivre, e.target.value)}
          aria-invalid={vencimentoInvalido ? true : undefined}
          aria-describedby={vencimentoInvalido ? erroId : erroServidorId}
        />
      </div>
    </>
  );
}

/**
 * Montado só enquanto aberto (`Carteira.tsx` renderiza `{novoAberto && ...}`):
 * o estado nasce limpo a cada abertura e o erro da tentativa anterior não
 * reaparece ao reabrir.
 */
export function NovoAtivoDialog({
  open,
  onOpenChange,
  tipoInicial,
  valorSugeridoCentavos,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Pré-seleciona o tipo (ex.: atalho "Registrar Alocação" do Aporte Recomendado). Padrão: "acao". */
  tipoInicial?: TipoAtivo;
  /** Valor de aporte sugerido pelo motor de alocação para guiar o usuário. */
  valorSugeridoCentavos?: number | null;
}) {
  useDevolverFoco();
  usePrivacidade();
  const [tipo, setTipo] = useState<TipoAtivo>(tipoInicial ?? "acao");
  const [ticker, setTicker] = useState("");
  const [tickerTesouro, setTickerTesouro] = useState("");
  const [nomeEscolhido, setNomeEscolhido] = useState<string | null>(null);
  const [tickerGlobal, setTickerGlobal] = useState("");
  const [quantidade, setQuantidade] = useState("");
  const [precoMedio, setPrecoMedio] = useState("");
  const [erro, setErro] = useState<{ campo: "ativo" | "tesouro" | "quantidade" | "preco"; mensagem: string } | null>(null);
  const queryClient = useQueryClient();
  const criar = usePortfolioAtivoCriar();
  const remover = usePortfolioAtivoRemover();
  const listar = usePortfolioListar();
  const posicoes = listar.data ?? SEM_POSICOES;

  const ehTesouro = tipo === "tesouro_direto";
  const ehBdrOuEtfGlobal = tipo === "bdr" || tipo === "etf_global";

  const limparErro = useCallback(() => {
    setErro(null);
    if (!criar.isPending) criar.reset();
  }, [criar.isPending, criar.reset]);

  const escolher = useCallback(
    (escolha: EscolhaAtivo) => {
      if (escolha.tipo) setTipo(escolha.tipo);
      setNomeEscolhido(escolha.nome ?? null);
      limparErro();
    },
    [limparErro],
  );
  const alterarTicker = useCallback(
    (texto: string) => {
      setTicker(texto);
      setNomeEscolhido(null);
      limparErro();
    },
    [limparErro],
  );

  const enviandoRef = useRef(false);
  const desfazendoRef = useRef(false);
  const ativoInputRef = useRef<HTMLInputElement>(null);
  const tesouroRef = useRef<CamposTesouroHandle>(null);
  const qtdInputRef = useRef<HTMLInputElement>(null);
  const precoInputRef = useRef<HTMLInputElement>(null);

  const erroServidor = criar.isError ? String(criar.error) : criar.data && !criar.data.ok ? criar.data.erro : null;

  useEffect(() => {
    const el = ativoInputRef.current;
    if (!el) return;
    if (erro?.campo === "ativo") {
      el.setAttribute("aria-invalid", "true");
      el.setAttribute("aria-describedby", "novo-ativo-erro");
      return () => {
        el.removeAttribute("aria-invalid");
        el.removeAttribute("aria-describedby");
      };
    }
    if (!erro && erroServidor) {
      el.setAttribute("aria-describedby", "novo-ativo-erro-servidor");
      return () => {
        el.removeAttribute("aria-describedby");
      };
    }
  }, [erro, erroServidor, ehTesouro]);

  function controlarAbertura(proximoAberto: boolean) {
    if (!proximoAberto) {
      if (enviandoRef.current || criar.isPending) return;
      criar.reset();
    }
    onOpenChange(proximoAberto);
  }

  function lancar() {
    if (enviandoRef.current || criar.isPending) return;
    const tickerFinal = ehTesouro ? tickerTesouro : ticker.trim();
    if (!tickerFinal) {
      if (ehTesouro) {
        setErro({ campo: "tesouro", mensagem: "Escolha o título do Tesouro." });
        tesouroRef.current?.focus();
      } else {
        setErro({ campo: "ativo", mensagem: "Digite ou escolha o ativo." });
        ativoInputRef.current?.focus();
      }
      return;
    }
    const quantidadeMicros = parseMicrosInput(quantidade);
    if (quantidadeMicros === null || Number.isNaN(quantidadeMicros) || quantidadeMicros <= 0) {
      setErro({ campo: "quantidade", mensagem: "Digite uma quantidade válida, maior que zero." });
      qtdInputRef.current?.focus();
      return;
    }
    const precoMedioCentavos = parseCentavosInput(precoMedio);
    if (precoMedioCentavos === null || Number.isNaN(precoMedioCentavos)) {
      setErro({ campo: "preco", mensagem: "Digite um preço médio válido (pode ser 0)." });
      precoInputRef.current?.focus();
      return;
    }

    const posicoesAntes = queryClient.getQueryData<PosicaoComCotacao[]>(["portfolio"]) ?? listar.data;
    const idsAntes = posicoesAntes ? new Set(posicoesAntes.map((p) => p.id)) : null;
    setErro(null);
    enviandoRef.current = true;
    criar.mutate(
      {
        tipo,
        ticker: tickerFinal,
        tickerGlobal: ehBdrOuEtfGlobal && tickerGlobal.trim() ? tickerGlobal.trim() : undefined,
        quantidadeMicros,
        precoMedioCentavos,
        moeda: MOEDA_POR_TIPO[tipo],
      },
      {
        onSuccess: (resultado) => {
          enviandoRef.current = false;
          if (resultado.ok) {
            onOpenChange(false);
            const tickerEsperado = ehTesouro ? tickerFinal : tickerFinal.toUpperCase();
            const moedaEsperada = MOEDA_POR_TIPO[tipo];
            const idNovo = idsAntes
              ? (resultado.posicoes ?? []).find((p) => !idsAntes.has(p.id))?.id
              : (() => {
                  const candidatos = (resultado.posicoes ?? []).filter(
                    (p) =>
                      p.tipo === tipo &&
                      p.ticker === tickerEsperado &&
                      p.quantidadeMicros === quantidadeMicros &&
                      p.precoMedioCentavos === precoMedioCentavos &&
                      p.moeda === moedaEsperada,
                  );
                  return candidatos.length === 1 ? candidatos[0].id : undefined;
                })();
            oferecerDesfazer(`${tickerFinal} adicionado.`, async () => {
              if (desfazendoRef.current) return;
              const avisoFalha = "Não foi possível desfazer. Remova o ativo pela edição.";
              if (!idNovo) {
                avisarErro(avisoFalha);
                return;
              }
              const posicoesAtuais = queryClient.getQueryData<PosicaoComCotacao[]>(["portfolio"]);
              const atual = posicoesAtuais?.find((p) => p.id === idNovo);
              if (
                !atual ||
                atual.quantidadeMicros !== quantidadeMicros ||
                atual.precoMedioCentavos !== precoMedioCentavos
              ) {
                avisarErro("Esse ativo mudou depois de adicionado. Remova pela edição, se precisar.");
                return;
              }
              desfazendoRef.current = true;
              try {
                const res = await remover.mutateAsync(idNovo);
                if (!res.ok) {
                  avisarErro(avisoFalha);
                } else {
                  avisarGravado("Adição desfeita.");
                }
              } catch {
                avisarErro(avisoFalha);
              } finally {
                desfazendoRef.current = false;
              }
            });
          }
        },
        onError: () => {
          enviandoRef.current = false;
        },
      },
    );
  }

  return (
    <Dialog open={open} onOpenChange={controlarAbertura}>
      <DialogContent
        initialFocus={ehTesouro ? undefined : ativoInputRef}
        className="max-h-[85vh] overflow-y-auto overflow-x-clip"
      >
        <DialogHeader>
          <DialogTitle>Novo ativo</DialogTitle>
          {valorSugeridoCentavos != null && valorSugeridoCentavos > 0 && (
            <p className="mt-1 font-mono text-xs tabular-nums text-fg-muted">
              Aporte sugerido para a classe: {formatCentavos(valorSugeridoCentavos)}
            </p>
          )}
        </DialogHeader>

        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            lancar();
          }}
        >
          <div className="space-y-1">
            <Label htmlFor="ativo-tipo">Tipo</Label>
            <Select
              value={tipo}
              onValueChange={(v) => {
                if (!v || v === tipo) return;
                // O nome escolhido na busca descrevia o ativo do tipo anterior.
                setTipo(v as TipoAtivo);
                setNomeEscolhido(null);
                limparErro();
              }}
            >
              <SelectTrigger id="ativo-tipo" className="w-full">
                <SelectValue>{(v: TipoAtivo) => TIPO_LABEL[v]}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                {(Object.keys(TIPO_LABEL) as TipoAtivo[]).map((t) => (
                  <SelectItem key={t} value={t}>
                    {TIPO_LABEL[t]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {ehTesouro ? (
            <CamposTesouro
              ref={tesouroRef}
              ticker={tickerTesouro}
              onTicker={(valor) => {
                setTickerTesouro(valor);
                limparErro();
              }}
              invalido={erro?.campo === "tesouro"}
              erroId="novo-ativo-erro"
              erroServidorId={!erro && erroServidor ? "novo-ativo-erro-servidor" : undefined}
            />
          ) : (
            <div className="space-y-1">
              <Label htmlFor="busca-ativo-input">Buscar ativo</Label>
              <BuscaAtivo
                id="busca-ativo-input"
                inputRef={ativoInputRef}
                valor={ticker}
                onValorChange={alterarTicker}
                onEscolher={escolher}
                posicoes={posicoes}
              />
              {nomeEscolhido && <p className="truncate text-xs text-fg-muted">{nomeEscolhido}</p>}
            </div>
          )}

          {ehBdrOuEtfGlobal && (
            <div className="space-y-1">
              <Label htmlFor="ativo-ticker-global">Ativo subjacente (opcional)</Label>
              <Input
                id="ativo-ticker-global"
                placeholder="AAPL"
                value={tickerGlobal}
                onChange={(e) => {
                  setTickerGlobal(e.target.value);
                  if (!criar.isPending) criar.reset();
                }}
              />
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <Label htmlFor="ativo-quantidade">Quantidade</Label>
              <Input
                ref={qtdInputRef}
                id="ativo-quantidade"
                inputMode="decimal"
                placeholder="0"
                className="font-mono tabular-nums"
                value={quantidade}
                onChange={(e) => {
                  setQuantidade(e.target.value);
                  limparErro();
                }}
                aria-invalid={erro?.campo === "quantidade" ? true : undefined}
                aria-describedby={
                  erro?.campo === "quantidade"
                    ? "novo-ativo-erro"
                    : !erro && erroServidor
                      ? "novo-ativo-erro-servidor"
                      : undefined
                }
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="ativo-preco-medio">Preço médio ({MOEDA_POR_TIPO[tipo]})</Label>
              <Input
                ref={precoInputRef}
                id="ativo-preco-medio"
                inputMode="decimal"
                placeholder="0,00"
                className="font-mono tabular-nums"
                value={precoMedio}
                onChange={(e) => {
                  setPrecoMedio(e.target.value);
                  limparErro();
                }}
                aria-invalid={erro?.campo === "preco" ? true : undefined}
                aria-describedby={
                  erro?.campo === "preco"
                    ? "novo-ativo-erro"
                    : !erro && erroServidor
                      ? "novo-ativo-erro-servidor"
                      : undefined
                }
              />
            </div>
          </div>

          {erro && (
            <p id="novo-ativo-erro" role="alert" className="text-sm text-negative">
              {erro.mensagem}
            </p>
          )}
          {erroServidor && (
            <p id="novo-ativo-erro-servidor" role="alert" className="text-sm text-negative">
              {mensagemErroCarteira(erroServidor)}
            </p>
          )}

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              aria-disabled={criar.isPending || undefined}
              onClick={() => controlarAbertura(false)}
            >
              Cancelar
            </Button>
            <Button
              type="submit"
              aria-disabled={criar.isPending || undefined}
              aria-busy={criar.isPending || undefined}
            >
              {criar.isPending ? "Adicionando…" : "Adicionar"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
