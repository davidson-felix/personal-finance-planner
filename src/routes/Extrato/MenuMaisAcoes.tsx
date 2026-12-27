import { memo, useId, useRef, useState, type ReactNode, type RefObject } from "react";
import { toast } from "sonner";
import {
  FileSpreadsheet,
  FileText,
  FileType,
  FolderOpen,
  History,
  Inbox,
  Lock,
  MoreHorizontal,
  NotebookPen,
  Printer,
  RefreshCw,
  Replace,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useAnotacoesAbrir, useAnotacoesEscolher, useAnotacoesExportarMarkdown } from "@/hooks/useAnotacoes";
import { usePastaAbrirAno, usePastaAbrirMes } from "@/hooks/useArquivos";
import { useScanYearTotal } from "@/hooks/useScan";
import { useExtracaoStatus, usePdfExtractValues } from "@/hooks/useExtracao";
import { useRelatorioExportarMes } from "@/hooks/useRelatorio";
import { useTravaDeEnvio } from "@/hooks/useAcaoInline";
import { usePinParaExportar } from "@/hooks/usePinParaExportar";
import { mensagemDeErro } from "@/lib/erros";
import { avisarErro, avisarGravado } from "@/lib/feedback";
import type { ContaSaida } from "@/types/domain";
import { useOrganizarCaixa } from "./useOrganizarCaixa";
import { RelatorioImpressaoDialog } from "./RelatorioImpressaoDialog";
import { ResumoAnoImpressaoDialog } from "./ResumoAnoImpressaoDialog";

/** Id do botão ⋯: o diálogo de PIN devolve o foco a ele. */
const ID_BOTAO_MAIS_ACOES = "botao-mais-acoes";

function MenuMaisAcoes({
  botaoRef,
  finalFocus,
  children,
}: {
  botaoRef?: RefObject<HTMLButtonElement | null>;
  /** Falso quando o item escolhido põe o foco em outro campo e o menu não deve devolvê-lo ao botão. */
  finalFocus?: () => boolean;
  children: ReactNode;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            ref={botaoRef}
            id={ID_BOTAO_MAIS_ACOES}
            variant="outline"
            size="icon-sm"
            title="Mais ações"
            aria-label="Mais ações"
          >
            <MoreHorizontal />
          </Button>
        }
      />
      <DropdownMenuContent className="w-72" finalFocus={finalFocus}>
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function Secao({ rotulo, children }: { rotulo: string; children: ReactNode }) {
  return (
    <DropdownMenuGroup>
      <DropdownMenuLabel>{rotulo}</DropdownMenuLabel>
      {children}
    </DropdownMenuGroup>
  );
}

/** Cadeado dos itens que pedem o PIN antes de levar dado para fora. */
function PedePin() {
  return (
    <span className="ml-auto text-fg-muted">
      <Lock role="img" aria-label="pede o PIN" />
    </span>
  );
}

/** Abrir uma pasta pelo ⋯: trava contra clique duplo e erro em toast com o nome da pasta. */
function useAbrirPasta<A>(
  mutacao: { mutateAsync: (args: A) => Promise<{ ok: boolean; erro: string | null }> },
  nomeDaPasta: string,
) {
  const travar = useTravaDeEnvio();
  return (args: A) =>
    travar((liberar) => {
      mutacao
        .mutateAsync(args)
        .then((resultado) => {
          if (!resultado.ok) avisarErro(resultado.erro ?? `Não foi possível abrir a ${nomeDaPasta}.`);
        })
        .catch((erro: unknown) => avisarErro(`Não foi possível abrir a ${nomeDaPasta}: ${mensagemDeErro(erro)}`))
        .finally(liberar);
    });
}

/** ⋯ da sub-aba Contas: extração, pasta do mês, exportar e imprimir. */
export const MaisAcoesContas = memo(function MaisAcoesContas({
  ano,
  mes,
  contas,
  hoje,
}: {
  ano: string | undefined;
  mes: string | undefined;
  contas: ContaSaida[] | undefined;
  hoje: Date;
}) {
  const [impressaoAberta, setImpressaoAberta] = useState(false);
  const botaoRef = useRef<HTMLButtonElement>(null);
  const idExtracaoIndisponivel = useId();

  const pastaAbrirMes = usePastaAbrirMes();
  const extracaoStatus = useExtracaoStatus();
  const pdfExtractValues = usePdfExtractValues();
  const relatorioExportar = useRelatorioExportarMes();
  const { executarComPin, dialogoPin } = usePinParaExportar({ idDoGatilho: ID_BOTAO_MAIS_ACOES });
  const travarExportar = useTravaDeEnvio();
  const travarExtrair = useTravaDeEnvio();
  const abrirPastaDoMes = useAbrirPasta(pastaAbrirMes, "pasta do mês");
  const caixa = useOrganizarCaixa();

  const semPeriodo = !ano || !mes;
  const extracaoIndisponivel = extracaoStatus.data !== undefined && !extracaoStatus.data.ok;
  const extracaoBloqueada = semPeriodo || !extracaoStatus.data?.ok;

  function extrair() {
    if (!ano || !mes || extracaoBloqueada) return;
    travarExtrair((liberar) => {
      const id = toast.loading("Lendo os valores…");
      pdfExtractValues
        .mutateAsync({ ano, mes })
        .then((resultado) => {
          if (!resultado.ok) {
            toast.dismiss(id);
            avisarErro(resultado.erro ?? "Falha na extração de valores.");
          } else if (resultado.novos > 0) {
            toast.success(
              `${resultado.novos} ${resultado.novos === 1 ? "valor novo" : "valores novos"} de ${resultado.total} ${resultado.total === 1 ? "arquivo" : "arquivos"}.`,
              { id, duration: 2000 },
            );
          } else {
            toast.success("Nenhum valor novo.", { id, duration: 2000 });
          }
        })
        .catch((erro: unknown) => {
          toast.dismiss(id);
          avisarErro(`Falha na extração: ${mensagemDeErro(erro)}`);
        })
        .finally(liberar);
    });
  }

  function abrirPasta() {
    if (ano && mes) abrirPastaDoMes({ ano, mes });
  }

  function exportar(formato: "txt" | "csv") {
    if (!ano || !mes) return;
    travarExportar((liberar) => {
      executarComPin((pin) => relatorioExportar.mutateAsync({ ano, mes, formato, pin }))
        .then((resultado) => {
          if (!resultado) return;
          if (resultado.ok) avisarGravado("Relatório exportado.");
          else if (!resultado.cancelado) avisarErro(resultado.erro ?? "Não foi possível exportar o relatório.");
        })
        .catch((erro: unknown) => avisarErro(`Não foi possível exportar o relatório: ${mensagemDeErro(erro)}`))
        .finally(() => {
          relatorioExportar.reset();
          liberar();
        });
    });
  }

  return (
    <>
      <MenuMaisAcoes botaoRef={botaoRef}>
        <Secao rotulo="Este mês">
          <DropdownMenuItem
            aria-disabled={caixa.organizando}
            className="aria-disabled:pointer-events-none aria-disabled:opacity-50"
            onClick={caixa.organizando ? undefined : caixa.organizar}
          >
            <Inbox />
            {caixa.organizando ? "Organizando…" : "Organizar comprovantes"}
          </DropdownMenuItem>
          <DropdownMenuItem
            aria-label={pdfExtractValues.isPending ? "Lendo os valores…" : "Ler valores dos PDFs de novo"}
            aria-describedby={extracaoIndisponivel ? idExtracaoIndisponivel : undefined}
            disabled={extracaoBloqueada || pdfExtractValues.isPending}
            onClick={extrair}
            className="items-start"
          >
            <RefreshCw className="mt-0.5" />
            <span className="flex flex-col">
              <span>{pdfExtractValues.isPending ? "Lendo os valores…" : "Ler valores dos PDFs de novo"}</span>
              {extracaoIndisponivel && (
                <span id={idExtracaoIndisponivel} className="text-xs text-fg-muted">
                  Extrator não encontrado
                </span>
              )}
            </span>
          </DropdownMenuItem>
          <DropdownMenuItem disabled={semPeriodo || pastaAbrirMes.isPending} onClick={abrirPasta}>
            <FolderOpen />
            Abrir pasta do mês
          </DropdownMenuItem>
        </Secao>
        <Secao rotulo="Levar para fora">
          <DropdownMenuItem disabled={semPeriodo || relatorioExportar.isPending} onClick={() => exportar("csv")}>
            <FileSpreadsheet />
            Exportar planilha (.csv)
            <PedePin />
          </DropdownMenuItem>
          <DropdownMenuItem disabled={semPeriodo || relatorioExportar.isPending} onClick={() => exportar("txt")}>
            <FileText />
            Exportar texto (.txt)
            <PedePin />
          </DropdownMenuItem>
          <DropdownMenuItem disabled={semPeriodo} onClick={() => setImpressaoAberta(true)}>
            <Printer />
            Imprimir relatório
          </DropdownMenuItem>
        </Secao>
      </MenuMaisAcoes>

      {ano && mes && impressaoAberta && (
        <RelatorioImpressaoDialog
          ano={ano}
          mes={mes}
          contas={contas ?? []}
          open
          onOpenChange={setImpressaoAberta}
          hoje={hoje}
          retornoFoco={botaoRef}
        />
      )}
      {dialogoPin}
    </>
  );
});

/** ⋯ da sub-aba Ano: pasta do ano e resumo impresso. */
export const MaisAcoesAno = memo(function MaisAcoesAno({ ano }: { ano: string | undefined }) {
  const [impressaoAberta, setImpressaoAberta] = useState(false);
  const botaoRef = useRef<HTMLButtonElement>(null);
  const pastaAbrirAno = usePastaAbrirAno();
  // Mesma chave da Visão do Ano: lê o cache, sem varredura nova.
  const yearTotal = useScanYearTotal(ano);
  const abrirPastaDoAno = useAbrirPasta(pastaAbrirAno, "pasta do ano");

  function abrirPasta() {
    if (ano) abrirPastaDoAno(ano);
  }

  return (
    <>
      <MenuMaisAcoes botaoRef={botaoRef}>
        <Secao rotulo="Este ano">
          <DropdownMenuItem disabled={!ano || pastaAbrirAno.isPending} onClick={abrirPasta}>
            <FolderOpen />
            Abrir pasta do ano
          </DropdownMenuItem>
        </Secao>
        <Secao rotulo="Levar para fora">
          <DropdownMenuItem disabled={!ano} onClick={() => setImpressaoAberta(true)}>
            <Printer />
            Imprimir resumo do ano
          </DropdownMenuItem>
        </Secao>
      </MenuMaisAcoes>

      {ano && impressaoAberta && (
        <ResumoAnoImpressaoDialog
          ano={ano}
          dados={yearTotal.data}
          open
          onOpenChange={setImpressaoAberta}
          retornoFoco={botaoRef}
        />
      )}
    </>
  );
});

/** ⋯ da sub-aba Anotações: texto livre e versões (abrem a seção na tela), o arquivo e a exportação em .md. */
export const MaisAcoesAnotacoes = memo(function MaisAcoesAnotacoes({
  onMostrar,
}: {
  onMostrar?: (secao: "texto-livre" | "versoes") => void;
}) {
  // Esses dois itens focam a seção aberta; o menu não devolve o foco ao ⋯ depois deles.
  const focouSecao = useRef(false);
  const abrir = useAnotacoesAbrir();
  const escolher = useAnotacoesEscolher();
  const exportarMarkdown = useAnotacoesExportarMarkdown();
  const { executarComPin, dialogoPin } = usePinParaExportar({ idDoGatilho: ID_BOTAO_MAIS_ACOES });
  const travarExportar = useTravaDeEnvio();
  const travarAbrir = useTravaDeEnvio();
  const travarEscolher = useTravaDeEnvio();

  function abrirArquivo() {
    travarAbrir((liberar) => {
      abrir
        .mutateAsync(undefined)
        .then((resultado) => {
          if (!resultado.ok) avisarErro(resultado.erro ?? "Não foi possível abrir o arquivo.");
        })
        .catch((erro: unknown) => avisarErro(`Não foi possível abrir o arquivo: ${mensagemDeErro(erro)}`))
        .finally(liberar);
    });
  }

  function usarOutroArquivo() {
    travarEscolher((liberar) => {
      escolher
        .mutateAsync(undefined)
        .then((resultado) => {
          if (resultado.ok) avisarGravado("Arquivo de anotações definido.");
          else if (!resultado.cancelado) avisarErro(resultado.erro ?? "Não foi possível usar esse arquivo.");
        })
        .catch((erro: unknown) => avisarErro(`Não foi possível abrir o seletor: ${mensagemDeErro(erro)}`))
        .finally(liberar);
    });
  }

  function exportar() {
    travarExportar((liberar) => {
      executarComPin((pin) => exportarMarkdown.mutateAsync(pin))
        .then((resultado) => {
          if (!resultado) return;
          if (resultado.ok) avisarGravado("Anotações exportadas em .md.");
          else if (!resultado.cancelado) avisarErro(resultado.erro ?? "Não foi possível exportar.");
        })
        .catch((erro: unknown) => avisarErro(`Não foi possível exportar: ${mensagemDeErro(erro)}`))
        .finally(() => {
          exportarMarkdown.reset();
          liberar();
        });
    });
  }

  return (
    <>
      <MenuMaisAcoes
        finalFocus={() => {
          const focou = focouSecao.current;
          focouSecao.current = false;
          return !focou;
        }}
      >
        {onMostrar && (
          <Secao rotulo="Este mês">
            <DropdownMenuItem
              onClick={() => {
                focouSecao.current = true;
                onMostrar("texto-livre");
              }}
            >
              <NotebookPen />
              Não esquecer
            </DropdownMenuItem>
            <DropdownMenuItem
              onClick={() => {
                focouSecao.current = true;
                onMostrar("versoes");
              }}
            >
              <History />
              Versões e histórico
            </DropdownMenuItem>
          </Secao>
        )}
        <Secao rotulo="Arquivo">
          <DropdownMenuItem disabled={abrir.isPending} onClick={abrirArquivo}>
            <FolderOpen />
            Abrir o arquivo das anotações
          </DropdownMenuItem>
          <DropdownMenuItem disabled={escolher.isPending} onClick={usarOutroArquivo}>
            <Replace />
            Usar outro arquivo
          </DropdownMenuItem>
        </Secao>
        <Secao rotulo="Levar para fora">
          <DropdownMenuItem disabled={exportarMarkdown.isPending} onClick={exportar}>
            <FileType />
            Exportar (.md)
            <PedePin />
          </DropdownMenuItem>
        </Secao>
      </MenuMaisAcoes>
      {dialogoPin}
    </>
  );
});
