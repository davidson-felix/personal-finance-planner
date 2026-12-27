import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { Input } from "@/components/ui/input";
import { desfazerUltima, ehCtrlZ } from "@/lib/desfazerProtecao";
import { formatCentavosInput, parseCentavosInput } from "@/lib/format";
import { slugCategoria } from "@/lib/orcamento";

/**
 * Meta de uma categoria, no detalhe (plano-redesenho-orcamentos.md §3.6). Porte do `InputMeta` da
 * tabela antiga: estado próprio (digitar não re-renderiza a lista); grava no Enter ou ao sair, e só
 * se o valor mudou; Esc volta ao valor gravado. Enter e Esc mantêm o foco no campo; durante a
 * gravação o campo é `readOnly`, não `disabled` (o foco cairia no body). `key` no chamador remonta
 * o campo quando a meta gravada muda.
 */
export function CampoMeta({
  categoria,
  valorAtual,
  onSalvar,
  salvando,
  falha,
  onLimparFalha,
}: {
  categoria: string;
  valorAtual: number | null;
  onSalvar: (centavos: number | null, aoSucesso?: () => void) => void;
  salvando: boolean;
  /** Recusa ou erro da última gravação: fica embaixo do campo até a próxima. */
  falha?: string | null;
  onLimparFalha?: () => void;
}) {
  const [texto, setTexto] = useState(() => formatCentavosInput(valorAtual));
  const [erro, setErro] = useState(false);
  const slug = slugCategoria(categoria);
  const erroId = `meta-erro-${slug}`;
  const falhaId = `meta-falha-${slug}`;
  // Texto confirmado vem direto de `valorAtual` (nunca antes da resposta do backend), para Esc/Ctrl+Z.
  const textoConfirmado = formatCentavosInput(valorAtual);
  // Enter já gravou: o blur que vem depois (Tab) não grava de novo.
  const enterRef = useRef(false);
  // Valor já enviado e ainda sem resposta. Síncrono: o `salvando` só chega no render
  // seguinte e não pega Enter duplo (o segundo gravava de novo no log).
  const enviadoRef = useRef<number | null | undefined>(undefined);
  const salvandoAntesRef = useRef(salvando);
  useEffect(() => {
    if (salvandoAntesRef.current && !salvando) enviadoRef.current = undefined;
    salvandoAntesRef.current = salvando;
  }, [salvando]);

  function enviar(centavos: number | null, aoSucesso?: () => void) {
    if (enviadoRef.current === centavos) return;
    enviadoRef.current = centavos;
    if (aoSucesso) onSalvar(centavos, aoSucesso);
    else onSalvar(centavos);
  }

  function confirmar() {
    const lido = parseCentavosInput(texto);
    // Meta zero não existe: digitar 0 remove a meta, como apagar o campo.
    const centavos = lido === 0 ? null : lido;
    setErro(Number.isNaN(centavos));
    if (Number.isNaN(centavos)) return;
    if (centavos === valorAtual) {
      setTexto(textoConfirmado);
      return;
    }
    enviar(centavos);
  }

  function limpar() {
    if (salvando) return;
    enterRef.current = false;
    setErro(false);
    enviar(null, () => setTexto(""));
  }

  function reverter() {
    enterRef.current = false;
    setTexto(textoConfirmado);
    setErro(false);
    onLimparFalha?.();
  }

  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={`meta-${slug}`} className="text-sm text-fg-muted">
          Meta
        </label>
        <Input
          id={`meta-${slug}`}
          inputMode="decimal"
          placeholder="criar meta"
          aria-label={`Meta de ${categoria}`}
          className="h-11 w-32 text-right tabular-nums aria-busy:opacity-60 aria-busy:cursor-wait"
          aria-invalid={erro || !!falha}
          aria-describedby={erro ? erroId : falha ? falhaId : undefined}
          value={texto}
          readOnly={salvando}
          aria-busy={salvando || undefined}
          onChange={(e) => {
            enterRef.current = false;
            enviadoRef.current = undefined;
            setErro(false);
            onLimparFalha?.();
            setTexto(e.target.value);
          }}
          onBlur={() => {
            if (enterRef.current) {
              enterRef.current = false;
              return;
            }
            confirmar();
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing && e.keyCode !== 229 && !e.repeat) {
              e.preventDefault();
              confirmar();
              enterRef.current = true;
            }
            if (
              e.key === "Escape" &&
              !e.nativeEvent.isComposing &&
              e.keyCode !== 229 &&
              !salvando &&
              (texto !== textoConfirmado || erro || !!falha)
            ) {
              e.preventDefault();
              reverter();
            }
            // Sem texto novo, o Ctrl+Z não tem o que desfazer no campo: desfaz a última gravação.
            if (ehCtrlZ(e) && !e.repeat && !salvando && texto === textoConfirmado && desfazerUltima()) e.preventDefault();
          }}
        />
        {valorAtual != null && (
          <button
            type="button"
            aria-label={`Limpar meta de ${categoria}`}
            className="inline-flex h-11 items-center gap-1 rounded-card px-3 text-sm text-fg-muted outline-none hover:bg-surface-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-focus aria-disabled:opacity-50 aria-disabled:cursor-not-allowed aria-disabled:hover:bg-transparent aria-disabled:hover:text-fg-muted"
            aria-disabled={salvando || undefined}
            onMouseDown={(e) => e.preventDefault()}
            onClick={limpar}
          >
            <X className="size-3.5" aria-hidden />
            Limpar meta
          </button>
        )}
        <span role="status" className="sr-only">
          {salvando ? "Salvando meta…" : ""}
        </span>
      </div>
      {erro && (
        <p id={erroId} role="alert" className="text-xs text-negative">
          Valor inválido. Use números, ex.: 450,00
        </p>
      )}
      {falha && !erro && (
        <p id={falhaId} role="alert" className="text-xs text-negative">
          {falha}
        </p>
      )}
    </div>
  );
}
