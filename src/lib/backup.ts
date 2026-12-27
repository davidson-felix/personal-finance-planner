import type { BackupStatus } from "@/types/configuracoes";

const MS_POR_DIA = 24 * 60 * 60 * 1000;
const DIAS_BACKUP_DESATUALIZADO = 7;

/**
 * true quando o backup nunca foi feito ou o último foi há mais de
 * `DIAS_BACKUP_DESATUALIZADO` dias — mesma ordem de grandeza do alerta de
 * vencimento em `contas.ts::DIAS_ALERTA_VENCIMENTO`. A falta de cópia extra
 * (`configurado`) não conta: o backup diário na pasta padrão está em dia, e a
 * seção Backup avisa à parte que ele fica só neste disco.
 */
export function backupDesatualizado(status: BackupStatus, hoje: Date): boolean {
  if (status.ultimoBackup == null) return true;
  const diffDias = (hoje.getTime() - new Date(status.ultimoBackup).getTime()) / MS_POR_DIA;
  return diffDias > DIAS_BACKUP_DESATUALIZADO;
}
