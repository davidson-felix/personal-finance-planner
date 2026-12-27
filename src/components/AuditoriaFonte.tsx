import { memo, useState, type ReactNode } from "react";
import { ExternalLink, Info } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

interface AuditoriaFonteProps {
  fonteNome: string | null;
  fonteUrl: string | null;
  obtidoEm: string | null;
  /** Usado no aria-label do gatilho: "Fonte de {label}". */
  label?: string;
}

interface DetalheFonteProps {
  fonteNome: string | null;
  fonteUrl: string | null;
  obtidoEm: string;
}

export function extrairDominioFonte(url: string): string | null {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return null;
  }
}

/** Corpo da auditoria: quem publicou, onde conferir e quando foi consultado.
 * Reaproveitado pelo popover padrão e pelo do ticker (que é um só para a faixa inteira). */
export function DetalheFonte({ fonteNome, fonteUrl, obtidoEm }: DetalheFonteProps) {
  return (
    <>
      <p className="text-fg">{fonteNome}</p>
      {fonteUrl && <LinkFonte href={fonteUrl}>Abrir a fonte</LinkFonte>}
      <p className="text-xs text-fg-muted">Consultado em {new Date(obtidoEm).toLocaleString("pt-BR")}</p>
    </>
  );
}

interface DetalheFonteTickerProps {
  fonteNome: string | null;
  fonteUrl: string | null;
  obtidoEm: string;
  variacao?: ReactNode;
}

/** Auditoria detalhada do letreiro T2: fonte, horário, variação e botão oficial com domínio visível. */
export function DetalheFonteTicker({ fonteNome, fonteUrl, obtidoEm, variacao }: DetalheFonteTickerProps) {
  const dominio = fonteUrl ? extrairDominioFonte(fonteUrl) : null;
  const atualizado = new Date(obtidoEm).toLocaleString("pt-BR");

  return (
    <div className="flex flex-col gap-2">
      <p className="text-rotulo text-fg-muted">
        Fonte: <strong className="font-medium text-fg">{fonteNome ?? "—"}</strong>
      </p>
      <p className="text-rotulo text-fg-muted">
        Atualizado: {atualizado}
        {variacao ? <> · Variação: {variacao}</> : null}
      </p>
      {fonteUrl && (
        <div className="mt-1 flex flex-wrap items-center justify-between gap-3 border-t border-hairline pt-2.5">
          <a
            href={fonteUrl}
            target="_blank"
            rel="noreferrer"
            title={fonteUrl}
            className="inline-flex min-h-8 items-center gap-1.5 rounded-sm border border-esmeralda-border bg-esmeralda-bg px-3 text-rotulo font-semibold text-esmeralda-fg no-underline transition-colors hover:border-esmeralda-border-hover hover:bg-esmeralda-bg-hover focus-visible:ring-2 focus-visible:ring-focus focus-visible:outline-none"
          >
            Abrir fonte oficial ↗
          </a>
          {dominio && <span className="text-rotulo text-fg-muted">{dominio}</span>}
        </div>
      )}
    </div>
  );
}

/** Link externo das auditorias — abre no navegador (plugin opener), com o endereço no `title` pra conferir antes de clicar. */
export function LinkFonte({ href, children }: { href: string; children: string }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      title={href}
      className="inline-flex min-h-7 w-fit items-center gap-1 rounded px-1 text-xs text-cta underline underline-offset-2 outline-none hover:text-cta-hover focus-visible:ring-2 focus-visible:ring-cta/60"
    >
      {children}
      <ExternalLink className="size-3" aria-hidden="true" />
    </a>
  );
}

/** Mostra fonte + horário de uma cotação/taxa, reaproveitado por Carteira e Conversor. */
export const AuditoriaFonte = memo(function AuditoriaFonte({
  fonteNome,
  fonteUrl,
  obtidoEm,
  label,
}: AuditoriaFonteProps) {
  const [aberto, setAberto] = useState(false);
  const [montado, setMontado] = useState(false);

  if (!obtidoEm) return null;

  return (
    <Popover
      open={aberto}
      onOpenChange={(nextAberto) => {
        if (nextAberto && !montado) setMontado(true);
        setAberto(nextAberto);
      }}
    >
      <PopoverTrigger
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={`Fonte de ${label ?? "cotação"}`}
            className="focus-visible:ring-2 focus-visible:ring-cta/60 [&_svg:not([class*='size-'])]:size-3.5"
          >
            <Info />
          </Button>
        }
      />
      {montado && (
        <PopoverContent>
          <DetalheFonte fonteNome={fonteNome} fonteUrl={fonteUrl} obtidoEm={obtidoEm} />
        </PopoverContent>
      )}
    </Popover>
  );
});
