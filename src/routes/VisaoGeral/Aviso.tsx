import type { ReactNode } from "react";

export function Aviso({ id, children }: { id?: string; children: ReactNode }) {
  return (
    <p id={id} role="alert" className="text-sm text-negative">
      {children}
    </p>
  );
}
