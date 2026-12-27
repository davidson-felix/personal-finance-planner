import { memo } from "react";
import { useBackupDesatualizado, useBackupStatus } from "@/hooks/useBackup";
import { useExtracaoStatus } from "@/hooks/useExtracao";
import { useHoje } from "@/hooks/useHoje";
import { useProtecaoStatus } from "@/hooks/useProtecao";
import { useSegurancaRead } from "@/hooks/useSeguranca";
import { validadeDoTeste } from "@/lib/protecao";
import { SECAO_BACKUP, SECAO_BLOQUEIO, SECAO_SENHAS_PDF, type AssuntoConfig } from "./ancoras";

interface FaixaSaudeProps {
  aoAbrir?: (assunto: AssuntoConfig, secao: string) => void;
}

/**
 * Topo Zen de Configurações (Opção 5 · Zen Ultra-Minimalista):
 * Resumo discreto e único botão ciano (bg-cta) à direita do cabeçalho quando houver pendência.
 * Quando tudo estiver certo: silêncio absoluto.
 * `memo`: os dados chegam via TanStack Query e trocar de assunto não re-renderiza o topo.
 */
export const FaixaSaude = memo(function FaixaSaude({ aoAbrir }: FaixaSaudeProps) {
  const { data: statusBackup, isPending: backupCarregando, isError: backupErro } = useBackupStatus();
  const desatualizado = useBackupDesatualizado();
  const { data: extracao, isPending: extracaoCarregando } = useExtracaoStatus();
  const { data: seguranca, isPending: segurancaCarregando, isError: segurancaErro } = useSegurancaRead();
  const { data: protecao, isPending: protecaoCarregando, isError: protecaoErro } = useProtecaoStatus();

  const hoje = useHoje();

  if (backupCarregando || extracaoCarregando || segurancaCarregando || protecaoCarregando) {
    return null;
  }

  const ultimoTesteEm = protecao?.backupCifrado?.ultimoTesteEm ?? null;
  const validade = validadeDoTeste(ultimoTesteEm, hoje);
  const testeOk = !backupErro && Boolean(validade && !validade.vencido);

  const senhaPdfFalta = Boolean(extracao?.senhaPdfFalta);

  // PASSOS (p1 -> p4 na ordem)
  const passos = [
    {
      id: "p1",
      resumoZen: "Sem PIN ao abrir",
      botao: "Ligar PIN",
      assunto: "protecao" as AssuntoConfig,
      secao: SECAO_BLOQUEIO,
      ok: segurancaErro || Boolean(seguranca?.ativo),
    },
    {
      id: "p2",
      resumoZen: "Sem backup hoje",
      botao: "Fazer backup agora",
      assunto: "backup" as AssuntoConfig,
      secao: SECAO_BACKUP,
      ok: !desatualizado && Boolean(statusBackup?.ultimoBackup),
    },
    {
      id: "p3",
      resumoZen: "Backup nunca testado",
      botao: "Testar restauração",
      assunto: "backup" as AssuntoConfig,
      secao: SECAO_BACKUP,
      ok: protecaoErro || testeOk,
    },
    {
      id: "p4",
      resumoZen: "Fatura pede senha",
      botao: "Salvar senha",
      assunto: "arquivos" as AssuntoConfig,
      secao: SECAO_SENHAS_PDF,
      ok: !senhaPdfFalta,
    },
  ];

  const proximo = passos.find((p) => !p.ok);

  if (!proximo) {
    return null;
  }

  return (
    <div className="proximo flex flex-wrap items-center gap-3">
      <span className="text-xs text-fg-muted">{proximo.resumoZen}</span>
      <button
        type="button"
        onClick={() => aoAbrir?.(proximo.assunto, proximo.secao)}
        className="bt pri inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-cta bg-cta px-3 py-1.5 text-xs font-bold text-cta-foreground outline-none transition-colors hover:bg-cta-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
      >
        {proximo.botao}
      </button>
    </div>
  );
});
