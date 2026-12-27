import { memo, useEffect, useId, useRef } from "react";
import { Check, CircleCheck } from "lucide-react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { useDataSave } from "@/hooks/useContas";
import { useFileOpen } from "@/hooks/useArquivos";
import { oferecerDesfazer } from "@/lib/desfazerProtecao";
import { avisarErro } from "@/lib/feedback";
import { CurrencyCell } from "@/components/currency-cell/CurrencyCell";
import { diasAteVencimento, valorExibido } from "@/lib/contas";
import { diaSemanaAbreviado, formatCentavos, formatVencimento } from "@/lib/format";
import { valorDevido } from "@/lib/faixas";
import type { ContaSaida } from "@/types/domain";
import { usePrivacidade } from "@/hooks/usePrivacidade";
import { estadoDaConta } from "./EstadoConta";

const DATA_ISO = /^(\d{4})-(\d{2})-(\d{2})$/;

function formatarPrazoLinha1(textoEstado: string, vencimento: string | null): string {
  if (!vencimento) return textoEstado;
  const partes = DATA_ISO.exec(vencimento);
  if (!partes) return textoEstado;
  const [, , mesStr, diaStr] = partes;
  const diaSemana = diaSemanaAbreviado(vencimento);
  return `${textoEstado} · ${diaSemana} ${diaStr}/${mesStr}`;
}

const BOTAO_SECUNDARIO =
  "inline-flex h-8.5 items-center justify-center gap-1.5 rounded-md px-3 text-rotulo font-medium text-fg-muted whitespace-nowrap transition-colors hover:bg-surface-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta aria-disabled:cursor-not-allowed aria-disabled:opacity-50";

export interface ContaMarcadaPaga {
  id: string;
  nome: string;
  valorCentavos: number | null;
  desfazer: () => Promise<void>;
}

/**
 * Bloco central da Visão Geral no padrão Opção 6 (Conta da Vez):
 * faixa centralizada sobre fundo OLED com prazo -> nome -> valor -> ações.
 *
 * Os botões usam `aria-disabled` em vez de `disabled` durante a gravação para o foco não
 * cair no `body` quando o bloco troca para a próxima conta.
 */
export const ProximaAcaoCard = memo(function ProximaAcaoCard({
  conta,
  hoje = new Date(),
  totalDoMes,
  nomeMes,
  podePular = false,
  aoPular,
  aoMarcarPaga,
  aoLimparUltimoPago,
}: {
  conta: ContaSaida | null;
  hoje?: Date;
  /** Contas do mês, para o texto de «tudo pago». */
  totalDoMes?: number;
  nomeMes?: string;
  /** Há outra pendente para virar a da vez. */
  podePular?: boolean;
  aoPular?: (id: string) => void;
  aoMarcarPaga?: (pago: ContaMarcadaPaga) => void;
  aoLimparUltimoPago?: (id: string) => void;
}) {
  usePrivacidade();
  const dataSave = useDataSave();
  // Mutação própria do Desfazer: no mesmo `useMutation` ele trocaria os callbacks da marcação em voo e calaria o erro dela.
  const desfazerSave = useDataSave();
  const fileOpen = useFileOpen();
  const acabouDeMarcar = useRef(false);
  // Guarda síncrona: o `isPending` só muda no render seguinte, e dois Enter seguidos pagariam duas vezes.
  const marcando = useRef(false);
  const botaoPagar = useRef<HTMLButtonElement>(null);
  const tituloTudoPago = useRef<HTMLHeadingElement>(null);
  // O botão diz qual conta paga e quanto: a troca de conta não passa calada no leitor de tela.
  const idNome = useId();
  const idValor = useId();

  const documento = conta ? (conta.arquivos.find((a) => a.tipo === "documento") ?? conta.arquivos[0]) : undefined;
  const gravando = dataSave.isPending;
  const semPdf = documento == null;

  // Foco inicial só se ninguém tem o foco: abrir a aba não rouba o Tab de quem já navega.
  useEffect(() => {
    if (document.activeElement == null || document.activeElement === document.body) botaoPagar.current?.focus();
  }, []);

  useEffect(() => {
    if (!acabouDeMarcar.current) return;
    // Consome a marca no primeiro render seguinte: só a ação de quem usa (marcar ou pular) move o foco.
    acabouDeMarcar.current = false;
    if (document.activeElement != null && document.activeElement !== document.body) return;
    // O `key={conta.id}` remonta o bloco para refazer a animação; o foco volta ao botão da conta nova.
    if (conta != null) botaoPagar.current?.focus();
    // Paga a última, o foco fica no aviso de «tudo pago», que tem a saída para o Extrato.
    else tituloTudoPago.current?.focus();
  }, [conta]);

  function pular(id: string) {
    acabouDeMarcar.current = true;
    aoPular?.(id);
  }

  function marcarPaga() {
    if (conta == null || marcando.current) return;
    const alvo = conta;
    const valorPago = valorExibido(alvo, hoje);
    marcando.current = true;
    acabouDeMarcar.current = true;
    dataSave.mutate(
      { id: alvo.id, patch: { status: "pago" } },
      {
        onSettled: () => {
          marcando.current = false;
        },
        onSuccess: () => {
          const desfazerFn = () => {
            aoLimparUltimoPago?.(alvo.id);
            return desfazerSave
              .mutateAsync({ id: alvo.id, patch: { status: "" } })
              .then(() => undefined)
              .catch((erro) => avisarErro(`Não foi possível desfazer: ${erro}`));
          };
          oferecerDesfazer(`${alvo.entidadeNome} marcada como paga.`, desfazerFn);
          aoMarcarPaga?.({
            id: alvo.id,
            nome: alvo.entidadeNome,
            valorCentavos: valorPago,
            desfazer: desfazerFn,
          });
        },
        onError: (erro) => {
          acabouDeMarcar.current = false;
          toast.error(`Não foi possível marcar como paga: ${erro}`);
        },
      },
    );
  }

  function abrirPdf() {
    if (documento == null || fileOpen.isPending) return;
    fileOpen.mutate(documento.caminho, {
      onSuccess: (resultado) => {
        if (!resultado.ok) toast.error(resultado.erro ?? "Não foi possível abrir o arquivo.");
      },
      onError: (erro) => toast.error(`Não foi possível abrir o arquivo: ${erro}`),
    });
  }

  if (conta == null) {
    if (!totalDoMes) return null;
    return (
      <section
        aria-label="Conta da vez"
        className="border-b border-hairline px-7 py-6 text-center"
      >
        <div className="mx-auto flex w-full max-w-container-foco flex-col items-center gap-2.5">
          <CircleCheck className="size-5 text-positive" aria-hidden="true" />
          <h2
            ref={tituloTudoPago}
            tabIndex={-1}
            className="rounded-sm text-bill-name font-semibold leading-tight tracking-tight text-fg text-balance focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta"
          >
            Nada para pagar agora
          </h2>
          <p className="text-rotulo text-fg-muted">
            As {totalDoMes} contas de {nomeMes?.toLowerCase()} estão pagas. A próxima aparece quando o PDF chegar.
          </p>
          <div className="mt-1.5">
            <Link
              to="/extrato"
              className="inline-flex h-8.5 items-center justify-center rounded-md border border-esmeralda-border bg-esmeralda-bg px-3.5 text-rotulo font-semibold text-esmeralda-fg transition-colors hover:border-esmeralda-border-hover hover:bg-esmeralda-bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta"
            >
              Ver todas no Extrato
            </Link>
          </div>
        </div>
      </section>
    );
  }

  const { tom, texto } = estadoDaConta(conta, hoje);
  const ehAmanha = conta.vencimento ? diasAteVencimento(conta.vencimento, hoje) === 1 : false;
  const corPrazo = tom === "atrasada" ? "text-negative" : tom === "hoje" || ehAmanha ? "text-warning" : "text-fg-muted";

  const devido = valorDevido(conta.faixas, hoje);
  const temDesconto = devido != null && devido.economiaSePagarHoje > 0 && devido.faixaAtual.ate != null;
  const ateHoje = temDesconto && devido.faixaAtual.ate === hojeIso(hoje);
  const ateAmanha = temDesconto && diasAteVencimento(devido.faixaAtual.ate!, hoje) === 1;
  const ateTexto = !temDesconto
    ? ""
    : ateHoje
      ? "até hoje"
      : ateAmanha
        ? "até amanhã"
        : `até ${formatVencimento(devido.faixaAtual.ate)}`;

  return (
    <section
      key={conta.id}
      aria-label="Conta da vez"
      className="animate-entra border-b border-hairline px-7 py-6 text-center"
    >
      <div className="mx-auto flex w-full max-w-container-foco flex-col items-center gap-2.5">
        <p className={`text-rotulo ${corPrazo}`}>
          {formatarPrazoLinha1(texto, conta.vencimento)}
        </p>
        <h2
          id={idNome}
          className="text-bill-name font-semibold leading-tight tracking-tight text-fg text-balance"
        >
          {conta.entidadeNome}
        </h2>
        <div className="text-bill-amount font-semibold leading-none tracking-tight tabular-nums text-fg">
          <CurrencyCell id={idValor} centavos={valorExibido(conta, hoje)} />
        </div>
        {temDesconto && (
          <p className="text-selo text-positive">
            −<span className="tabular-nums">{formatCentavos(devido.economiaSePagarHoje)}</span> {ateTexto}
          </p>
        )}
        <div className="mt-1.5 flex flex-wrap items-center justify-center gap-2">
          <button
            ref={botaoPagar}
            type="button"
            onClick={marcarPaga}
            aria-disabled={gravando}
            aria-keyshortcuts="Enter"
            aria-describedby={`${idNome} ${idValor}`}
            aria-label={`Pagar ${conta.entidadeNome}`}
            className="inline-flex h-8.5 items-center justify-center gap-1.5 rounded-md border border-esmeralda-border bg-esmeralda-bg px-3.5 text-rotulo font-semibold text-esmeralda-fg whitespace-nowrap transition-colors hover:border-esmeralda-border-hover hover:bg-esmeralda-bg-hover active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
          >
            <Check className="size-3.5" aria-hidden="true" />
            <span>Pagar</span>
          </button>
          {!semPdf && (
            <button
              type="button"
              onClick={abrirPdf}
              aria-label={`Abrir PDF de ${conta.entidadeNome}`}
              className={BOTAO_SECUNDARIO}
            >
              PDF
            </button>
          )}
          {podePular && aoPular && (
            <button
              type="button"
              onClick={() => pular(conta.id)}
              aria-label={`Pular ${conta.entidadeNome} por agora`}
              className={BOTAO_SECUNDARIO}
            >
              Pular
            </button>
          )}
        </div>
      </div>
    </section>
  );
});

function hojeIso(hoje: Date): string {
  const m = String(hoje.getMonth() + 1).padStart(2, "0");
  const d = String(hoje.getDate()).padStart(2, "0");
  return `${hoje.getFullYear()}-${m}-${d}`;
}
