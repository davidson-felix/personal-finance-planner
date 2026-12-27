import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronRight, CircleAlert, Pencil } from "lucide-react";
import { Input } from "@/components/ui/input";
import { useOrcamentoReceitaSave } from "@/hooks/useOrcamento";
import { usePrivacidade } from "@/hooks/usePrivacidade";
import { normalizarSiglaMes } from "@/hooks/useRenda";
import { converterMesParaNumero } from "@/components/periodo/gradeMeses";
import { formatCentavos, formatCentavosInput, MESES_LABEL, mesPorExtenso, parseCentavosInput } from "@/lib/format";
import { mensagemErroOrcamento } from "@/lib/mensagemErroOrcamento";
import type { ContaDoMes, ItemVencimento, PedeVoce } from "@/lib/orcamento";
import { juntarNomes } from "./juntarNomes";

const ERRO_ID = "receita-prevista-erro";
const FALHA_ID = "receita-prevista-falha";
const ESTILO_DESABILITADO = "aria-disabled:opacity-50 aria-disabled:cursor-not-allowed";

/**
 * Salva só no Enter ou no botão; Esc e campo vazio cancelam (vazio sem receita pede o valor). `primario`
 * é o caso sem receita: o Salvar vira a ação principal da tela (N1).
 * Durante a gravação nada fica `disabled` (o foco cairia no body): o campo é
 * `readOnly`, o botão `aria-disabled`, e o segundo Enter/clique é ignorado.
 */
function InputReceita({
  valorAtual,
  onSalvar,
  onCancelar,
  salvando,
  focarAoAbrir,
  primario,
  falha,
  onLimparFalha,
}: {
  valorAtual: number | null;
  onSalvar: (centavos: number) => void;
  onCancelar?: () => void;
  salvando: boolean;
  /** `autoFocus` só quando o input aparece por clique (B1). */
  focarAoAbrir?: boolean;
  primario?: boolean;
  falha?: string | null;
  onLimparFalha?: () => void;
}) {
  const [texto, setTexto] = useState(() => formatCentavosInput(valorAtual));
  const [erro, setErro] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  function confirmar() {
    if (salvando) return;
    const centavos = parseCentavosInput(texto);
    if (Number.isNaN(centavos)) {
      setErro("Valor inválido");
      inputRef.current?.focus();
      return;
    }
    // Sem "Cancelar" (ainda não há receita), vazio não tem o que cancelar: o clique ficava mudo.
    if (centavos === null && !onCancelar) {
      setErro("Digite a receita do mês, ex.: 5.000,00");
      inputRef.current?.focus();
      return;
    }
    if (centavos !== null && centavos <= 0) {
      setErro("Digite uma receita mensal maior que zero.");
      inputRef.current?.focus();
      return;
    }
    setErro(null);
    if (centavos === null || centavos === valorAtual) {
      onCancelar?.();
      return;
    }
    onSalvar(centavos);
  }

  const erroAtivo = erro != null || Boolean(falha);
  const descritoPor = [erro ? ERRO_ID : null, falha ? FALHA_ID : null].filter(Boolean).join(" ") || undefined;

  return (
    <div
      className="flex flex-col gap-1"
      onKeyDown={(e) => {
        if (e.key === "Escape" && !e.nativeEvent.isComposing && e.keyCode !== 229 && onCancelar) {
          e.stopPropagation();
          if (!salvando) onCancelar();
        }
      }}
    >
      <div className="flex items-center gap-2">
        <Input
          ref={inputRef}
          inputMode="decimal"
          placeholder="0,00"
          autoFocus={focarAoAbrir}
          aria-label="Receita mensal prevista"
          className="h-11 w-32 text-right tabular-nums"
          aria-invalid={erroAtivo || undefined}
          aria-describedby={descritoPor}
          value={texto}
          readOnly={salvando}
          aria-busy={salvando || undefined}
          onChange={(e) => {
            setTexto(e.target.value);
            if (erro) setErro(null);
            onLimparFalha?.();
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing && e.keyCode !== 229 && !e.repeat) confirmar();
          }}
        />
        <button
          type="button"
          className={
            primario
              ? `h-11 rounded-card bg-cta px-4 text-sm font-medium text-cta-foreground outline-none hover:bg-cta-hover focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2 focus-visible:ring-offset-bg ${ESTILO_DESABILITADO}`
              : `inline-flex h-11 items-center rounded-card px-3 text-sm text-fg-muted outline-none hover:bg-surface-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-focus ${ESTILO_DESABILITADO}`
          }
          aria-disabled={salvando || undefined}
          onClick={confirmar}
        >
          {salvando ? "Salvando…" : primario ? "Salvar receita" : "Salvar"}
        </button>
        {onCancelar && (
          <button
            type="button"
            className={`inline-flex h-11 items-center rounded-card px-3 text-sm text-fg-muted outline-none hover:bg-surface-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-focus ${ESTILO_DESABILITADO}`}
            aria-disabled={salvando || undefined}
            onClick={() => !salvando && onCancelar()}
          >
            Cancelar
          </button>
        )}
      </div>
      {erro && (
        <p id={ERRO_ID} role="alert" className="text-xs text-negative">
          {erro}
        </p>
      )}
    </div>
  );
}

/** «dia 29» no mês da lista; «5 de novembro» quando a conta vence em outro mês. */
export function quandoVence(vencimento: string, mes: string): string {
  const [, mm, dd] = vencimento.split("-").map(Number);
  return mm === converterMesParaNumero(mes) ? `dia ${dd}` : `${dd} de ${mesPorExtenso(mm)}`;
}

function textoProxima(proxima: ItemVencimento | null, diasAteProxima: number | null, mes: string, nomeMes: string): string {
  if (!proxima?.vencimento) return `Nada mais vence em ${nomeMes}.`;
  const dias = diasAteProxima == null ? "" : ` (em ${diasAteProxima} ${diasAteProxima === 1 ? "dia" : "dias"})`;
  return `Próxima: ${proxima.linha.categoria}, ${quandoVence(proxima.vencimento, mes)}${dias}`;
}

/**
 * N1 da aba (plano-redesenho-orcamentos.md §3.1): o valor sem destino é o único número grande; ao
 * lado, a próxima conta; embaixo, a receita e o botão «pedem você», que leva à primeira categoria que
 * pede ação. Sem receita, a ação principal é informá-la. Valores por `formatCentavos`, que respeita
 * o modo privacidade.
 */
export function TopoOrcamento({
  receitaCentavos,
  receitaBaseCentavos,
  receitaPrevistaCentavos,
  origemReceita = null,
  receitaEditavel = true,
  semContrachequeNoPassado = false,
  conta,
  pedem,
  proxima,
  diasAteProxima,
  mes,
  onIrPara,
  rendaExtra,
}: {
  receitaCentavos: number | null;
  /** Receita sem a renda extra: é a exibida na linha de receita. Sem ela, vale `receitaCentavos`. */
  receitaBaseCentavos?: number | null;
  /** Receita mensal prevista pura (sem extras): é a que o campo de edição abre e grava. */
  receitaPrevistaCentavos?: number | null;
  /** De onde vem a receita («do contracheque de pagamento», «prevista»); ausente quando não se sabe. */
  origemReceita?: string | null;
  /** Falso quando a receita vem do contracheque de pagamento: editar a prevista não mudaria o valor mostrado. */
  receitaEditavel?: boolean;
  /** Mês passado sem contracheque: não pede receita prevista que não vai valer. */
  semContrachequeNoPassado?: boolean;
  /** `contaDoMes`; null sem receita. */
  conta: ContaDoMes | null;
  pedem: PedeVoce[];
  proxima: ItemVencimento | null;
  diasAteProxima: number | null;
  /** Chave de três letras do mês da lista (OUT). */
  mes: string;
  onIrPara: (categoria: string) => void;
  rendaExtra?: ReactNode;
}) {
  usePrivacidade();
  const [editando, setEditando] = useState(false);
  const lapisRef = useRef<HTMLButtonElement>(null);
  // Fechar a edição (salvar, Cancelar ou Esc) desmonta o campo que tinha o foco: devolve ao lápis,
  // que também é o destino depois da 1ª receita (o bloco "sem receita" some).
  const [devolverAoLapis, setDevolverAoLapis] = useState(false);
  // Síncrono: o `isPending` da mutation só chega no render seguinte e não pega Enter duplo.
  const gravando = useRef(false);
  const receitaSave = useOrcamentoReceitaSave();
  const siglaMes = normalizarSiglaMes(mes);
  const nomeMes = siglaMes ? MESES_LABEL[siglaMes].toLowerCase() : mes;

  const falha =
    typeof receitaSave.variables === "object" && receitaSave.variables?.desfazendo
      ? null
      : receitaSave.isError
        ? mensagemErroOrcamento(receitaSave.error, "Falha ao salvar receita")
        : receitaSave.data && !receitaSave.data.ok
          ? mensagemErroOrcamento(receitaSave.data.erro ?? "", "Não foi possível salvar a receita")
          : null;

  useEffect(() => {
    setEditando(false);
    setDevolverAoLapis(false);
  }, [mes]);

  useEffect(() => {
    if (!receitaEditavel) {
      setEditando(false);
      setDevolverAoLapis(false);
    }
  }, [receitaEditavel]);

  useEffect(() => {
    if (!devolverAoLapis) return;
    if (lapisRef.current) {
      setDevolverAoLapis(false);
      const ativo = document.activeElement;
      if (!ativo || ativo === document.body) lapisRef.current.focus();
    } else if (!receitaEditavel || semContrachequeNoPassado) {
      setDevolverAoLapis(false);
    }
  }, [devolverAoLapis, editando, receitaCentavos, receitaEditavel, semContrachequeNoPassado]);

  function salvar(centavos: number) {
    if (gravando.current) return;
    gravando.current = true;
    receitaSave.mutate(centavos, {
      onSettled: () => {
        gravando.current = false;
      },
      onSuccess: (r) => {
        if (!r.ok) return;
        setDevolverAoLapis(true);
        setEditando(false);
      },
    });
  }

  function limparFalha() {
    if (!receitaSave.isPending) receitaSave.reset?.();
  }

  function cancelar() {
    if (gravando.current) return;
    limparFalha();
    setDevolverAoLapis(true);
    setEditando(false);
  }

  const nomesPedem = pedem.map((p) => p.categoria);
  const textoPedem =
    pedem.length === 1
      ? `Uma coisa pede você: ${nomesPedem[0]}`
      : `${pedem.length} coisas pedem você: ${juntarNomes(nomesPedem)}`;

  return (
    <section aria-labelledby="orc-topo" className="flex flex-col gap-3 pb-6">
      <h2 id="orc-topo" className="sr-only">
        Resumo do mês
      </h2>

      {receitaCentavos == null || conta == null ? (
        semContrachequeNoPassado ? (
          <>
            <p className="text-sm text-fg">Sem contracheque de pagamento de {nomeMes}. Sem salário conhecido, não há valor sem destino.</p>
            {rendaExtra && <div className="flex flex-wrap items-center gap-2 text-sm text-fg-muted">{rendaExtra}</div>}
          </>
        ) : (
          <>
            <p className="text-sm text-fg">Informe sua receita mensal para ver quanto fica sem destino.</p>
            <InputReceita
              valorAtual={null}
              salvando={receitaSave.isPending}
              onSalvar={salvar}
              falha={falha}
              onLimparFalha={limparFalha}
              primario
            />
            {rendaExtra && <div className="flex flex-wrap items-center gap-2 text-sm text-fg-muted">{rendaExtra}</div>}
          </>
        )
      ) : (
        <>
          <div className="flex flex-wrap items-baseline gap-x-6 gap-y-1">
            {conta.semDestino >= 0 ? (
              <p className="flex items-baseline gap-3 text-fg">
                <span className="text-4xl font-semibold tabular-nums tracking-tight">{formatCentavos(conta.semDestino)}</span>
                {" "}
                <span className="text-base text-fg-muted">sem destino</span>
              </p>
            ) : (
              <p className="flex items-baseline gap-3 text-negative">
                <CircleAlert className="size-6 self-center" aria-hidden />
                <span className="text-4xl font-semibold tabular-nums tracking-tight">{formatCentavos(-conta.semDestino)}</span>
                {" "}
                <span className="text-base">destinados além da receita</span>
              </p>
            )}
            <p className="text-sm text-fg">{textoProxima(proxima, diasAteProxima, mes, nomeMes)}</p>
          </div>

          <div className="flex min-h-11 flex-wrap items-center gap-x-2 gap-y-2 text-sm text-fg-muted">
            {editando && receitaEditavel ? (
              <InputReceita
                valorAtual={
                  receitaPrevistaCentavos !== undefined
                    ? receitaPrevistaCentavos
                    : receitaBaseCentavos !== undefined
                      ? receitaBaseCentavos
                      : receitaCentavos
                }
                salvando={receitaSave.isPending}
                focarAoAbrir
                onSalvar={salvar}
                onCancelar={cancelar}
                falha={falha}
                onLimparFalha={limparFalha}
              />
            ) : (
              <>
                <span>
                  receita{origemReceita ? ` ${origemReceita}` : ""}{" "}
                  <span className="tabular-nums text-fg">
                    {formatCentavos(receitaBaseCentavos !== undefined && receitaBaseCentavos !== null ? receitaBaseCentavos : receitaCentavos)}
                  </span>
                </span>
                {receitaEditavel && (
                  <button
                    ref={lapisRef}
                    type="button"
                    aria-label="Editar receita"
                    title="Editar receita"
                    className="-my-2 inline-flex size-11 items-center justify-center rounded-card text-fg-muted outline-none hover:bg-surface-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-focus"
                    onClick={() => setEditando(true)}
                  >
                    <Pencil className="size-3.5" />
                  </button>
                )}
              </>
            )}
            {rendaExtra}
          </div>
        </>
      )}

      {pedem.length === 0 ? (
        <p className="text-sm text-fg-muted">Nada pede você em {nomeMes}.</p>
      ) : (
        <button
          type="button"
          className="inline-flex min-h-11 w-fit items-center gap-1 rounded-card text-left text-sm font-medium text-cta outline-none hover:underline focus-visible:ring-2 focus-visible:ring-focus"
          onClick={() => onIrPara(pedem[0].categoria)}
        >
          {textoPedem}
          <ChevronRight className="size-4" aria-hidden />
        </button>
      )}

      {falha && (
        <p id={FALHA_ID} role="alert" className="text-xs text-negative">
          {falha}
        </p>
      )}
    </section>
  );
}
