import { memo, useId, useRef, type ReactNode, type RefObject } from "react";
import { ChevronDown, FileUp, NotebookPen, PencilLine, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useImportacao } from "./ImportarDropZone";

export type AbaExtrato = "contas" | "ano" | "contracheque" | "anotacoes";
export type ItemAdicionar = "importar" | "avulso" | "anotacao";

/** Sub-aba a que cada item leva. */
export const ABA_DO_ITEM: Record<ItemAdicionar, AbaExtrato> = {
  importar: "contas",
  avulso: "contas",
  anotacao: "anotacoes",
};

/** Itens que levam o foco a um campo da tela: o menu não devolve o foco ao botão. */
const FOCA_CAMPO: ReadonlySet<ItemAdicionar> = new Set(["anotacao"]);

function Item({
  icone,
  titulo,
  descricao,
  disabled,
  onClick,
}: {
  icone: ReactNode;
  titulo: string;
  descricao: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  const idDescricao = useId();
  return (
    <DropdownMenuItem
      aria-label={titulo}
      aria-describedby={idDescricao}
      disabled={disabled}
      onClick={onClick}
      className="items-start"
    >
      <span className="mt-0.5">{icone}</span>
      <span className="flex flex-col">
        <span>{titulo}</span>
        <span id={idDescricao} className="text-xs text-fg-muted">
          {descricao}
        </span>
      </span>
    </DropdownMenuItem>
  );
}

function Grupo({ rotulo, atual, children }: { rotulo: string; atual: boolean; children: ReactNode }) {
  return (
    <DropdownMenuGroup aria-current={atual || undefined} className={atual ? "bg-surface" : undefined}>
      <DropdownMenuLabel>{rotulo}</DropdownMenuLabel>
      {children}
    </DropdownMenuGroup>
  );
}

/**
 * Um só menu de «adicionar», igual em todas as sub-abas; o grupo da sub-aba
 * aberta fica marcado e escolher um item leva à sub-aba dele.
 */
export const MenuAdicionar = memo(function MenuAdicionar({
  aba,
  semPeriodo,
  onEscolher,
  botaoRef,
}: {
  aba: AbaExtrato;
  semPeriodo: boolean;
  onEscolher: (item: ItemAdicionar) => void;
  botaoRef: RefObject<HTMLButtonElement | null>;
}) {
  const importacao = useImportacao();
  const ultimoItem = useRef<ItemAdicionar | null>(null);

  function escolher(item: ItemAdicionar) {
    if (item === "importar") {
      // `escolherArquivos` tem a própria guarda síncrona (ref): o 2º clique não abre outro seletor.
      if (!importacao || importacao.ocupado) return;
      importacao.escolherArquivos();
    }
    ultimoItem.current = item;
    onEscolher(item);
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button ref={botaoRef} variant="outline" size="sm">
            <Plus />
            Adicionar
            <ChevronDown />
          </Button>
        }
      />
      <DropdownMenuContent
        className="w-72"
        finalFocus={() => {
          const item = ultimoItem.current;
          ultimoItem.current = null;
          return !(item && FOCA_CAMPO.has(item));
        }}
      >
        <Grupo rotulo="Contas" atual={aba === "contas"}>
          <Item
            icone={<FileUp />}
            titulo={importacao?.ocupado ? "Importando…" : "Importar PDFs"}
            descricao="Contas, contracheque ou informe. Ou arraste para a janela"
            disabled={!importacao || importacao.ocupado}
            onClick={() => escolher("importar")}
          />
          <Item
            icone={<PencilLine />}
            titulo="Lançar conta à mão"
            descricao="Conta sem PDF, só nome, valor e dia"
            disabled={semPeriodo}
            onClick={() => escolher("avulso")}
          />
        </Grupo>
        <Grupo rotulo="Anotações" atual={aba === "anotacoes"}>
          <Item
            icone={<NotebookPen />}
            titulo="Nova anotação"
            descricao="Lembrete com dia e valor"
            onClick={() => escolher("anotacao")}
          />
        </Grupo>
      </DropdownMenuContent>
    </DropdownMenu>
  );
});
