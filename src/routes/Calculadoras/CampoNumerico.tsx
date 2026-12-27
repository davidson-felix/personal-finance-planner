import { memo } from "react";
import { CircleAlert } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import { confirmarTexto, descricaoCampo, type UnidadeCampo } from "./campoTexto";

/**
 * Campo padrão das calculadoras: rótulo, unidade e texto em pt-BR
 * ("1.500,25"), lido como inteiro por `useCampo`. Texto que não é número
 * fica com borda vermelha e ícone de alerta dentro do campo — nunca some
 * em silêncio. Nenhum texto embaixo do campo (área de entrada limpa): a
 * dica e a mensagem de erro existem só para o leitor de tela
 * (`aria-describedby` + `sr-only`); a explicação visível do erro fica no
 * aviso da área de resultado. "Ao ano" vai no rótulo ("% a.a."), porque
 * muda o que o número quer dizer.
 *
 * Enter ou sair do campo confirma: dinheiro ganha ponto de milhar e
 * centavos ("1500" → "1.500,00") via `normalizar`. Enquanto digita, o texto
 * fica como está (máscara ao vivo pularia o cursor).
 *
 * Memoizado com props primitivas (`definir` é um setter estável): digitar
 * num campo re-renderiza só ele.
 */
export const CampoNumerico = memo(function CampoNumerico({
  id,
  rotulo,
  texto,
  invalido,
  definir,
  unidade,
  mensagemInvalido,
  dica,
  porAno = false,
  normalizar,
}: {
  id: string;
  rotulo: string;
  texto: string;
  invalido: boolean;
  definir: (texto: string) => void;
  unidade?: UnidadeCampo;
  /** Substitui a mensagem de erro da unidade (ex.: moeda estrangeira no Conversor). */
  mensagemInvalido?: string;
  /** Contexto para o leitor de tela (origem do valor, limite); não aparece na tela. */
  dica?: string;
  /** Taxa anual: o rótulo mostra "(% a.a.)". */
  porAno?: boolean;
  /** Formato ao confirmar (de `useCampo`, identidade estável). */
  normalizar?: (texto: string) => string;
}) {
  const idAjuda = `${id}-ajuda`;
  const confirmar = () => confirmarTexto(texto, definir, normalizar);
  const descricao = descricaoCampo(invalido, mensagemInvalido, unidade, dica);
  return (
    <div className="flex flex-col gap-1">
      <Label htmlFor={id} className="text-fg-muted">
        {rotulo}
        {unidade && <span className="text-fg-muted">({porAno ? `${unidade} a.a.` : unidade})</span>}
      </Label>
      <div className="relative min-w-0">
        <Input
          id={id}
          type="text"
          inputMode="decimal"
          autoComplete="off"
          value={texto}
          onChange={(e) => definir(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.defaultPrevented && !e.repeat && !e.nativeEvent.isComposing && e.keyCode !== 229) confirmar();
          }}
          onBlur={confirmar}
          aria-invalid={invalido}
          aria-describedby={descricao ? idAjuda : undefined}
          className={cn(
            "font-mono tabular-nums focus-visible:border-cta focus-visible:ring-2 focus-visible:ring-cta/60",
            invalido && "border-negative pr-8 focus-visible:border-negative focus-visible:ring-negative/50",
          )}
        />
        {invalido && (
          <CircleAlert
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 right-2.5 size-4 -translate-y-1/2 text-negative"
          />
        )}
      </div>
      {descricao && (
        <p id={idAjuda} className="sr-only">
          {descricao}
        </p>
      )}
    </div>
  );
});

