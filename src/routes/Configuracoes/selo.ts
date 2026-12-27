export type StatusSelo = "ok" | "warn" | "neutro";

export function classePonto(status: StatusSelo): string {
  if (status === "warn") return "warn bg-warning";
  if (status === "ok") return "ok bg-transparent";
  return "neutro bg-transparent";
}
