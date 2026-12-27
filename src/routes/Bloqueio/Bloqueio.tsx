import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { useNavigate } from "react-router-dom";
import { ArrowBigUpDash, CircleAlert, KeyRound, Lock } from "lucide-react";
import { BarraGravacao } from "@/components/layout/BarraGravacao";
import { Titlebar } from "@/components/layout/Titlebar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useRecuperarPin, useSegurancaRead, useSegurancaVerificar } from "@/hooks/useSeguranca";
import { mensagemDeErro } from "@/lib/erros";
import { marcarDesbloqueado } from "@/lib/trava";
import { ChaveDeRecuperacao } from "./ChaveDeRecuperacao";

function textoDaEspera(segundos: number): string {
  if (segundos < 60) {
    return `${Math.max(1, segundos)} s`;
  }
  return `${Math.ceil(segundos / 60)} min`;
}

function mensagemDeBloqueio(segundos: number): string {
  return `Muitas tentativas. Tente de novo em ${textoDaEspera(segundos)}.`;
}

function AvisoCapsLock({ id }: { id: string }) {
  return (
    <p id={id} role="status" className="flex items-center gap-1.5 text-xs text-warning">
      <ArrowBigUpDash className="size-3.5" aria-hidden="true" />
      Caps Lock ligado.
    </p>
  );
}

export function Bloqueio() {
  const navigate = useNavigate();
  const { data: seguranca, isPending, isError, isFetching, refetch } = useSegurancaRead();
  // Falhar fechado: sem ler a segurança não se sabe se há PIN, então não abre o app.
  const leituraFalhou = isError === true && seguranca === undefined;
  const verificar = useSegurancaVerificar();
  const recuperarPin = useRecuperarPin();

  const [senha, setSenha] = useState("");
  const [erro, setErro] = useState<string | null>(null);
  const [mostrarSenha, setMostrarSenha] = useState(false);
  const [capsLigado, setCapsLigado] = useState(false);

  // Painel de recuperação
  const [painelRecuperar, setPainelRecuperar] = useState(false);
  const [chaveNova, setChaveNova] = useState<string | null>(null);
  const [chave, setChave] = useState("");
  const [pinNovo, setPinNovo] = useState("");
  const [repetirPin, setRepetirPin] = useState("");
  const [mostrarChave, setMostrarChave] = useState(false);
  const [mostrarPin, setMostrarPin] = useState(false);
  const [erroChave, setErroChave] = useState<string | null>(null);
  const [erroPinNovo, setErroPinNovo] = useState<string | null>(null);
  const [erroRepetirPin, setErroRepetirPin] = useState<string | null>(null);
  const [erroGeralRecuperar, setErroGeralRecuperar] = useState<string | null>(null);

  const idCampo = useId();
  const idCaps = useId();
  const idErro = useId();
  const idChave = useId();
  const idPinNovo = useId();
  const idRepetirPin = useId();

  const verificando = verificar.isPending;
  const enviando = useRef(false);
  const enviandoRecuperar = useRef(false);
  const tentandoRefetchRef = useRef(false);
  const campoRef = useRef<HTMLInputElement>(null);
  const chaveRef = useRef<HTMLInputElement>(null);
  const pinNovoRef = useRef<HTMLInputElement>(null);
  const repetirPinRef = useRef<HTMLInputElement>(null);

  const doRust =
    typeof seguranca?.bloqueadoSegundos === "number" && seguranca.bloqueadoSegundos > 0
      ? seguranca.bloqueadoSegundos
      : null;
  const [contagem, setContagem] = useState<{
    origem: "rust" | "erro";
    origemDoRust: number | null;
    segundos: number;
    jaAnunciado: boolean;
  } | null>(null);
  const prazoRef = useRef<number | null>(null);
  const epocaLockoutRef = useRef(0);
  const refetchEmVooEpocaRef = useRef<number | null>(null);
  const contagemRef = useRef(contagem);
  useEffect(() => {
    contagemRef.current = contagem;
  }, [contagem]);
  const contagemAtiva =
    contagem &&
    (contagem.origem === "erro"
      ? contagem.segundos > 0 || contagem.origemDoRust === doRust
      : contagem.origemDoRust === doRust)
      ? contagem
      : null;
  const segundosRestantes = contagemAtiva ? contagemAtiva.segundos : doRust;
  const jaAnunciado = contagemAtiva?.jaAnunciado === true;

  const bloqueado = segundosRestantes !== null && segundosRestantes > 0;
  const mensagemAlerta = bloqueado ? mensagemDeBloqueio(segundosRestantes) : erro;

  // Sem bloqueio configurado (ou ainda carregando), não há o que desbloquear
  // aqui — manda de volta pro app. Cobre tanto acesso direto à rota quanto
  // o usuário ter desativado o bloqueio em outra aba/instância.
  useEffect(() => {
    if (!isPending && !leituraFalhou && !seguranca?.ativo) {
      navigate("/", { replace: true });
    }
  }, [isPending, leituraFalhou, seguranca, navigate]);

  useEffect(() => {
    if (isPending || leituraFalhou || chaveNova) return;
    if (painelRecuperar) {
      chaveRef.current?.focus();
    } else {
      campoRef.current?.focus();
    }
  }, [isPending, leituraFalhou, painelRecuperar, chaveNova]);

  // Prazo em relógio real atualizado apenas em efeito (nunca mutar ref nem ler Date.now() no render).
  useEffect(() => {
    if (refetchEmVooEpocaRef.current !== null && refetchEmVooEpocaRef.current !== epocaLockoutRef.current) {
      return;
    }
    if (doRust !== null) {
      prazoRef.current = Date.now() + doRust * 1000;
    } else if (contagemRef.current?.origem !== "erro" || contagemRef.current.segundos === 0) {
      prazoRef.current = null;
    }
  }, [doRust]);

  // Contagem do bloqueio: um só intervalo enquanto durar e releitura em efeito separado.
  useEffect(() => {
    if (!bloqueado) return;
    function atualizarRestante() {
      if (prazoRef.current === null) return;
      const agora = Date.now();
      const faltaMs = prazoRef.current - agora;
      const restante = Math.max(0, Math.ceil(faltaMs / 1000));
      setContagem((anterior) => ({
        origem: anterior?.origem ?? "rust",
        origemDoRust: doRust,
        segundos: restante,
        jaAnunciado: true,
      }));
    }
    const timer = setInterval(atualizarRestante, 1000);
    return () => clearInterval(timer);
  }, [bloqueado, doRust]);

  useEffect(() => {
    function aoMudarVisibilidade() {
      if (document.visibilityState === "visible") {
        if (prazoRef.current !== null) {
          const agora = Date.now();
          const faltaMs = prazoRef.current - agora;
          const restante = Math.max(0, Math.ceil(faltaMs / 1000));
          setContagem((anterior) => ({
            origem: anterior?.origem ?? "rust",
            origemDoRust: doRust,
            segundos: restante,
            jaAnunciado: true,
          }));
        }
        const epoca = epocaLockoutRef.current;
        refetchEmVooEpocaRef.current = epoca;
        void Promise.resolve(refetch()).finally(() => {
          if (refetchEmVooEpocaRef.current === epoca) {
            refetchEmVooEpocaRef.current = null;
          }
        });
      }
    }
    document.addEventListener("visibilitychange", aoMudarVisibilidade);
    return () => document.removeEventListener("visibilitychange", aoMudarVisibilidade);
  }, [refetch, doRust]);

  useEffect(() => {
    if (segundosRestantes === 0) {
      setErro((atual) => (atual?.includes("Muitas tentativas") ? null : atual));
      const epoca = epocaLockoutRef.current;
      refetchEmVooEpocaRef.current = epoca;
      void Promise.resolve(refetch()).finally(() => {
        if (refetchEmVooEpocaRef.current === epoca) {
          refetchEmVooEpocaRef.current = null;
        }
      });
    }
  }, [segundosRestantes, refetch]);

  function limparCamposRecuperacao() {
    setChave("");
    setPinNovo("");
    setRepetirPin("");
    setMostrarChave(false);
    setMostrarPin(false);
  }

  function fecharPainelRecuperar() {
    if (enviandoRecuperar.current || recuperarPin.isPending) return;
    setPainelRecuperar(false);
    setCapsLigado(false);
    limparCamposRecuperacao();
    setErroChave(null);
    setErroPinNovo(null);
    setErroRepetirPin(null);
    setErroGeralRecuperar(null);
  }

  // Tecla Escape fecha o painel de recuperação, mas nunca a janela da chave nova
  useEffect(() => {
    function tratarTeclas(e: globalThis.KeyboardEvent) {
      if (e.key === "Escape") {
        if (chaveNova) {
          e.stopPropagation();
          return;
        }
        if (painelRecuperar && !enviandoRecuperar.current && !recuperarPin.isPending) {
          fecharPainelRecuperar();
        }
      }
    }
    window.addEventListener("keydown", tratarTeclas);
    return () => window.removeEventListener("keydown", tratarTeclas);
  }, [painelRecuperar, chaveNova, recuperarPin.isPending]);

  function lerCapsLock(e: KeyboardEvent<HTMLInputElement>) {
    setCapsLigado(e.getModifierState("CapsLock"));
  }

  function aoTeclar(e: KeyboardEvent<HTMLInputElement>) {
    lerCapsLock(e);
    if (e.key === "Escape" && !verificando && !bloqueado) {
      setSenha("");
      setErro(null);
    }
  }

  function tentarDesbloquear(e: FormEvent) {
    e.preventDefault();
    if (!seguranca || !senha || enviando.current || verificando || bloqueado) return;
    enviando.current = true;
    setErro(null);
    verificar.mutate(senha, {
      onSuccess: (correta) => {
        if (correta) {
          marcarDesbloqueado();
          navigate("/", { replace: true });
          return;
        }
        setErro("Senha incorreta. Confira o Caps Lock e digite de novo.");
        setSenha("");
        campoRef.current?.focus();
      },
      onError: (err: unknown) => {
        const msg = err == null ? "" : mensagemDeErro(err);
        if (msg.includes("Muitas tentativas")) {
          setSenha("");
          campoRef.current?.focus();
          const matchMin = msg.match(/(\d+)\s*min/);
          const matchSeg = msg.match(/(\d+)\s*s/);
          const segundos = matchMin
            ? parseInt(matchMin[1], 10) * 60
            : matchSeg
              ? parseInt(matchSeg[1], 10)
              : null;
          if (segundos !== null) {
            setErro(null);
            epocaLockoutRef.current += 1;
            prazoRef.current = Date.now() + segundos * 1000;
            setContagem({ origem: "erro", origemDoRust: doRust, segundos, jaAnunciado: false });
          } else {
            setErro(msg);
            refetch();
          }
        } else {
          setErro("Não deu para conferir a senha agora. Tente de novo em alguns segundos.");
        }
      },
      onSettled: () => {
        enviando.current = false;
      },
    });
  }

  function tentarRecuperar(e: FormEvent) {
    e.preventDefault();
    if (enviandoRecuperar.current || recuperarPin.isPending) return;

    let temErro = false;
    let primeiroInvalido: HTMLInputElement | null = null;
    if (!chave.trim()) {
      setErroChave("Digite a chave de recuperação.");
      temErro = true;
      primeiroInvalido ??= chaveRef.current;
    } else {
      setErroChave(null);
    }

    if (pinNovo.length < 4) {
      setErroPinNovo("O PIN precisa ter pelo menos 4 caracteres.");
      temErro = true;
      primeiroInvalido ??= pinNovoRef.current;
    } else {
      setErroPinNovo(null);
    }

    if (!repetirPin) {
      setErroRepetirPin("Repita o novo PIN.");
      temErro = true;
      primeiroInvalido ??= repetirPinRef.current;
    } else if (pinNovo !== repetirPin) {
      setErroRepetirPin("Os dois campos de PIN precisam ser iguais.");
      temErro = true;
      primeiroInvalido ??= repetirPinRef.current;
    } else {
      setErroRepetirPin(null);
    }

    if (temErro) {
      primeiroInvalido?.focus();
      return;
    }

    enviandoRecuperar.current = true;
    setErroGeralRecuperar(null);

    recuperarPin.mutate(
      { codigo: chave.trim(), senhaNova: pinNovo },
      {
        onSuccess: (novaChave) => {
          limparCamposRecuperacao();
          marcarDesbloqueado();
          setChaveNova(novaChave);
        },
        onError: (err: unknown) => {
          const msg = err == null ? "" : mensagemDeErro(err);
          setErroGeralRecuperar(msg || "Não foi possível recuperar o PIN.");
          chaveRef.current?.focus();
        },
        onSettled: () => {
          enviandoRecuperar.current = false;
        },
      }
    );
  }

  async function tentarDeNovo() {
    if (isFetching || tentandoRefetchRef.current) return;
    tentandoRefetchRef.current = true;
    try {
      await refetch();
    } finally {
      tentandoRefetchRef.current = false;
    }
  }

  return (
    <div className="flex h-screen flex-col bg-bg text-fg">
      <Titlebar />
      <BarraGravacao />
      <main className="flex flex-1 items-center-safe justify-center overflow-x-clip overflow-y-auto bg-[radial-gradient(circle_at_50%_32%,rgba(34,211,238,0.08),transparent_52%)] p-4">
        {leituraFalhou ? (
          <div className="flex w-full max-w-sm flex-col items-center gap-4 text-center">
            <Lock className="size-8 text-fg-muted" aria-hidden="true" />
            <div>
              <h1 className="text-xl font-semibold tracking-tight text-fg">Planejador de Contas está bloqueado</h1>
              <p role="alert" className="mt-1 text-xs text-negative">
                Não deu para ler a proteção. O app continua travado.
              </p>
            </div>
            <Button
              autoFocus
              className="w-full"
              aria-disabled={Boolean(isFetching) || undefined}
              aria-busy={Boolean(isFetching) || undefined}
              onClick={() => void tentarDeNovo()}
            >
              {isFetching ? "Tentando de novo…" : "Tentar de novo"}
            </Button>
          </div>
        ) : chaveNova ? (
          <ChaveDeRecuperacao
            chave={chaveNova}
            aoConcluir={() => {
              marcarDesbloqueado();
              setChaveNova(null);
              navigate("/", { replace: true });
            }}
          />
        ) : painelRecuperar ? (
          <form
            onSubmit={tentarRecuperar}
            aria-busy={recuperarPin.isPending || undefined}
            className="flex w-full max-w-sm flex-col gap-3 text-left"
          >
            <div className="text-center">
              <KeyRound className="mx-auto size-8 text-fg-muted" aria-hidden="true" />
              <h1 className="mt-2 text-xl font-semibold tracking-tight text-fg">Recuperar o PIN</h1>
              <p className="mt-1 text-xs text-fg-muted">
                Digite a chave de recuperação guardada no Bitwarden e escolha um PIN novo.
              </p>
            </div>

            <div className="flex flex-col gap-1">
              <div className="flex items-center justify-between">
                <label htmlFor={idChave} className="text-xs text-fg-muted">
                  Chave de recuperação
                </label>
                <button
                  type="button"
                  onClick={() => setMostrarChave(!mostrarChave)}
                  aria-controls={idChave}
                  aria-label={mostrarChave ? "Ocultar chave de recuperação" : "Mostrar chave de recuperação"}
                  className="inline-flex min-h-6 items-center rounded px-1.5 -my-1 -mr-1.5 text-[11px] text-fg-muted hover:text-fg focus-visible:outline-2 focus-visible:outline-focus"
                >
                  {mostrarChave ? "Ocultar" : "Mostrar"}
                </button>
              </div>
              <Input
                ref={chaveRef}
                id={idChave}
                type={mostrarChave ? "text" : "password"}
                autoComplete="off"
                spellCheck={false}
                value={chave}
                onChange={(e) => {
                  setChave(e.target.value);
                  setErroChave(null);
                  setErroGeralRecuperar(null);
                }}
                readOnly={recuperarPin.isPending}
                aria-invalid={erroChave ? true : undefined}
                aria-describedby={
                  [erroChave && `${idChave}-erro`, erroGeralRecuperar && `${idChave}-erro-geral`]
                    .filter(Boolean)
                    .join(" ") || undefined
                }
                className="font-mono text-xs"
              />
              {erroChave && (
                <p id={`${idChave}-erro`} role="alert" className="text-xs text-negative">
                  {erroChave}
                </p>
              )}
            </div>

            <div className="flex flex-col gap-1">
              <div className="flex items-center justify-between">
                <label htmlFor={idPinNovo} className="text-xs text-fg-muted">
                  PIN novo
                </label>
                <button
                  type="button"
                  onClick={() => setMostrarPin(!mostrarPin)}
                  aria-controls={`${idPinNovo} ${idRepetirPin}`}
                  aria-label={mostrarPin ? "Ocultar PIN novo" : "Mostrar PIN novo"}
                  className="inline-flex min-h-6 items-center rounded px-1.5 -my-1 -mr-1.5 text-[11px] text-fg-muted hover:text-fg focus-visible:outline-2 focus-visible:outline-focus"
                >
                  {mostrarPin ? "Ocultar" : "Mostrar"}
                </button>
              </div>
              <Input
                ref={pinNovoRef}
                id={idPinNovo}
                type={mostrarPin ? "text" : "password"}
                autoComplete="off"
                value={pinNovo}
                onChange={(e) => {
                  setPinNovo(e.target.value);
                  setErroPinNovo(null);
                  setErroGeralRecuperar(null);
                }}
                onKeyDown={lerCapsLock}
                onKeyUp={lerCapsLock}
                onBlur={() => setCapsLigado(false)}
                readOnly={recuperarPin.isPending}
                aria-invalid={erroPinNovo ? true : undefined}
                aria-describedby={[erroPinNovo && `${idPinNovo}-erro`, capsLigado && idCaps].filter(Boolean).join(" ") || undefined}
                className="text-center"
              />
              {erroPinNovo && (
                <p id={`${idPinNovo}-erro`} role="alert" className="text-xs text-negative">
                  {erroPinNovo}
                </p>
              )}
            </div>

            <div className="flex flex-col gap-1">
              <label htmlFor={idRepetirPin} className="text-xs text-fg-muted">
                Repetir PIN novo
              </label>
              <Input
                ref={repetirPinRef}
                id={idRepetirPin}
                type={mostrarPin ? "text" : "password"}
                autoComplete="off"
                value={repetirPin}
                onChange={(e) => {
                  setRepetirPin(e.target.value);
                  setErroRepetirPin(null);
                  setErroGeralRecuperar(null);
                }}
                onKeyDown={lerCapsLock}
                onKeyUp={lerCapsLock}
                onBlur={() => setCapsLigado(false)}
                readOnly={recuperarPin.isPending}
                aria-invalid={erroRepetirPin ? true : undefined}
                aria-describedby={[erroRepetirPin && `${idRepetirPin}-erro`, capsLigado && idCaps].filter(Boolean).join(" ") || undefined}
                className="text-center"
              />
              {erroRepetirPin && (
                <p id={`${idRepetirPin}-erro`} role="alert" className="text-xs text-negative">
                  {erroRepetirPin}
                </p>
              )}
            </div>

            {capsLigado && <AvisoCapsLock id={idCaps} />}

            {erroGeralRecuperar && (
              <p id={`${idChave}-erro-geral`} role="alert" className="flex items-center gap-1.5 text-xs text-negative">
                <CircleAlert className="size-3.5 shrink-0" aria-hidden="true" />
                {erroGeralRecuperar}
              </p>
            )}

            <div className="mt-2 flex flex-col gap-2">
              <Button
                type="submit"
                className="w-full"
                aria-disabled={recuperarPin.isPending || undefined}
                aria-busy={recuperarPin.isPending || undefined}
              >
                {recuperarPin.isPending ? "Trocando PIN…" : "Trocar PIN"}
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={fecharPainelRecuperar}
                aria-disabled={recuperarPin.isPending || undefined}
                className="w-full"
              >
                Cancelar
              </Button>
            </div>
          </form>
        ) : (
          <form
            onSubmit={tentarDesbloquear}
            aria-busy={isPending || verificando || undefined}
            className="flex w-full max-w-sm flex-col items-center gap-4 text-center"
          >
            <Lock className="size-8 text-fg-muted" aria-hidden="true" />
            <div>
              <h1 className="text-xl font-semibold tracking-tight text-fg">Planejador de Contas está bloqueado</h1>
              <p role={isPending ? "status" : undefined} className="mt-1 text-xs text-fg-muted">
                {isPending ? "Carregando proteção…" : "Digite a senha para continuar."}
              </p>
            </div>
            <div className="flex w-full flex-col gap-1.5 text-left">
              <label htmlFor={idCampo} className="text-xs text-fg-muted">
                Senha
              </label>
              <div className="relative w-full">
                <Input
                  ref={campoRef}
                  id={idCampo}
                  type={mostrarSenha ? "text" : "password"}
                  autoComplete="current-password"
                  autoFocus
                  value={senha}
                  onChange={(e) => {
                    setSenha(e.target.value);
                    if (erro) setErro(null);
                  }}
                  onKeyDown={aoTeclar}
                  onKeyUp={lerCapsLock}
                  onBlur={() => setCapsLigado(false)}
                  disabled={isPending}
                  readOnly={verificando || bloqueado}
                  aria-busy={verificando || undefined}
                  aria-invalid={erro && !bloqueado ? true : undefined}
                  aria-describedby={[capsLigado && idCaps, mensagemAlerta && idErro].filter(Boolean).join(" ") || undefined}
                  className="h-11 rounded-xl border-ring bg-surface px-16 text-center text-lg tracking-widest focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-cta/60 focus-visible:ring-offset-2 focus-visible:ring-offset-bg"
                />
                <button
                  type="button"
                  onClick={() => setMostrarSenha((v) => !v)}
                  aria-controls={idCampo}
                  aria-label={mostrarSenha ? "Ocultar senha" : "Mostrar senha"}
                  className="absolute top-1/2 right-2 z-10 inline-flex min-h-6 -translate-y-1/2 items-center rounded px-1.5 text-xs text-fg-muted transition-colors hover:text-fg focus-visible:outline-2 focus-visible:outline-focus"
                >
                  {mostrarSenha ? "Ocultar" : "Mostrar"}
                </button>
              </div>
            </div>
            {capsLigado && <AvisoCapsLock id={idCaps} />}
            {mensagemAlerta && (
              <p
                id={idErro}
                role="alert"
                aria-live={bloqueado && jaAnunciado ? "off" : undefined}
                className="flex items-center gap-1.5 text-xs text-negative"
              >
                <CircleAlert className="size-3.5 shrink-0" aria-hidden="true" />
                {mensagemAlerta}
              </p>
            )}
            <Button
              type="submit"
              className="h-10 w-full rounded-xl"
              disabled={isPending || !senha || bloqueado}
              aria-disabled={verificando || bloqueado || undefined}
              aria-busy={verificando || undefined}
            >
              {verificando ? "Verificando…" : "Desbloquear"}
            </Button>
            {seguranca?.recuperacaoAtiva && (
              <button
                type="button"
                aria-disabled={verificando || undefined}
                onClick={() => {
                  if (enviando.current || verificando) return;
                  setPainelRecuperar(true);
                  setMostrarSenha(false);
                  setCapsLigado(false);
                  setErro(null);
                }}
                className="inline-flex min-h-6 items-center rounded px-2 text-xs text-fg-muted hover:text-fg underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-focus"
              >
                Esqueci o PIN
              </button>
            )}
          </form>
        )}
      </main>
    </div>
  );
}
