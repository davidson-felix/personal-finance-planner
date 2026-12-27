import { createContext, memo, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { UploadCloud } from "lucide-react";
import { toast } from "sonner";
import { Progress } from "@/components/ui/progress";
import { escolherArquivosParaImportar, useDocsImportar } from "@/hooks/useArquivos";
import { useLoteProgresso } from "@/hooks/useLoteProgresso";
import { mensagemDeErro } from "@/lib/erros";
import { avisarErro, avisarGravado } from "@/lib/feedback";
import { MESES_LABEL } from "@/lib/format";
import type { ContaSaida } from "@/types/domain";
import { ImportarConfirmacaoDialog } from "./ImportarConfirmacaoDialog";

interface Importacao {
  /** Abre o seletor de arquivos do Windows e importa no mês aberto. */
  escolherArquivos: () => void;
  /** Seletor aberto ou cópia/extração em andamento. */
  ocupado: boolean;
}

const ImportacaoContext = createContext<Importacao | null>(null);

/** `null` fora de um `ImportarDropZone` com mês definido. */
export function useImportacao(): Importacao | null {
  return useContext(ImportacaoContext);
}

/**
 * Drop de PDF/imagem em qualquer lugar da janela, ativo só quando um
 * ano/mês está selecionado (ele é o destino: `<raiz>/<ano>/Contas/<MES>/`).
 * Quem fica dentro (`children`) também pode importar pelo teclado, com o
 * seletor de arquivos (`useImportacao`), pelo mesmo caminho do arrastar.
 *
 * Usa o evento nativo do webview (`onDragDropEvent`), não o HTML5
 * `ondrop`/`dataTransfer` — o Tauri v2 desliga o drag-and-drop padrão do
 * navegador de propósito (`dragDropEnabled`, ligado por padrão) porque só o
 * evento nativo entrega o CAMINHO real do arquivo no disco; `File.path` do
 * navegador vem sempre vazio por sandbox, mesmo dentro do Tauri.
 */
export const ImportarDropZone = memo(function ImportarDropZone({
  ano,
  mes,
  children,
}: {
  ano: string | undefined;
  mes: string | undefined;
  children?: ReactNode;
}) {
  const [arrastando, setArrastando] = useState(false);
  const [fila, setFila] = useState<ContaSaida[] | null>(null);
  const [totalLote, setTotalLote] = useState(0);
  const [escolhendo, setEscolhendo] = useState(false);
  const escolhendoRef = useRef(false);
  const importandoRef = useRef(false);
  const docsImportar = useDocsImportar();
  const docsImportarMutate = docsImportar.mutate;
  const emImportacao = docsImportar.isPending && totalLote >= 1;
  const progresso = useLoteProgresso(emImportacao);

  const importar = useCallback(
    (caminhos: string[]) => {
      if (!ano || !mes || caminhos.length === 0) return;
      if (importandoRef.current) {
        toast.info("Espere a importação em andamento terminar.");
        return;
      }
      importandoRef.current = true;
      setTotalLote(caminhos.length);
      docsImportarMutate(
        { caminhos, ano, mes },
        {
          onSettled: () => {
            importandoRef.current = false;
          },
          onSuccess: (resultado) => {
            setTotalLote(0);
            if (!resultado.ok) {
              avisarErro(resultado.erro ?? "Não foi possível importar os arquivos.");
              return;
            }
            if (resultado.falhas.length > 0) {
              avisarErro(`${resultado.falhas.length} arquivo(s) não puderam ser importados.`);
            }
            if (resultado.itens.length > 0) {
              setFila(resultado.itens);
            } else {
              avisarGravado("Arquivo importado.");
            }
          },
          onError: (erro) => {
            setTotalLote(0);
            avisarErro(`Falha ao importar: ${mensagemDeErro(erro)}`);
          },
        },
      );
    },
    [ano, mes, docsImportarMutate],
  );

  useEffect(() => {
    if (!ano || !mes) return undefined;
    let ativo = true;

    const unlistenPromise = getCurrentWebview()
      .onDragDropEvent((event) => {
        if (!ativo) return;
        switch (event.payload.type) {
          case "enter":
          case "over":
            setArrastando(true);
            return;
          case "leave":
            setArrastando(false);
            return;
          case "drop":
            setArrastando(false);
            importar(event.payload.paths);
            return;
        }
      })
      .catch(() => null);

    return () => {
      ativo = false;
      void unlistenPromise.then((unlisten) => unlisten?.()).catch(() => {});
    };
  }, [ano, mes, importar]);

  // O seletor do Windows não é modal: se o mês mudar com ele aberto, os
  // arquivos vão para o mês que está na tela quando a escolha volta.
  const importarRef = useRef(importar);
  useEffect(() => {
    importarRef.current = importar;
  });

  const importando = docsImportar.isPending;
  const escolherArquivos = useCallback(async () => {
    if (escolhendoRef.current || importandoRef.current || importando) return;
    escolhendoRef.current = true;
    setEscolhendo(true);
    try {
      const escolha = await escolherArquivosParaImportar();
      if (!escolha.cancelado) importarRef.current(escolha.caminhos);
    } catch (erro) {
      avisarErro(`Não foi possível abrir o seletor de arquivos: ${mensagemDeErro(erro)}`);
    } finally {
      escolhendoRef.current = false;
      setEscolhendo(false);
    }
  }, [importando]);

  const importacao = useMemo<Importacao | null>(
    () =>
      ano && mes
        ? {
            escolherArquivos: () => void escolherArquivos(),
            ocupado: escolhendo || importando,
          }
        : null,
    [ano, mes, escolherArquivos, escolhendo, importando],
  );

  return (
    <ImportacaoContext.Provider value={importacao}>
      {children}

      {arrastando && (
        <div className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center border-4 border-dashed border-cta bg-bg/80">
          <div className="flex flex-col items-center gap-2 text-fg">
            <UploadCloud className="size-10" />
            <p className="text-lg font-medium">
              Solte para importar em {mes ? (MESES_LABEL[mes] ?? mes) : ""}/{ano}
            </p>
          </div>
        </div>
      )}

      {emImportacao && (
        <div role="status" className="fixed bottom-4 right-4 z-50 w-72 rounded-[var(--radius-card)] border border-border bg-surface p-3">
          <div className="mb-1.5 flex items-center justify-between gap-2 text-sm">
            <span className="truncate text-fg-muted">{progresso ? progresso.arquivo : "Importando…"}</span>
            <span className="shrink-0 font-mono tabular-nums text-fg-muted">
              {progresso ? `${progresso.atual}/${progresso.total}` : `0/${totalLote}`}
            </span>
          </div>
          <Progress
            aria-label="Progresso da importação"
            value={progresso ? (progresso.atual / progresso.total) * 100 : null}
          />
        </div>
      )}

      {fila && <ImportarConfirmacaoDialog itens={fila} onFechar={() => setFila(null)} />}
    </ImportacaoContext.Provider>
  );
});
