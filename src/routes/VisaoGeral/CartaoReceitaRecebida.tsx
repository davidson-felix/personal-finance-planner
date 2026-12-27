import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useTravaDeEnvio } from "@/hooks/useAcaoInline";
import { useCaixaLixeira, useCaixaRegistrarReceita, type Pendente } from "@/hooks/useCaixaEntrada";
import { mensagemDoErroRenda } from "@/hooks/useRenda";
import { brParaIso, expandirAnoData, isoParaBr, mascararData } from "@/lib/caixa";
import { mensagemDeErro } from "@/lib/erros";
import { avisarGravado } from "@/lib/feedback";
import { formatCentavosInput, parseCentavosInput } from "@/lib/format";
import type { LinhaReceitaExtraDto, TipoReceitaExtra } from "@/types/renda";
import { Aviso } from "./Aviso";

type CampoErro = "valor" | "data" | "descricao";
type AcaoEmVoo = "registrar" | "lixeira" | null;
const ID_ERRO = "caixa-receita-erro";

// Sem a função de rótulo no `SelectValue`, o Base UI mostra o valor interno («outro»).
const ROTULO_TIPO: Record<TipoReceitaExtra, string> = { outro: "Outro", freelance: "Freelance", venda: "Venda" };
const TIPOS: TipoReceitaExtra[] = ["outro", "freelance", "venda"];

export interface PropsCartaoReceitaRecebida {
  pendente: Pendente;
  posicao: string;
  podePular?: boolean;
  aoPular: () => void;
  aoTrocarParaDespesa?: (rascunho: { valorCentavos: number | null; dataPagamento: string | null }) => void;
  aoRegistrado: (linha: LinhaReceitaExtraDto) => void;
  aoDescartado: () => void;
}

export function CartaoReceitaRecebida({
  pendente,
  posicao,
  podePular = true,
  aoPular,
  aoTrocarParaDespesa,
  aoRegistrado,
  aoDescartado,
}: PropsCartaoReceitaRecebida) {
  const [valor, setValor] = useState(() => formatCentavosInput(pendente.valorCentavos));
  const [data, setData] = useState(() => isoParaBr(pendente.dataPagamento));
  const [descricao, setDescricao] = useState(() =>
    pendente.destinatario
      ? `Recebido de ${pendente.destinatario}`.slice(0, 80)
      : "Recebido",
  );
  const [tipo, setTipo] = useState<TipoReceitaExtra>("outro");
  const [tipoAberto, setTipoAberto] = useState(false);
  const [erro, setErro] = useState<{ texto: string; campo?: CampoErro } | null>(null);
  const [acaoEmVoo, setAcaoEmVoo] = useState<AcaoEmVoo>(null);
  const [confirmandoLixeira, setConfirmandoLixeira] = useState(false);
  const ocupado = acaoEmVoo !== null;

  const valorRef = useRef<HTMLInputElement>(null);
  const dataRef = useRef<HTMLInputElement>(null);
  const descricaoRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setConfirmandoLixeira(false);
  }, [pendente.caminho]);

  const travar = useTravaDeEnvio();
  const registrar = useCaixaRegistrarReceita();
  const lixeira = useCaixaLixeira();

  const centavos = parseCentavosInput(valor);
  const dataIso = brParaIso(data);
  const descTrim = descricao.trim();
  const valido = centavos !== null && centavos > 0 && dataIso !== null && descTrim.length > 0 && descTrim.length <= 80;

  const camposNaoLidos = pendente.valorCentavos === null || pendente.dataPagamento === null;

  function executarRegistrar() {
    const dataExpandida = expandirAnoData(data);
    if (dataExpandida !== data) {
      setData(dataExpandida);
    }
    const iso = brParaIso(dataExpandida);
    if (!iso) {
      setErro({ texto: "Data inválida. Use DD/MM/AAAA.", campo: "data" });
      dataRef.current?.focus();
      return;
    }
    const centavosAtual = parseCentavosInput(valor);
    if (centavosAtual === null || centavosAtual <= 0) {
      setErro({ texto: "Valor inválido. Digite um valor maior que zero.", campo: "valor" });
      valorRef.current?.focus();
      return;
    }
    const descTrimAtual = descricao.trim();
    if (descTrimAtual.length === 0 || descTrimAtual.length > 80) {
      setErro({ texto: "Descrição obrigatória.", campo: "descricao" });
      descricaoRef.current?.focus();
      return;
    }
    if (ocupado) return;
    travar((liberar) => {
      setErro(null);
      setConfirmandoLixeira(false);
      setTipoAberto(false);
      setAcaoEmVoo("registrar");
      registrar
        .mutateAsync({
          caminho: pendente.caminho,
          dataRecebimento: iso,
          valorCentavos: centavosAtual,
          descricao: descTrimAtual,
          tipo,
        })
        .then(aoRegistrado)
        .catch((e: unknown) => {
          setErro({ texto: mensagemDoErroRenda(e) });
        })
        .finally(() => {
          setAcaoEmVoo(null);
          liberar();
        });
    });
  }

  function executarLixeira() {
    if (ocupado) return;
    travar((liberar) => {
      setErro(null);
      setTipoAberto(false);
      setAcaoEmVoo("lixeira");
      lixeira
        .mutateAsync(pendente.caminho)
        .then(() => {
          avisarGravado("Foi para a Lixeira.");
          aoDescartado();
        })
        .catch((e: unknown) => {
          setConfirmandoLixeira(false);
          setErro({ texto: mensagemDeErro(e) });
        })
        .finally(() => {
          setAcaoEmVoo(null);
          liberar();
        });
    });
  }

  function teclado(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key === "Escape" && confirmandoLixeira && !e.defaultPrevented && !tipoAberto && !ocupado) {
      e.preventDefault();
      e.stopPropagation();
      e.nativeEvent.stopPropagation?.();
      e.nativeEvent.stopImmediatePropagation?.();
      setConfirmandoLixeira(false);
      return;
    }
    if (e.key === "Enter" && !e.nativeEvent.isComposing && e.keyCode !== 229) {
      // Eventos da lista aberta do seletor sobem pela árvore do React (portal): não registram.
      if (e.defaultPrevented || (e.target as HTMLElement).closest('[role="listbox"]')) return;
      const target = e.target as HTMLElement | null;
      const emBotao = target?.tagName === "BUTTON" || target?.closest("button") !== null;
      if (!emBotao && !ocupado) {
        e.preventDefault();
        executarRegistrar();
      }
    }
  }

  const invalido = (campo: CampoErro) =>
    erro?.campo === campo ? { "aria-invalid": true as const, "aria-describedby": ID_ERRO } : {};

  return (
    <div className="flex flex-col gap-4" onKeyDown={teclado}>
      {/* Cabeçalho */}
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="font-medium text-fg">{pendente.motivo}</p>
          <p className="truncate text-xs text-fg-muted">{pendente.arquivo}</p>
        </div>
        <span aria-live="polite" aria-atomic="true" className="shrink-0 font-mono text-xs tabular-nums text-fg-muted">
          {posicao}
        </span>
      </div>

      {camposNaoLidos && (
        <div className="rounded-[var(--radius-card)] border border-border bg-surface p-3 text-center">
          <p className="text-xs text-fg-muted">Não consegui ler o valor/data: preencha para registrar.</p>
        </div>
      )}

      {/* Formulário */}
      <div className="flex flex-col gap-3 rounded-[var(--radius-card)] border border-border bg-surface p-4">
        {/* Remetente informativo */}
        <div className="flex items-start justify-between gap-2">
          <div className="flex flex-col gap-1">
            <span className="text-xs leading-none font-medium text-fg-muted select-none">De quem</span>
            <p className="text-sm font-medium text-fg">{pendente.destinatario ?? "Não identificado"}</p>
          </div>
          {aoTrocarParaDespesa && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              aria-disabled={ocupado || undefined}
              onClick={() => {
                if (ocupado) return;
                aoTrocarParaDespesa({
                  valorCentavos: parseCentavosInput(valor),
                  dataPagamento: brParaIso(expandirAnoData(data)),
                });
              }}
            >
              Tratar como despesa
            </Button>
          )}
        </div>

        {/* Linha: Valor e Data */}
        <div className="grid grid-cols-2 gap-3">
          <div className="flex flex-col gap-1">
            <Label htmlFor="caixa-receita-valor" className="text-xs text-fg-muted">
              Valor (R$)
            </Label>
            <Input
              autoFocus
              ref={valorRef}
              id="caixa-receita-valor"
              value={valor}
              onChange={(e) => {
                setValor(e.target.value);
                setErro(null);
              }}
              placeholder="0,00"
              readOnly={ocupado}
              {...invalido("valor")}
            />
          </div>

          <div className="flex flex-col gap-1">
            <Label htmlFor="caixa-receita-data" className="text-xs text-fg-muted">
              Data do recebimento
            </Label>
            <Input
              ref={dataRef}
              id="caixa-receita-data"
              value={data}
              onChange={(e) => {
                setData(mascararData(e.target.value));
                setErro(null);
              }}
              placeholder="DD/MM/AAAA"
              readOnly={ocupado}
              {...invalido("data")}
            />
          </div>
        </div>

        {/* Descrição */}
        <div className="flex flex-col gap-1">
          <Label htmlFor="caixa-receita-descricao" className="text-xs text-fg-muted">
            Descrição
          </Label>
          <Input
            ref={descricaoRef}
            id="caixa-receita-descricao"
            value={descricao}
            onChange={(e) => {
              setDescricao(e.target.value);
              setErro(null);
            }}
            maxLength={80}
            readOnly={ocupado}
            {...invalido("descricao")}
          />
        </div>

        {/* Tipo */}
        <div className="flex flex-col gap-1">
          <Label htmlFor="caixa-receita-tipo" className="text-xs text-fg-muted">
            Tipo
          </Label>
          <Select
            value={tipo}
            open={ocupado ? false : tipoAberto}
            onOpenChange={(prox) => {
              if (!ocupado) setTipoAberto(prox);
            }}
            onValueChange={(v) => {
              if (!ocupado) {
                setTipo(v as TipoReceitaExtra);
                setErro(null);
              }
            }}
            readOnly={ocupado}
          >
            <SelectTrigger id="caixa-receita-tipo" aria-disabled={ocupado || undefined}>
              <SelectValue>{(v: TipoReceitaExtra) => ROTULO_TIPO[v]}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              {TIPOS.map((t) => (
                <SelectItem key={t} value={t}>
                  {ROTULO_TIPO[t]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      {erro && <Aviso id={ID_ERRO}>{erro.texto}</Aviso>}

      {/* Botões */}
      <div className="flex items-center justify-between gap-2 pt-1">
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            disabled={!podePular}
            aria-disabled={ocupado || !podePular || undefined}
            onClick={() => {
              if (ocupado || !podePular) return;
              travar((liberar) => {
                aoPular();
                liberar();
              });
            }}
          >
            Pular
          </Button>
          <Button
            variant="outline"
            aria-busy={acaoEmVoo === "lixeira" || undefined}
            aria-disabled={ocupado || undefined}
            onClick={() => {
              if (ocupado) return;
              if (!confirmandoLixeira) {
                setConfirmandoLixeira(true);
                return;
              }
              executarLixeira();
            }}
          >
            {acaoEmVoo === "lixeira"
              ? "Descartando…"
              : confirmandoLixeira
                ? "Confirmar Lixeira?"
                : "Não é receita"}
          </Button>
        </div>

        <Button
          disabled={!valido}
          aria-busy={acaoEmVoo === "registrar" || undefined}
          aria-disabled={ocupado || !valido || undefined}
          onClick={() => !ocupado && valido && executarRegistrar()}
        >
          {acaoEmVoo === "registrar" ? "Registrando…" : "Registrar como receita extra"}
        </Button>
      </div>
    </div>
  );
}
