import { useRef, useState } from "react";
import { CircleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";

interface ErroBloqueioProps {
  recarregar?: () => void;
}

export function ErroBloqueio({
  recarregar = () => window.location.reload(),
}: ErroBloqueioProps = {}) {
  const recarregandoRef = useRef(false);
  const [recarregando, setRecarregando] = useState(false);

  function aoRecarregar() {
    if (recarregandoRef.current) return;
    recarregandoRef.current = true;
    setRecarregando(true);
    try {
      recarregar();
    } catch (err) {
      recarregandoRef.current = false;
      setRecarregando(false);
      throw err;
    }
  }

  return (
    <main className="flex h-screen flex-col items-center-safe justify-center overflow-x-clip overflow-y-auto bg-bg p-4 text-center text-fg">
      <div className="flex w-full max-w-sm flex-col items-center gap-3">
        <CircleAlert className="size-8 text-fg-muted" aria-hidden="true" />
        <h1 className="text-base font-semibold">
          <span role="alert">A tela de bloqueio não abriu.</span>
        </h1>
        <p className="text-xs text-fg-muted">
          O app continua travado. Recarregue para tentar de novo.
        </p>
        <Button
          type="button"
          autoFocus
          onClick={aoRecarregar}
          aria-busy={recarregando || undefined}
          aria-disabled={recarregando || undefined}
        >
          {recarregando ? "Recarregando…" : "Recarregar"}
        </Button>
      </div>
    </main>
  );
}
