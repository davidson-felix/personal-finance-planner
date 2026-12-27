import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { ChevronDown, ChevronRight, CircleAlert } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import {
  useAdicionarRendaExtra,
  useCandidatosRendaExtra,
  useDesfazerRendaExtra,
  useLerRendaExtra,
  useRendaExtraDoMes,
} from "@/hooks/useRendaExtra";
import { usePrivacidade } from "@/hooks/usePrivacidade";
import { ItemReceitaAConfirmar } from "@/components/receitas/ItemReceitaAConfirmar";
import { oferecerDesfazer } from "@/lib/desfazerProtecao";
import { avisarErro, avisarGravado } from "@/lib/feedback";
import { formatCentavos, parseCentavosInput, ORDEM_MESES } from "@/lib/format";
import { mensagemErroOrcamento } from "@/lib/mensagemErroOrcamento";
import type {
  CandidatoRendaExtra,
  LinhaRendaExtraDto,
  ListaRendaExtra,
  ResumoLeituraRendaExtra,
} from "@/types/rendaExtra";

const SEM_LINHAS: LinhaRendaExtraDto[] = [];
const SEM_CANDIDATOS: CandidatoRendaExtra[] = [];

const VAZIO =
  "Nenhuma renda extra neste mês. Adicione uma ou coloque o comprovante na pasta Renda Extra do mês.";

function siglaMes(mes: string): string {
  const num = Number(mes);
  if (Number.isInteger(num) && num >= 1 && num <= 12) {
    return ORDEM_MESES[num - 1];
  }
  return mes.toUpperCase();
}

function textoDoResumo(r: ResumoLeituraRendaExtra): string {
  const novos = `${r.gravados} ${r.gravados === 1 ? "novo" : "novos"}`;
  const conhecidos = `${r.jaConhecidos} ${r.jaConhecidos === 1 ? "já conhecido" : "já conhecidos"}`;
  const aConfirmar = r.aConfirmar && r.aConfirmar > 0 ? `, ${r.aConfirmar} para confirmar` : "";
  return `${novos}, ${conhecidos}${aConfirmar}, ${r.naoLidos.length} sem valor lido`;
}

/** Rendas extras do mês (comprovantes lidos da pasta Renda Extra e entradas manuais). `mes` é 01 a 12. */
export function RendaExtra({ ano, mes, somada }: { ano: string; mes: string; somada?: boolean }) {
  const oculto = usePrivacidade();
  const queryClient = useQueryClient();
  const lista = useRendaExtraDoMes(ano, mes);
  const adicionar = useAdicionarRendaExtra();
  const desfazer = useDesfazerRendaExtra();
  const ler = useLerRendaExtra();
  const candidatosQuery = useCandidatosRendaExtra(ano, mes);

  const [painel, setPainel] = useState<boolean | null>(null);
  const [aberto, setAberto] = useState(false);
  const [descricao, setDescricao] = useState("");
  const [valor, setValor] = useState("");
  const [erro, setErro] = useState<string | null>(null);
  const [campoErro, setCampoErro] = useState<"descricao" | "valor" | null>(null);
  const [resumo, setResumo] = useState<ResumoLeituraRendaExtra | null>(null);
  const [comprovanteParaRemover, setComprovanteParaRemover] = useState<{ id: number; descricao: string; indice: number } | null>(null);
  const [idsExcluindo, setIdsExcluindo] = useState<Set<number>>(() => new Set());
  // Síncrono: o `isPending` só muda no render seguinte e o Enter duplo gravava duas vezes.
  const enviandoRef = useRef(false);
  const lendoRef = useRef(false);
  const desfazendoRef = useRef(new Set<number>());
  const removidosRef = useRef(new Set<number>());
  const restauradasRef = useRef(new Set<number>());
  const botaoAdicionarRef = useRef<HTMLButtonElement>(null);
  const inputDescricaoRef = useRef<HTMLInputElement>(null);
  const inputValorRef = useRef<HTMLInputElement>(null);
  const indiceRemovidoRef = useRef<number | null>(null);
  const botoesRemoverRef = useRef<(HTMLButtonElement | null)[]>([]);
  const indiceCandidatoDecididoRef = useRef<number | null>(null);
  const botoesCandidatosRef = useRef<(HTMLButtonElement | null)[]>([]);

  const linhas = lista.data ?? SEM_LINHAS;
  const totalCentavos = linhas.reduce((acc, l) => acc + l.valorLiquidoCentavos, 0);
  const todosCandidatos = candidatosQuery.data ?? SEM_CANDIDATOS;
  const { candidatosDoMes, candidatosOutrosMeses, mesesOutros } = useMemo(() => {
    const doMes: CandidatoRendaExtra[] = [];
    const outros: CandidatoRendaExtra[] = [];
    for (const c of todosCandidatos) {
      if (c.ano === ano && (c.mes === mes || Number(c.mes) === Number(mes))) {
        doMes.push(c);
      } else {
        outros.push(c);
      }
    }
    const meses = Array.from(new Set(outros.map((c) => `${siglaMes(c.mes)}/${c.ano}`))).join(", ");
    return { candidatosDoMes: doMes, candidatosOutrosMeses: outros, mesesOutros: meses };
  }, [todosCandidatos, ano, mes]);
  const painelAberto = painel ?? (candidatosDoMes.length > 0 || lista.isError);
  const trechoRef = useRef<HTMLButtonElement>(null);
  const estavaAbertoRef = useRef(painelAberto);

  useEffect(() => {
    if (indiceRemovidoRef.current == null) return;
    const idx = indiceRemovidoRef.current;
    indiceRemovidoRef.current = null;
    queueMicrotask(() => {
      if (linhas.length === 0) {
        botaoAdicionarRef.current?.focus();
      } else {
        const alvo = Math.min(idx, linhas.length - 1);
        botoesRemoverRef.current[alvo]?.focus();
      }
    });
  }, [linhas]);

  useEffect(() => {
    if (indiceCandidatoDecididoRef.current == null) return;
    const idx = indiceCandidatoDecididoRef.current;
    indiceCandidatoDecididoRef.current = null;
    queueMicrotask(() => {
      if (candidatosDoMes.length === 0) {
        botaoAdicionarRef.current?.focus();
      } else {
        const alvo = Math.min(idx, candidatosDoMes.length - 1);
        botoesCandidatosRef.current[alvo]?.focus();
      }
    });
  }, [candidatosDoMes]);

  // O painel que fecha sozinho leva junto o botão focado: o foco volta ao trecho, não ao body.
  useEffect(() => {
    const fechou = estavaAbertoRef.current && !painelAberto;
    estavaAbertoRef.current = painelAberto;
    if (!fechou) return;
    queueMicrotask(() => {
      const ativo = document.activeElement;
      if (!ativo || ativo === document.body) trechoRef.current?.focus();
    });
  }, [painelAberto]);

  function fechar() {
    if (enviandoRef.current) return;
    setAberto(false);
    setErro(null);
    setCampoErro(null);
    setDescricao("");
    setValor("");
    // O campo some com o foco dentro dele; o foco volta ao botão que abriu o formulário.
    queueMicrotask(() => botaoAdicionarRef.current?.focus());
  }

  async function gravar() {
    if (enviandoRef.current) return;
    const centavos = parseCentavosInput(valor);
    if (!descricao.trim()) {
      setErro("Digite uma descrição.");
      setCampoErro("descricao");
      inputDescricaoRef.current?.focus();
      return;
    }
    if (centavos == null || !Number.isFinite(centavos) || centavos <= 0) {
      setErro("Digite um valor maior que zero.");
      setCampoErro("valor");
      inputValorRef.current?.focus();
      return;
    }
    enviandoRef.current = true;
    setErro(null);
    setCampoErro(null);
    try {
      await adicionar.mutateAsync({ ano, mes, valorCentavos: centavos, descricao: descricao.trim() });
      enviandoRef.current = false;
      fechar();
    } catch (e: unknown) {
      const msg = mensagemErroOrcamento(e, "Não deu para gravar a renda extra.");
      const msgLower = msg.toLowerCase();
      setErro(msg);
      if (msgLower.includes("valor")) {
        setCampoErro("valor");
        inputValorRef.current?.focus();
      } else if (msgLower.includes("descrição") || msgLower.includes("descricao")) {
        setCampoErro("descricao");
        inputDescricaoRef.current?.focus();
      }
    } finally {
      enviandoRef.current = false;
    }
  }

  function aoTeclar(e: KeyboardEvent) {
    if (e.key === "Enter" && !e.nativeEvent.isComposing && e.keyCode !== 229 && !e.repeat) {
      if (e.target instanceof HTMLInputElement) {
        e.preventDefault();
        void gravar();
      }
    } else if (e.key === "Escape" && !e.nativeEvent.isComposing && e.keyCode !== 229) {
      e.stopPropagation();
      fechar();
    }
  }

  async function lerAgora() {
    if (lendoRef.current) return;
    lendoRef.current = true;
    try {
      setResumo(await ler.mutateAsync());
    } catch (e: unknown) {
      avisarErro(mensagemErroOrcamento(e, "Não deu para ler os comprovantes."));
    } finally {
      lendoRef.current = false;
    }
  }

  function iniciarRemocao(id: number) {
    desfazendoRef.current.add(id);
    setIdsExcluindo((prev) => {
      const next = new Set(prev);
      next.add(id);
      return next;
    });
  }

  function finalizarRemocao(id: number) {
    desfazendoRef.current.delete(id);
    setIdsExcluindo((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
  }

  async function removerManual(id: number, texto: string, centavos: number) {
    if (desfazendoRef.current.has(id)) return;
    iniciarRemocao(id);
    const linhasAntes = queryClient.getQueryData<ListaRendaExtra>(["renda-extra", ano, mes])?.linhas ?? [];
    const idsAntes = new Set(
      linhasAntes
        .filter(
          (l) =>
            l.id !== id &&
            !removidosRef.current.has(l.id) &&
            l.origem === "manual" &&
            l.descricao === texto &&
            l.valorLiquidoCentavos === centavos,
        )
        .map((l) => l.id),
    );
    removidosRef.current.add(id);
    restauradasRef.current.delete(id);
    try {
      await desfazer.mutateAsync(id);
    } catch (e: unknown) {
      removidosRef.current.delete(id);
      indiceRemovidoRef.current = null;
      avisarErro(mensagemErroOrcamento(e, "Não deu para desfazer."));
      return;
    } finally {
      finalizarRemocao(id);
    }
    try {
      let voltando = false;
      let concluiu = false;
      const voltar = async () => {
        if (voltando || concluiu) return;
        voltando = true;
        try {
          const cache = queryClient.getQueryData<ListaRendaExtra>(["renda-extra", ano, mes]);
          const linhasCache = cache?.linhas ?? [];
          const jaExiste = linhasCache.some(
            (l) =>
              l.id !== id &&
              !idsAntes.has(l.id) &&
              !removidosRef.current.has(l.id) &&
              !restauradasRef.current.has(l.id) &&
              l.origem === "manual" &&
              l.descricao === texto &&
              l.valorLiquidoCentavos === centavos,
          );
          if (jaExiste) {
            avisarErro("A renda extra já voltou; nada foi desfeito.");
            return;
          }
          try {
            const criada = await adicionar.mutateAsync({ ano, mes, valorCentavos: centavos, descricao: texto });
            if (criada?.id != null) restauradasRef.current.add(criada.id);
            removidosRef.current.delete(id);
            concluiu = true;
            avisarGravado(`Renda extra «${texto}» voltou.`);
          } catch (e: unknown) {
            avisarErro(mensagemErroOrcamento(e, "Não deu para voltar a renda extra."));
          }
        } finally {
          voltando = false;
        }
      };
      oferecerDesfazer(`Renda extra «${texto}» removida.`, voltar, "toast-orcamento", { empilhar: true });
    } catch {
      // Falha no aviso não impede o desfazer nem vira erro de desfazer.
    }
  }

  async function removerComprovante(id: number, texto: string) {
    if (desfazendoRef.current.has(id)) return;
    iniciarRemocao(id);
    try {
      await desfazer.mutateAsync(id);
      avisarGravado(`Comprovante «${texto}» saiu da receita.`);
    } catch (e: unknown) {
      indiceRemovidoRef.current = null;
      avisarErro(mensagemErroOrcamento(e, "Não deu para desfazer."));
    } finally {
      finalizarRemocao(id);
    }
  }

  const contagemPorDescricao = new Map<string, number>();
  for (const linha of linhas) {
    contagemPorDescricao.set(linha.descricao, (contagemPorDescricao.get(linha.descricao) ?? 0) + 1);
  }
  const vistosPorDescricao = new Map<string, number>();

  return (
    <>
      <button
        ref={trechoRef}
        type="button"
        aria-expanded={painelAberto}
        aria-controls="renda-extra-painel"
        onClick={() => setPainel(!painelAberto)}
        className="inline-flex min-h-11 items-center gap-1 rounded-card text-sm text-fg-muted outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-focus"
      >
        {lista.isError ? (
          <>
            <CircleAlert className="size-4 text-negative" aria-hidden />
            <span>Renda extra: não foi possível ler</span>
          </>
        ) : totalCentavos > 0 ? (
          <span>
            {somada ? "+ " : ""}
            <span className="tabular-nums text-fg">{formatCentavos(totalCentavos)}</span>
            {" de renda extra"}
          </span>
        ) : (
          <span>Renda extra</span>
        )}
        {candidatosDoMes.length > 0 && (
          <span>
            <span aria-hidden="true"> · </span>
            <span className="text-warning">{candidatosDoMes.length} para confirmar</span>
          </span>
        )}
        {painelAberto ? (
          <ChevronDown className="size-4" aria-hidden />
        ) : (
          <ChevronRight className="size-4" aria-hidden />
        )}
      </button>

      {painelAberto && (
        <section
          id="renda-extra-painel"
          aria-label="Renda extra"
          className="flex basis-full flex-col gap-2 border-l border-border pl-4"
        >
          {resumo && (
            <div className="text-sm text-fg-muted" role="status">
              <p>{textoDoResumo(resumo)}</p>
              {resumo.naoLidos.length > 0 && (
                <ul className="mt-1 list-disc pl-5">
                  {resumo.naoLidos.map((n) => (
                    <li key={n.arquivo}>
                      {n.arquivo}: {n.motivo}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {candidatosDoMes.length > 0 && (
            <section
              aria-label="Receitas para confirmar"
              className="flex flex-col gap-2"
            >
              <h3 className="text-sm font-medium text-fg">Para confirmar</h3>
              <ul className="flex flex-col gap-3">
                {candidatosDoMes.map((c, i) => (
                  <li key={c.id}>
                    <ItemReceitaAConfirmar
                      candidato={c}
                      semMoldura
                      primeiroBotaoRef={(el) => {
                        botoesCandidatosRef.current[i] = el;
                      }}
                      aoDecidido={() => {
                        indiceCandidatoDecididoRef.current = i;
                      }}
                    />
                  </li>
                ))}
              </ul>
            </section>
          )}

          {candidatosOutrosMeses.length > 0 && (
            <p className="text-xs text-fg-muted">
              {`Há ${candidatosOutrosMeses.length} para confirmar em outros meses: ${mesesOutros}.`}
            </p>
          )}

          {lista.isError ? (
            <div className="flex flex-wrap items-center gap-3 text-sm text-negative">
              <p role="alert">Não foi possível ler a renda extra deste mês.</p>
              <Button
                variant="ghost"
                className="h-11 px-3"
                aria-disabled={lista.isFetching || undefined}
                aria-busy={lista.isFetching || undefined}
                onClick={() => {
                  if (!lista.isFetching) void lista.refetch();
                }}
              >
                {lista.isFetching ? "Tentando…" : "Tentar de novo"}
              </Button>
            </div>
          ) : lista.isPending ? (
            <p role="status" className="text-sm text-fg-muted">
              Carregando…
            </p>
          ) : linhas.length === 0 ? (
            <p className="text-sm text-fg-muted">{VAZIO}</p>
          ) : (
            <ul className="flex flex-col gap-1">
              {linhas.map((l, i) => {
                const removendo = idsExcluindo.has(l.id);
                const totalHomônimos = contagemPorDescricao.get(l.descricao) ?? 1;
                const posHomonimo = (vistosPorDescricao.get(l.descricao) ?? 0) + 1;
                vistosPorDescricao.set(l.descricao, posHomonimo);
                const sufixoDesambiguacao =
                  totalHomônimos > 1
                    ? oculto
                      ? ` (${posHomonimo} de ${totalHomônimos})`
                      : ` (${posHomonimo} de ${totalHomônimos}, ${formatCentavos(l.valorLiquidoCentavos)})`
                    : "";
                const rotuloRemover = removendo
                  ? `Removendo ${l.descricao}${sufixoDesambiguacao}…`
                  : `Remover ${l.descricao}${sufixoDesambiguacao}`;

                return (
                  <li
                    key={l.id}
                    aria-busy={removendo || undefined}
                    className="flex min-h-11 items-center justify-between gap-3 text-sm"
                  >
                    <span className="min-w-0 truncate text-fg">
                      {l.descricao}
                      <span className="text-fg-muted">
                        <span aria-hidden="true"> · </span>
                        {l.origem === "manual" ? "digitada por você" : "lida de comprovante"}
                      </span>
                    </span>
                    <span className="flex items-center gap-2">
                      <span className="tabular-nums text-fg">{formatCentavos(l.valorLiquidoCentavos)}</span>
                      <Button
                        ref={(el) => {
                          botoesRemoverRef.current[i] = el;
                        }}
                        type="button"
                        variant="ghost"
                        className="h-11 px-3"
                        aria-label={rotuloRemover}
                        aria-disabled={removendo || undefined}
                        aria-busy={removendo || undefined}
                        onClick={() => {
                          if (removendo || desfazendoRef.current.has(l.id)) return;
                          if (l.origem === "manual") {
                            indiceRemovidoRef.current = i;
                            void removerManual(l.id, l.descricao, l.valorLiquidoCentavos);
                          } else {
                            setComprovanteParaRemover({ id: l.id, descricao: l.descricao, indice: i });
                          }
                        }}
                      >
                        {removendo ? "Removendo…" : "Remover"}
                      </Button>
                    </span>
                  </li>
                );
              })}
            </ul>
          )}

          {aberto && (
            <div className="flex flex-wrap items-end gap-2" onKeyDown={aoTeclar}>
              <label htmlFor="renda-extra-descricao" className="flex flex-col gap-1 text-xs text-fg-muted">
                Descrição
                <Input
                  ref={inputDescricaoRef}
                  id="renda-extra-descricao"
                  value={descricao}
                  onChange={(e) => {
                    setDescricao(e.target.value);
                    if (erro) {
                      setErro(null);
                      setCampoErro(null);
                    }
                  }}
                  maxLength={80}
                  autoFocus
                  readOnly={adicionar.isPending}
                  aria-busy={adicionar.isPending || undefined}
                  aria-invalid={campoErro === "descricao" ? "true" : undefined}
                  aria-describedby={campoErro === "descricao" ? "renda-extra-erro" : undefined}
                />
              </label>
              <label htmlFor="renda-extra-valor" className="flex flex-col gap-1 text-xs text-fg-muted">
                Valor
                <Input
                  ref={inputValorRef}
                  id="renda-extra-valor"
                  value={valor}
                  onChange={(e) => {
                    setValor(e.target.value);
                    if (erro) {
                      setErro(null);
                      setCampoErro(null);
                    }
                  }}
                  inputMode="decimal"
                  readOnly={adicionar.isPending}
                  aria-busy={adicionar.isPending || undefined}
                  aria-invalid={campoErro === "valor" ? "true" : undefined}
                  aria-describedby={campoErro === "valor" ? "renda-extra-erro" : undefined}
                />
              </label>
              <Button
                type="button"
                variant="secondary"
                className="h-11 px-3"
                onClick={() => void gravar()}
                aria-disabled={adicionar.isPending || undefined}
                aria-busy={adicionar.isPending || undefined}
              >
                {adicionar.isPending ? "Salvando…" : "Salvar"}
              </Button>
              <Button
                type="button"
                variant="ghost"
                className="h-11 px-3"
                aria-disabled={adicionar.isPending || undefined}
                onClick={fechar}
              >
                Cancelar
              </Button>
              {erro && (
                <p id="renda-extra-erro" role="alert" className="w-full text-sm text-negative">
                  {erro}
                </p>
              )}
            </div>
          )}

          <div className="flex flex-wrap gap-2">
            <Button
              ref={botaoAdicionarRef}
              type="button"
              variant="outline"
              className="h-11 px-3"
              onClick={() => {
                if (aberto) {
                  inputDescricaoRef.current?.focus();
                } else {
                  setAberto(true);
                }
              }}
            >
              Adicionar renda extra
            </Button>
            <Button
              type="button"
              variant="ghost"
              className="h-11 px-3"
              onClick={() => void lerAgora()}
              aria-disabled={ler.isPending || undefined}
              aria-busy={ler.isPending || undefined}
            >
              {ler.isPending ? "Lendo comprovantes…" : "Ler comprovantes agora"}
            </Button>
          </div>
        </section>
      )}

      <ConfirmDialog
        open={comprovanteParaRemover != null}
        onOpenChange={(aberto) => {
          if (!aberto) setComprovanteParaRemover(null);
        }}
        title="Remover comprovante?"
        description={`O comprovante «${comprovanteParaRemover?.descricao ?? ""}» sai da receita deste mês. O arquivo continua na pasta, mas a leitura não o traz de volta.`}
        confirmLabel="Remover"
        onConfirm={() => {
          if (comprovanteParaRemover) {
            indiceRemovidoRef.current = comprovanteParaRemover.indice;
            void removerComprovante(comprovanteParaRemover.id, comprovanteParaRemover.descricao);
          }
        }}
      />
    </>
  );
}
