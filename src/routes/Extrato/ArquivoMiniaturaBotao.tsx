import { memo, useState } from "react";
import { FileText, Receipt } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useMiniatura } from "@/hooks/useMiniatura";
import type { TipoArquivo } from "@/types/domain";

interface Props {
  caminho: string;
  nomeArquivo: string;
  tipo: TipoArquivo;
  onAbrir: (caminho: string) => void;
}

/** Atraso antes de disparar a busca da miniatura no hover — evita gerar
 * miniatura de todo arquivo que o mouse só passou de raspão por cima. */
const ATRASO_HOVER_MS = 200;

/**
 * Botão de arquivo da tabela do Extrato, com preview de miniatura em hover
 * (`useMiniatura`, gerada/cacheada sob demanda pelo backend). Popover só
 * busca a miniatura quando de fato aberto (`habilitada={aberto}`) — nunca
 * eager para toda a lista de uma vez.
 */
export const ArquivoMiniaturaBotao = memo(function ArquivoMiniaturaBotao({
  caminho,
  nomeArquivo,
  tipo,
  onAbrir,
}: Props) {
  const [aberto, setAberto] = useState(false);
  const miniatura = useMiniatura(caminho, aberto);
  const Icone = tipo === "documento" ? FileText : Receipt;

  return (
    <Popover open={aberto} onOpenChange={setAberto}>
      <PopoverTrigger
        render={
          <Button
            variant="ghost"
            size="icon-xs"
            onClick={() => onAbrir(caminho)}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                if (e.repeat) {
                  e.preventDefault();
                  return;
                }
                if (e.ctrlKey || e.shiftKey || e.altKey || e.metaKey) {
                  return;
                }
                e.preventDefault();
                e.stopPropagation();
                onAbrir(caminho);
              }
            }}
            onKeyUp={(e) => {
              if (e.key === " " && !e.ctrlKey && !e.shiftKey && !e.altKey && !e.metaKey) {
                e.preventDefault();
              }
            }}
            title={nomeArquivo}
            aria-label={nomeArquivo}
          >
            <Icone />
          </Button>
        }
        openOnHover
        delay={ATRASO_HOVER_MS}
      />
      <PopoverContent className="w-auto p-1.5">
        {miniatura.isLoading && <p className="p-2 text-xs text-fg-muted">Carregando miniatura…</p>}
        {!miniatura.isLoading && miniatura.data && (
          <img src={miniatura.data} alt={nomeArquivo} className="max-h-64 max-w-56 rounded" />
        )}
        {!miniatura.isLoading && !miniatura.data && (
          <p className="p-2 text-xs text-fg-muted">Sem miniatura disponível</p>
        )}
      </PopoverContent>
    </Popover>
  );
});
