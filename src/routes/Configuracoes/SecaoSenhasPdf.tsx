import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { Plus } from "lucide-react";
import { Input } from "@/components/ui/input";
import { useVoltarFoco } from "@/hooks/useAcaoInline";
import { useSenhasPdfListar, useSenhasPdfRemover, useSenhasPdfSalvar } from "@/hooks/useSenhasPdf";
import { mensagemDeErro } from "@/lib/erros";
import { avisarErro, avisarGravado } from "@/lib/feedback";
import type { EmissorSenhaPdf, SalvarSenhaPdfResultado } from "@/types/configuracoes";
import { SECAO_SENHAS_PDF, type EstadoNavegacaoConfig } from "./ancoras";
import {
  aoTeclarInline,
  BOTAO_DANGER,
  BOTAO_PRIMARIO,
  BOTAO_SECUNDARIO,
  CampoTexto,
  CartaoConfig,
  FalhaLeitura,
  focarSecao,
  focarSeNinguemMoveu,
  lembrarFoco,
  LinhaConfig,
} from "./SecaoConfig";

const ID_ADICIONAR = "senha-pdf-adicionar";

function avisarSalvo({ reprocessados }: SalvarSenhaPdfResultado) {
  avisarGravado(
    reprocessados === 0
      ? "Senha salva. Nenhum PDF com esse trecho no nome por enquanto."
      : `Senha salva. ${reprocessados} ${reprocessados === 1 ? "PDF lido" : "PDFs lidos"} de novo.`,
  );
}

export interface SecaoSenhasPdfProps {
  parte: "basico";
  senhaPdfFalta?: boolean;
}

/**
 * Exibe uma única linha «Senhas de PDF» com botão «Salvar senha» / «Ver senhas».
 * Ao clicar, a lista/formulário expandem inline.
 */
export function SecaoSenhasPdf({ senhaPdfFalta = false }: SecaoSenhasPdfProps) {
  const { data: emissores, isPending, isError, refetch } = useSenhasPdfListar();
  const { state, pathname } = useLocation();
  const navigate = useNavigate();
  const ancora = useRef<HTMLDivElement>(null);
  const emVooCountRef = useRef(0);
  const idPainel = useId();
  const veioDoExtrato = (state as EstadoNavegacaoConfig | null)?.secao === SECAO_SENHAS_PDF;
  const [expandido, setExpandido] = useState(veioDoExtrato);
  const botaoVer = useVoltarFoco(expandido);

  const registrarEmVoo = useCallback((delta: 1 | -1) => {
    emVooCountRef.current = Math.max(0, emVooCountRef.current + delta);
  }, []);

  const qtdSenhas = emissores?.length ?? 0;

  useEffect(() => {
    if (!veioDoExtrato) return;
    const comportamento = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ? "auto" : "smooth";
    ancora.current?.scrollIntoView?.({ block: "start", behavior: comportamento });
    // Consome a âncora: trocar de aba e voltar remonta a seção, e sem isto ela rolaria de novo.
    navigate(pathname, { replace: true, state: null });
  }, [veioDoExtrato, navigate, pathname]);

  const descricao = senhaPdfFalta
    ? `${qtdSenhas} salvas. 1 fatura não abriu por falta de senha.`
    : `${qtdSenhas} salvas. Todas as faturas abrem.`;
  const rotuloBotao = senhaPdfFalta ? "Salvar senha" : "Ver senhas";

  return (
    <div ref={ancora} className="flex flex-col scroll-mt-6">
      <LinhaConfig
        id={SECAO_SENHAS_PDF}
        tabIndex={-1}
        rotulo="Senhas de PDF"
        detalhe={isPending ? "Carregando…" : isError ? "—" : descricao}
        falhouLeitura={isError}
        aoTentarDeNovo={() => void refetch()}
      >
        <button
          ref={botaoVer}
          type="button"
          aria-expanded={expandido}
          aria-controls={expandido ? idPainel : undefined}
          onClick={() => setExpandido((v) => !v)}
          className={BOTAO_SECUNDARIO}
        >
          {rotuloBotao}
        </button>
      </LinhaConfig>
      {expandido && (
        <div
          id={idPainel}
          onKeyDown={(e) => {
            if (e.key !== "Escape") return;
            if (
              e.defaultPrevented ||
              e.repeat ||
              e.nativeEvent.isComposing ||
              e.keyCode === 229 ||
              e.ctrlKey ||
              e.altKey ||
              e.metaKey
            ) {
              return;
            }
            if (emVooCountRef.current > 0) return;
            e.preventDefault();
            e.stopPropagation();
            setExpandido(false);
          }}
          className="border-l-2 border-border-hover pl-3.5"
        >
          {isPending ? (
            <CartaoConfig>
              <p role="status" className="text-xs text-fg-muted">Carregando…</p>
            </CartaoConfig>
          ) : isError ? (
            <CartaoConfig>
              <FalhaLeitura aoTentarDeNovo={() => void refetch()} />
            </CartaoConfig>
          ) : (
            emissores?.map((emissor) => (
              <EmissorSalvo key={emissor.id} emissor={emissor} aoMudarEmVoo={registrarEmVoo} />
            ))
          )}
          <FormNovoEmissor
            vazio={!isPending && !isError && emissores?.length === 0}
            aoMudarEmVoo={registrarEmVoo}
          />
        </div>
      )}
    </div>
  );
}

/** A linha removida some: o foco vai ao "Adicionar emissor" (sempre presente) ou ao título. */
function focarDepoisDeRemover() {
  const adicionar = document.getElementById(ID_ADICIONAR);
  if (adicionar) adicionar.focus();
  else focarSecao(SECAO_SENHAS_PDF);
}

type ModoEmissor = "ver" | "substituir" | "remover";

function EmissorSalvo({
  emissor,
  aoMudarEmVoo,
}: {
  emissor: EmissorSenhaPdf;
  aoMudarEmVoo: (delta: 1 | -1) => void;
}) {
  const salvar = useSenhasPdfSalvar();
  const remover = useSenhasPdfRemover();
  const emVooRef = useRef(false);
  const [enviando, setEnviando] = useState<"salvar" | "remover" | null>(null);
  const [modo, setModo] = useState<ModoEmissor>("ver");
  const [senha, setSenha] = useState("");
  const [erro, setErro] = useState<string | null>(null);
  const botaoSubstituir = useVoltarFoco(modo === "substituir");
  const botaoRemover = useVoltarFoco(modo === "remover");
  const idCampo = `senha-pdf-${emissor.id}`;
  const idErro = `${idCampo}-erro`;

  const salvando = salvar.isPending || enviando === "salvar";
  const removendo = remover.isPending || enviando === "remover";
  const emVoo = salvando || removendo;

  function voltar() {
    setSenha("");
    setErro(null);
    setModo("ver");
  }

  /** Esc/Cancelar com a gravação em voo não desfariam nada: ficam sem efeito até ela terminar. */
  function cancelar() {
    if (emVooRef.current || emVoo) return;
    if (!salvar.isPending) salvar.reset?.();
    if (!remover.isPending) remover.reset?.();
    voltar();
  }

  function substituir(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault();
    if (emVooRef.current) return;
    if (!senha) {
      setErro("Informe a nova senha.");
      document.getElementById(idCampo)?.focus();
      return;
    }
    setErro(null);
    emVooRef.current = true;
    setEnviando("salvar");
    aoMudarEmVoo(1);
    salvar
      .mutateAsync({ id: emissor.id, rotulo: emissor.rotulo, padrao: emissor.padrao, senha })
      .then((resultado) => {
        voltar();
        avisarSalvo(resultado);
      })
      .catch((falha: unknown) => avisarErro(`Não foi possível salvar a senha: ${mensagemDeErro(falha)}`))
      .finally(() => {
        if (!salvar.isPending) salvar.reset?.();
        emVooRef.current = false;
        setEnviando(null);
        aoMudarEmVoo(-1);
      });
  }

  /** `mutateAsync`: a linha desmonta quando a lista recarrega, e o callback do `mutate` se perderia junto. */
  function removerEmissor() {
    if (emVooRef.current) return;
    const origem = lembrarFoco();
    emVooRef.current = true;
    setEnviando("remover");
    aoMudarEmVoo(1);
    remover
      .mutateAsync(emissor.id)
      .then(() => {
        avisarGravado(`Senha de ${emissor.rotulo} removida.`);
        focarSeNinguemMoveu(origem, focarDepoisDeRemover);
      })
      .catch((falha: unknown) => avisarErro(`Não foi possível remover: ${mensagemDeErro(falha)}`))
      .finally(() => {
        if (!remover.isPending) remover.reset?.();
        emVooRef.current = false;
        setEnviando(null);
        aoMudarEmVoo(-1);
      });
  }

  return (
    <LinhaConfig
      rotulo={emissor.rotulo}
      emLinhaPropria={modo !== "ver"}
      detalhe={
        <>
          Arquivos com <span className="font-mono text-fg">{emissor.padrao}</span> no nome
        </>
      }
    >
      {modo === "substituir" ? (
        <form onSubmit={substituir} onKeyDown={aoTeclarInline(cancelar)} className="flex flex-wrap items-center gap-2">
          <Input
            id={idCampo}
            type="password"
            autoComplete="new-password"
            aria-label={`Nova senha de ${emissor.rotulo}`}
            placeholder="Nova senha"
            value={senha}
            aria-invalid={erro ? true : undefined}
            aria-describedby={erro ? idErro : undefined}
            onChange={(e) => {
              setSenha(e.target.value);
              if (erro) setErro(null);
            }}
            className="w-36"
            autoFocus
          />
          <button
            type="submit"
            aria-disabled={salvando || !senha || undefined}
            aria-busy={salvando || undefined}
            className={BOTAO_PRIMARIO}
          >
            {salvando ? "Salvando…" : "Salvar"}
          </button>
          <button
            type="button"
            onClick={cancelar}
            aria-disabled={salvando || undefined}
            className={BOTAO_SECUNDARIO}
          >
            Cancelar
          </button>
          {erro && (
            <p id={idErro} role="alert" className="basis-full text-xs text-negative">
              {erro}
            </p>
          )}
        </form>
      ) : modo === "remover" ? (
        <div
          role="group"
          aria-label={`Remover a senha de ${emissor.rotulo}`}
          onKeyDown={aoTeclarInline(cancelar)}
          className="flex flex-wrap items-center gap-2"
        >
          <span className="text-xs text-negative">Remover a senha de {emissor.rotulo}?</span>
          <button
            type="button"
            onClick={removerEmissor}
            aria-disabled={removendo || undefined}
            aria-busy={removendo || undefined}
            aria-label={
              removendo
                ? `Removendo a senha de ${emissor.rotulo}`
                : `Remover a senha de ${emissor.rotulo} agora`
            }
            className={BOTAO_DANGER}
          >
            {removendo ? "Removendo…" : "Remover"}
          </button>
          <button
            type="button"
            autoFocus
            onClick={cancelar}
            aria-disabled={removendo || undefined}
            className={BOTAO_SECUNDARIO}
          >
            Cancelar
          </button>
        </div>
      ) : (
        <>
          <span className="font-mono text-sm tracking-widest text-fg-muted" aria-label="senha salva">
            ••••
          </span>
          <button
            ref={botaoSubstituir}
            type="button"
            onClick={() => setModo("substituir")}
            aria-label={`Substituir senha de ${emissor.rotulo}`}
            className={BOTAO_SECUNDARIO}
          >
            Substituir
          </button>
          <button
            ref={botaoRemover}
            type="button"
            onClick={() => setModo("remover")}
            aria-label={`Remover senha de ${emissor.rotulo}`}
            className={BOTAO_SECUNDARIO}
          >
            Remover
          </button>
        </>
      )}
    </LinhaConfig>
  );
}

const CAMPOS_NOVO_EMISSOR = ["senha-pdf-rotulo", "senha-pdf-padrao", "senha-pdf-senha"] as const;
const MENSAGENS_NOVO_EMISSOR = [
  "Informe o nome do emissor.",
  "Informe o trecho do nome do arquivo.",
  "Informe a senha do PDF.",
] as const;

interface ErroNovoEmissor {
  campo: (typeof CAMPOS_NOVO_EMISSOR)[number];
  mensagem: string;
}

function FormNovoEmissor({
  vazio,
  aoMudarEmVoo,
}: {
  vazio: boolean;
  aoMudarEmVoo: (delta: 1 | -1) => void;
}) {
  const salvar = useSenhasPdfSalvar();
  const emVooRef = useRef(false);
  const [enviando, setEnviando] = useState(false);
  const [aberto, setAberto] = useState(false);
  const [rotulo, setRotulo] = useState("");
  const [padrao, setPadrao] = useState("");
  const [senha, setSenha] = useState("");
  const [erro, setErro] = useState<ErroNovoEmissor | null>(null);
  const botaoAbrir = useVoltarFoco(aberto);
  const salvando = salvar.isPending || enviando;
  const valores = [rotulo.trim(), padrao.trim(), senha];
  const completo = valores.every((valor) => valor !== "");

  const mudarRotulo = useCallback((valor: string) => {
    setRotulo(valor);
    setErro(null);
  }, []);
  const mudarPadrao = useCallback((valor: string) => {
    setPadrao(valor);
    setErro(null);
  }, []);
  const mudarSenha = useCallback((valor: string) => {
    setSenha(valor);
    setErro(null);
  }, []);

  function fechar() {
    setRotulo("");
    setPadrao("");
    setSenha("");
    setErro(null);
    setAberto(false);
  }

  function cancelar() {
    if (emVooRef.current || salvando) return;
    if (!salvar.isPending) salvar.reset?.();
    fechar();
  }

  function adicionar(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault();
    if (emVooRef.current) return;
    // Enter com campo vazio leva ao próximo campo a preencher, em vez de não fazer nada.
    const indiceVazio = valores.findIndex((valor) => valor === "");
    if (indiceVazio !== -1) {
      const campo = CAMPOS_NOVO_EMISSOR[indiceVazio];
      setErro({ campo, mensagem: MENSAGENS_NOVO_EMISSOR[indiceVazio] });
      document.getElementById(campo)?.focus();
      return;
    }
    setErro(null);
    emVooRef.current = true;
    setEnviando(true);
    aoMudarEmVoo(1);
    salvar
      .mutateAsync({ rotulo: rotulo.trim(), padrao: padrao.trim(), senha })
      .then((resultado) => {
        fechar();
        avisarSalvo(resultado);
      })
      .catch((falha: unknown) => avisarErro(`Não foi possível salvar a senha: ${mensagemDeErro(falha)}`))
      .finally(() => {
        if (!salvar.isPending) salvar.reset?.();
        emVooRef.current = false;
        setEnviando(false);
        aoMudarEmVoo(-1);
      });
  }

  if (!aberto) {
    const botao = (
      <button
        ref={botaoAbrir}
        id={ID_ADICIONAR}
        type="button"
        onClick={() => setAberto(true)}
        className={BOTAO_SECUNDARIO}
      >
        <Plus aria-hidden="true" className="size-3.5" />
        Adicionar emissor
      </button>
    );
    // Mesma árvore com e sem emissores: o botão não remonta quando o último é removido
    // (o foco levado a ele antes da lista recarregar continuaria nele).
    return (
      <CartaoConfig>
        {vazio && (
          <div className="min-w-0 flex-1 basis-56">
            <div className="text-sm text-fg">Nenhuma senha salva</div>
            <div className="mt-0.5 text-xs text-fg-muted">
              Quando uma fatura pedir senha para abrir, salve aqui a do emissor e o app volta a ler o valor.
            </div>
          </div>
        )}
        {botao}
      </CartaoConfig>
    );
  }

  return (
    <CartaoConfig>
      <form onSubmit={adicionar} onKeyDown={aoTeclarInline(cancelar)} className="flex w-full flex-col gap-3">
        <CampoTexto
          id={CAMPOS_NOVO_EMISSOR[0]}
          rotulo="Emissor"
          placeholder="Claro"
          valor={rotulo}
          aoMudar={mudarRotulo}
          invalido={erro?.campo === CAMPOS_NOVO_EMISSOR[0]}
          descritoPor="senha-pdf-novo-erro"
          autoFocus
        />
        <CampoTexto
          id={CAMPOS_NOVO_EMISSOR[1]}
          rotulo="Trecho do nome do arquivo"
          placeholder="claro"
          valor={padrao}
          aoMudar={mudarPadrao}
          invalido={erro?.campo === CAMPOS_NOVO_EMISSOR[1]}
          descritoPor="senha-pdf-novo-erro"
        />
        <CampoTexto
          id={CAMPOS_NOVO_EMISSOR[2]}
          rotulo="Senha do PDF"
          valor={senha}
          aoMudar={mudarSenha}
          invalido={erro?.campo === CAMPOS_NOVO_EMISSOR[2]}
          descritoPor="senha-pdf-novo-erro"
          senha
        />
        {erro && (
          <p id="senha-pdf-novo-erro" role="alert" className="text-xs text-negative">
            {erro.mensagem}
          </p>
        )}
        <div className="flex gap-2">
          <button
            type="submit"
            aria-disabled={salvando || !completo || undefined}
            aria-busy={salvando || undefined}
            className={BOTAO_PRIMARIO}
          >
            {salvando ? "Salvando…" : "Adicionar"}
          </button>
          <button
            type="button"
            onClick={cancelar}
            aria-disabled={salvando || undefined}
            className={BOTAO_SECUNDARIO}
          >
            Cancelar
          </button>
        </div>
      </form>
    </CartaoConfig>
  );
}
