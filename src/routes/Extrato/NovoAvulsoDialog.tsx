import { useState, type RefObject } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useAvulsoCriar } from "@/hooks/useAvulsos";
import { useTravaDeEnvio } from "@/hooks/useAcaoInline";
import { useDevolverFoco } from "@/hooks/useDevolverFoco";
import { avisarGravado } from "@/lib/feedback";
import { formatCentavos, MESES_LABEL, parseCentavosInput } from "@/lib/format";
import { mensagemErroExtrato } from "@/lib/mensagemErroExtrato";
import { usePrivacidade } from "@/hooks/usePrivacidade";

export function NovoAvulsoDialog({
  ano,
  mes,
  open,
  onOpenChange,
  retornoFoco,
  categoriasExistentes = [],
}: {
  ano: string;
  mes: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Para onde o foco volta quando quem abriu sumiu (item de menu que fechou). */
  retornoFoco?: RefObject<HTMLElement | null>;
  categoriasExistentes?: string[];
}) {
  usePrivacidade();
  useDevolverFoco(retornoFoco);
  const [valor, setValor] = useState("");
  const [categoria, setCategoria] = useState("");
  const [descricao, setDescricao] = useState("");
  const [erroValor, setErroValor] = useState(false);
  const avulsoCriar = useAvulsoCriar();
  const travar = useTravaDeEnvio();

  function limparErroServidor() {
    if (avulsoCriar.isError || erroServidor) avulsoCriar.reset();
  }

  function lancar() {
    travar((liberar) => {
      const centavos = parseCentavosInput(valor);
      if (centavos == null || Number.isNaN(centavos) || centavos <= 0) {
        setErroValor(true);
        document.getElementById("avulso-valor")?.focus();
        liberar();
        return;
      }
      setErroValor(false);

      avulsoCriar.mutate(
        {
          valorCentavos: centavos,
          categoria: categoria.trim() || undefined,
          ano,
          mes,
          descricao: descricao.trim() || undefined,
        },
        {
          onSettled: liberar,
          onSuccess: (resultado) => {
            if (!resultado.ok) return;
            avisarGravado(`Avulso de ${formatCentavos(centavos)} lançado.`);
            onOpenChange(false);
          },
        },
      );
    });
  }

  const erroServidor = avulsoCriar.data && !avulsoCriar.data.ok ? avulsoCriar.data.erro : null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            Novo avulso — {MESES_LABEL[mes] ?? mes}/{ano}
          </DialogTitle>
        </DialogHeader>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            lancar();
          }}
        >
          <div className="space-y-3">
            <div className="space-y-1">
              <Label htmlFor="avulso-valor">Valor (R$)</Label>
              <Input
                id="avulso-valor"
                inputMode="decimal"
                placeholder="0,00"
                autoFocus
                className="font-mono tabular-nums"
                value={valor}
                onChange={(e) => {
                  setValor(e.target.value);
                  setErroValor(false);
                  limparErroServidor();
                }}
                aria-invalid={erroValor}
                aria-describedby={erroValor ? "avulso-valor-erro" : undefined}
              />
              {erroValor && (
                <p id="avulso-valor-erro" role="alert" className="text-sm text-negative">Digite um valor válido, maior que zero.</p>
              )}
            </div>

            <div className="space-y-1">
              <Label htmlFor="avulso-categoria">Categoria</Label>
              <Input
                id="avulso-categoria"
                placeholder="Outros"
                list={categoriasExistentes.length > 0 ? "categorias-sugeridas" : undefined}
                value={categoria}
                onChange={(e) => {
                  setCategoria(e.target.value);
                  limparErroServidor();
                }}
              />
              {categoriasExistentes.length > 0 && (
                <datalist id="categorias-sugeridas">
                  {categoriasExistentes.map((cat) => (
                    <option key={cat} value={cat} />
                  ))}
                </datalist>
              )}
            </div>

            <div className="space-y-1">
              <Label htmlFor="avulso-descricao">Descrição</Label>
              <Input
                id="avulso-descricao"
                value={descricao}
                onChange={(e) => {
                  setDescricao(e.target.value);
                  limparErroServidor();
                }}
              />
            </div>

            {(erroServidor || avulsoCriar.isError) && (
              <p role="alert" className="text-sm text-negative">{erroServidor ?? mensagemErroExtrato(avulsoCriar.error)}</p>
            )}
          </div>

          <DialogFooter className="mt-4">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancelar
            </Button>
            <Button type="submit" aria-disabled={avulsoCriar.isPending} aria-busy={avulsoCriar.isPending || undefined}>
              {avulsoCriar.isPending ? "Lançando…" : "Lançar"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
