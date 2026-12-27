import { memo } from "react";
import { AlertTriangle, CircleCheck, Inbox, Loader2, RefreshCw } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { useAgora } from "@/hooks/useAgora";
import { useCaixaPendentes, useCaixaSincronia, useCaixaUltimaTriagem } from "@/hooks/useCaixaEntrada";
import { estadoDaCaixa } from "@/lib/caixaOrganizar";
import { useOrganizarCaixa } from "./useOrganizarCaixa";

const AVISO_SYNCTHING_FECHADO =
  "Os comprovantes do celular não chegam enquanto o Syncthing estiver fechado. O vigia tenta religar a cada 5 minutos; se não voltar, reinicie o PC.";

function horaLocal(segundos: number) {
  return new Date(segundos * 1000).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
}

/** Linha fina no pé do Extrato: diz se a Caixa está em dia e organiza ao clique. */
export const EstadoDaCaixa = memo(function EstadoDaCaixa() {
  const { organizar, organizando } = useOrganizarCaixa();
  const ultima = useCaixaUltimaTriagem().data ?? 0;
  const sincronia = useCaixaSincronia().data;
  const paraConfirmar = useCaixaPendentes().data?.length ?? 0;
  const navigate = useNavigate();
  const agora = useAgora(60_000);
  const estado = estadoDaCaixa(ultima, Math.floor(agora.getTime() / 1000));

  let icone = <CircleCheck className="size-3.5 text-positive" aria-hidden />;
  let texto = ultima > 0 ? `Caixa em dia · ${horaLocal(ultima)}` : "Caixa ainda não verificada";
  let titulo: string | undefined;
  if (organizando) {
    icone = <Loader2 className="size-3.5 animate-spin text-fg-muted" aria-hidden />;
    texto = "Organizando…";
  } else if (sincronia === "parado") {
    icone = <AlertTriangle className="size-3.5 text-warning" aria-hidden />;
    texto = "Celular desconectado · Syncthing fechado";
    titulo = AVISO_SYNCTHING_FECHADO;
  } else if (estado === "parada") {
    icone = <AlertTriangle className="size-3.5 text-warning" aria-hidden />;
    texto = `Sem verificar desde ${horaLocal(ultima)}`;
  }

  return (
    <div className="flex items-center gap-3 border-t border-border pt-2 text-xs text-fg-muted">
      <span aria-live="polite" data-estado-caixa="" title={titulo} className="flex items-center gap-1.5">
        {icone}
        {texto}
      </span>
      {paraConfirmar > 0 && (
        <button
          type="button"
          onClick={() => navigate("/")}
          className="flex min-h-6 items-center gap-1 rounded-sm px-1 underline-offset-2 outline-none hover:text-fg hover:underline focus-visible:ring-2 focus-visible:ring-focus"
        >
          <Inbox className="size-3.5" aria-hidden />
          {paraConfirmar} para confirmar
        </button>
      )}
      <button
        type="button"
        aria-disabled={organizando}
        onClick={organizando ? undefined : organizar}
        className="ml-auto flex min-h-6 items-center gap-1 rounded-sm px-1 underline-offset-2 outline-none hover:text-fg hover:underline focus-visible:ring-2 focus-visible:ring-focus aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
      >
        <RefreshCw className="size-3.5" aria-hidden />
        Organizar
      </button>
    </div>
  );
});
