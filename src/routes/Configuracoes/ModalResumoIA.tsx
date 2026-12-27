import { useRef, useState } from "react";
import { cn } from "cn";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useAlternarCamada, useGravarResumoIA, useResumoIAPrevia } from "@/hooks/useProtecao";
import { usePinParaExportar } from "@/hooks/usePinParaExportar";
import { usePrivacidade } from "@/hooks/usePrivacidade";
import { useSegurancaRead } from "@/hooks/useSeguranca";
import { avisarGravado } from "@/lib/feedback";
import { formatCentavos, formatPercentualBp } from "@/lib/format";
import { comoErroDeProtecao } from "@/lib/tauri";
import type { ProtecaoErro, ResumoIADto } from "@/types/protecao";
import { BOTAO_DANGER, BOTAO_PRIMARIO, BOTAO_SECUNDARIO, useAgendarTimeoutFoco } from "./SecaoConfig";

const ID_BTN_GRAVAR = "resumo-btn-gravar";
const ID_BTN_DESLIGAR = "resumo-btn-desligar";

export interface ModalResumoIAProps {
  aberto: boolean;
  /** Camada já ligada: o botão atualiza o arquivo em vez de ligar. */
  jaLigada: boolean;
  /** Botão que abriu o diálogo: recebe o foco de volta ao fechar. */
  idDoGatilho: string;
  aoAbrirCarteira: () => void;
  aoFechar: () => void;
  aoDesligar?: (pin?: string) => Promise<void> | void;
}

function Previa({ resumo }: { resumo: ResumoIADto }) {
  // O hook re-renderiza a tabela quando o olho do cabeçalho troca; a máscara vem de `formatCentavos`.
  const oculto = usePrivacidade();
  return (
    <div className="space-y-3">
      <div>
        <div className="text-xs text-fg-muted">Patrimônio total</div>
        <div className="font-mono text-lg tabular-nums text-fg">{formatCentavos(resumo.patrimonioTotalCentavosBrl)}</div>
      </div>
      <table className="w-full text-xs">
        <caption className="pb-1 text-left text-fg-muted">Por classe</caption>
        <tbody>
          {resumo.porClasse.map((item) => (
            <tr key={item.classe} className="border-t border-border">
              <th scope="row" className="py-1 text-left font-normal text-fg">
                {item.classe}
              </th>
              <td className="py-1 text-right font-mono tabular-nums text-fg">{formatCentavos(item.totalCentavosBrl)}</td>
              <td className="w-16 py-1 text-right font-mono tabular-nums text-fg-muted">{formatPercentualBp(item.percentualBp)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {resumo.porDestino.length > 0 ? (
        <table className="w-full text-xs">
          <caption className="pb-1 text-left text-fg-muted">Por destino</caption>
          <tbody>
            {resumo.porDestino.map((item) => (
              <tr key={item.destino} className="border-t border-border">
                <th scope="row" className="py-1 text-left font-normal text-fg">
                  {item.destino}
                </th>
                <td className="py-1 text-right font-mono tabular-nums text-fg">{formatCentavos(item.totalCentavosBrl)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="text-xs text-fg-muted">Por destino: sem dados ainda.</p>
      )}
      {resumo.metasProgresso.length > 0 ? (
        <table className="w-full text-xs">
          <caption className="pb-1 text-left text-fg-muted">Metas</caption>
          <tbody>
            {resumo.metasProgresso.map((meta) => (
              <tr key={meta.metaId} className="border-t border-border">
                <th scope="row" className="py-1 text-left font-normal text-fg">
                  {meta.metaNome}
                </th>
                <td className="py-1 text-right font-mono tabular-nums text-fg">
                  {formatCentavos(meta.valorAtualCentavos)} de {formatCentavos(meta.valorAlvoCentavos)}
                </td>
                <td className="w-16 py-1 text-right font-mono tabular-nums text-fg-muted">{formatPercentualBp(meta.percentualConcluidoBp)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="text-xs text-fg-muted">Metas: sem dados ainda.</p>
      )}
      <details className="text-xs">
        <summary className="cursor-pointer text-fg-muted min-h-6 inline-flex items-center outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus">
          Ver JSON exato
        </summary>
        {oculto ? (
          <p className="mt-1 text-fg-muted">Mostre os valores no cabeçalho para ver o JSON.</p>
        ) : (
          <pre className="mt-1 rounded-lg border border-border bg-surface p-2 font-mono break-all whitespace-pre-wrap text-fg">
            {JSON.stringify(resumo, null, 2)}
          </pre>
        )}
      </details>
    </div>
  );
}

/** Prévia do resumo para IA (P8 §5.4): o que será gravado, em tabela, antes de ligar a camada. */
export function ModalResumoIA({ aberto, jaLigada, idDoGatilho, aoAbrirCarteira, aoFechar, aoDesligar }: ModalResumoIAProps) {
  const previa = useResumoIAPrevia(aberto);
  const gravar = useGravarResumoIA();
  const alternar = useAlternarCamada();
  const { data: seguranca } = useSegurancaRead();
  const { executarComPin, dialogoPin } = usePinParaExportar({ idDoGatilho: ID_BTN_GRAVAR });
  // Síncrono: o `isPending` só chega no render seguinte e não pega Enter duplo.
  const emVoo = useRef(false);
  const agendarFoco = useAgendarTimeoutFoco();
  const [gravando, setGravando] = useState(false);
  const [desligando, setDesligando] = useState(false);
  const [erro, setErro] = useState<ProtecaoErro | null>(null);

  function fechar() {
    // Esc e o X não fecham com o Rust gravando: o resultado ficaria sem ninguém para mostrar.
    if (emVoo.current) return;
    setErro(null);
    aoFechar();
    agendarFoco(() => document.getElementById(idDoGatilho)?.focus());
  }

  function confirmar() {
    if (emVoo.current) return;
    emVoo.current = true;
    setGravando(true);
    setErro(null);
    executarComPin((pin) => gravar.mutateAsync({ pin }), { idDoGatilho: ID_BTN_GRAVAR })
      .then((resultado) => {
        if (!resultado) {
          agendarFoco(() => document.getElementById(ID_BTN_GRAVAR)?.focus());
          return;
        }
        avisarGravado(jaLigada ? "Resumo atualizado." : "Resumo ligado e gravado.");
        emVoo.current = false;
        fechar();
      })
      .catch((falha: unknown) => setErro(comoErroDeProtecao(falha)))
      .finally(() => {
        gravar.reset();
        emVoo.current = false;
        setGravando(false);
      });
  }

  function desligar() {
    if (emVoo.current) return;
    emVoo.current = true;
    setDesligando(true);
    setErro(null);
    executarComPin(
      async (pin) => {
        if (aoDesligar) {
          await aoDesligar(pin);
        } else {
          await alternar.mutateAsync({ camada: "resumoIA", ativar: false, pin });
          avisarGravado("Resumo para IA: desligado. Arquivo apagado.");
        }
        return true;
      },
      {
        idDoGatilho: ID_BTN_DESLIGAR,
        forcar: seguranca?.ativo !== false,
        titulo: "Digite o PIN para desligar o resumo",
        rotuloConfirmar: "Desligar",
      },
    )
      .then((resultado) => {
        if (resultado === null) {
          agendarFoco(() => document.getElementById(ID_BTN_DESLIGAR)?.focus());
          return;
        }
        emVoo.current = false;
        fechar();
      })
      .catch((falha: unknown) => setErro(comoErroDeProtecao(falha)))
      .finally(() => {
        alternar.reset();
        emVoo.current = false;
        setDesligando(false);
      });
  }

  const resumo = previa.data;
  const vazia = resumo !== undefined && resumo.patrimonioTotalCentavosBrl === 0 && resumo.porClasse.length === 0;
  const podeGravar = Boolean(resumo && !vazia);
  const emOperacao = gravando || gravar.isPending || desligando || alternar.isPending;

  return (
    <Dialog open={aberto} onOpenChange={(abrir) => !abrir && fechar()}>
      <DialogContent className="max-h-[85vh] overflow-y-auto overflow-x-clip sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Resumo para IA</DialogTitle>
          <DialogDescription>
            Só totais por classe. Sem ativos, contas, CPF nem valor por posição. Confira abaixo o que vai para o arquivo.
          </DialogDescription>
        </DialogHeader>
        {previa.isPending && (
          <p role="status" aria-live="polite" className="text-sm text-fg-muted">
            Carregando…
          </p>
        )}
        {previa.isError && (
          <p role="alert" className="text-sm text-negative">
            {previa.error.mensagem}
          </p>
        )}
        {resumo && vazia && (
          <div className="space-y-3">
            <p className="text-sm text-fg-muted">Sem posições para resumir.</p>
            <button type="button" onClick={aoAbrirCarteira} className={BOTAO_PRIMARIO}>
              Abrir Carteira
            </button>
          </div>
        )}
        {resumo && !vazia && <Previa resumo={resumo} />}
        {erro && (
          <p role="alert" className="text-xs text-negative">
            {erro.mensagem}
          </p>
        )}
        {(podeGravar || jaLigada) && (
          <div className="flex flex-wrap items-center justify-end gap-3">
            {jaLigada && (
              <button
                type="button"
                id={ID_BTN_DESLIGAR}
                aria-disabled={emOperacao || undefined}
                aria-busy={(desligando || alternar.isPending) || undefined}
                onClick={desligar}
                className={cn(BOTAO_DANGER, "w-full sm:w-auto sm:mr-auto")}
              >
                Desligar resumo
              </button>
            )}
            <span role="status" aria-live="polite" className="text-xs text-fg-muted">
              {podeGravar && gravar.isPending ? "Gravando…" : ""}
            </span>
            <button type="button" aria-disabled={emOperacao || undefined} onClick={fechar} className={BOTAO_SECUNDARIO}>
              Cancelar
            </button>
            {podeGravar && (
              <button
                id={ID_BTN_GRAVAR}
                type="button"
                aria-disabled={emOperacao || undefined}
                aria-busy={(gravando || gravar.isPending) || undefined}
                onClick={confirmar}
                className={BOTAO_PRIMARIO}
              >
                {jaLigada ? "Atualizar arquivo" : "Ligar e gravar"}
              </button>
            )}
          </div>
        )}
        {dialogoPin}
      </DialogContent>
    </Dialog>
  );
}
