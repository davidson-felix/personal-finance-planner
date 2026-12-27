import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useDecidirCandidato } from "@/hooks/useRendaExtra";
import { oferecerDesfazer } from "@/lib/desfazerProtecao";
import { avisarErro, avisarGravado } from "@/lib/feedback";
import { formatCentavosInput, parseCentavosInput } from "@/lib/format";
import { mensagemErroOrcamento } from "@/lib/mensagemErroOrcamento";
import type { CandidatoRendaExtra, MotivoCandidato } from "@/types/rendaExtra";

const MOTIVOS: Record<MotivoCandidato, string> = {
  nome: "O nome do arquivo indica receita.",
  recebido: "Comprovante de dinheiro recebido.",
  enviado_na_pasta: "Comprovante de Pix enviado. Some só se for renda, e não transferência entre contas suas.",
  leitura_incerta: "O valor foi lido com pouca certeza. Confira antes de somar.",
};

export interface PropsItemReceitaAConfirmar {
  candidato: CandidatoRendaExtra;
  aoDecidido?: () => void;
  primeiroBotaoRef?: (el: HTMLButtonElement | null) => void;
  semMoldura?: boolean;
}

export function ItemReceitaAConfirmar({
  candidato,
  aoDecidido,
  primeiroBotaoRef,
  semMoldura,
}: PropsItemReceitaAConfirmar) {
  const [valor, setValor] = useState(
    candidato.valorCentavos != null ? formatCentavosInput(candidato.valorCentavos) : "",
  );
  const [erro, setErro] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const [decidido, setDecidido] = useState(false);
  const enviandoRef = useRef(false);
  const inputValorRef = useRef<HTMLInputElement>(null);
  const decidir = useDecidirCandidato();

  async function somar() {
    if (enviandoRef.current) return;
    const centavos = parseCentavosInput(valor);
    if (centavos == null || !Number.isFinite(centavos) || centavos <= 0) {
      setErro("Informe o valor.");
      inputValorRef.current?.focus();
      return;
    }
    enviandoRef.current = true;
    setOcupado(true);
    setErro(null);
    try {
      await decidir.mutateAsync({ id: candidato.id, decisao: "somar", valorCentavos: centavos });
      setDecidido(true);
      avisarGravado(`Receita «${candidato.arquivo}» somada.`);
      aoDecidido?.();
    } catch (e: unknown) {
      enviandoRef.current = false;
      avisarErro(mensagemErroOrcamento(e, `Não deu para somar a receita «${candidato.arquivo}».`));
    } finally {
      setOcupado(false);
    }
  }

  async function recusar() {
    if (enviandoRef.current) return;
    enviandoRef.current = true;
    setOcupado(true);
    try {
      await decidir.mutateAsync({ id: candidato.id, decisao: "recusar" });
      setDecidido(true);
      aoDecidido?.();
    } catch (e: unknown) {
      enviandoRef.current = false;
      avisarErro(mensagemErroOrcamento(e, `Não deu para recusar a receita «${candidato.arquivo}».`));
      return;
    } finally {
      setOcupado(false);
    }
    try {
      const voltar = async () => {
        try {
          await decidir.mutateAsync({ id: candidato.id, decisao: "reabrir" });
          avisarGravado(`Receita «${candidato.arquivo}» voltou para confirmar.`);
        } catch (e: unknown) {
          avisarErro(mensagemErroOrcamento(e, "Não deu para desfazer."));
        }
      };
      oferecerDesfazer(`Receita «${candidato.arquivo}» recusada.`, voltar, "toast-orcamento", { empilhar: true });
    } catch {
      // Falha no aviso não impede o desfazer nem vira erro de desfazer.
    }
  }

  const travado = ocupado || decidido;
  const idErro = `candidato-erro-${candidato.id}`;

  return (
    <div
      aria-busy={ocupado || undefined}
      className={
        semMoldura
          ? "flex flex-col gap-2 border-b border-border pb-3 text-sm"
          : "flex flex-col gap-2 rounded-card border border-border bg-surface p-3 text-sm"
      }
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium text-fg">{candidato.arquivo}</span>
        <div className="flex items-center gap-2">
          <Button
            ref={primeiroBotaoRef}
            type="button"
            variant="ghost"
            size="sm"
            aria-label={`Somar à receita: ${candidato.arquivo}`}
            aria-disabled={travado || undefined}
            onClick={() => void somar()}
          >
            Somar à receita
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-label={`Não é receita: ${candidato.arquivo}`}
            aria-disabled={travado || undefined}
            onClick={() => void recusar()}
          >
            Não é receita
          </Button>
        </div>
      </div>
      <p className="text-xs text-fg-muted">{MOTIVOS[candidato.motivo] ?? "Confira antes de somar."}</p>
      <div className="flex flex-wrap items-end gap-2">
        <label htmlFor={`candidato-valor-${candidato.id}`} className="flex flex-col gap-1 text-xs text-fg-muted">
          Valor
          <Input
            ref={inputValorRef}
            id={`candidato-valor-${candidato.id}`}
            value={valor}
            onChange={(e) => {
              setValor(e.target.value);
              if (erro) setErro(null);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                e.preventDefault();
                void somar();
              }
            }}
            inputMode="decimal"
            aria-invalid={erro ? "true" : undefined}
            aria-describedby={erro ? idErro : undefined}
            className="h-8 w-32"
          />
        </label>
      </div>
      {erro && (
        <p id={idErro} role="alert" className="text-xs text-negative">
          {erro}
        </p>
      )}
    </div>
  );
}
