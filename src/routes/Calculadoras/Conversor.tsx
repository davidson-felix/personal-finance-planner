import { useId, useMemo, useRef, useState } from "react";
import { ArrowUpDown, ChevronDown } from "lucide-react";
import { AuditoriaFonte } from "@/components/AuditoriaFonte";
import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useTravaDeEnvio } from "@/hooks/useAcaoInline";
import { useConversorTaxas } from "@/hooks/useConversor";
import { usePrivacidade } from "@/hooks/usePrivacidade";
import { CONVERSOR_MAXIMO_CENTESIMOS, MOEDAS, converter, formatar, formatarTaxa, moeda, paisesDaMoeda, taxaDoPar, taxaEmNanos } from "@/lib/moedas";
import { normalizarTexto } from "@/lib/normalizar";
import { mensagemDeErro } from "@/lib/erros";
import { formatCentavosInputMilhar, parseCentavosInput } from "@/lib/format";
import { cn } from "@/lib/utils";
import { CampoNumerico } from "./CampoNumerico";
import { TendenciaDoPar } from "./ConversorTendencia";
import { CascaCalculadora, focarPrimeiroCampo } from "./LayoutCalculadora";
import { Gaveta, ResultadoPrincipal } from "./Resultado";
import { selo } from "./selo";
import { guardarEm, propsDoCampo, useCampo, useEscolha } from "./useCampo";

const onde = guardarEm("conversor");

function Bandeira({ codigo, className }: { codigo: string; className?: string }) {
  const [codigoErro, setCodigoErro] = useState<string | null>(null);
  if (codigoErro === codigo) return null;
  return (
    <img
      src={`/bandeiras/${codigo}.svg`}
      alt=""
      aria-hidden="true"
      width={20}
      height={15}
      loading="lazy"
      onError={() => setCodigoErro(codigo)}
      className={cn("rounded-xs object-cover", className)}
    />
  );
}

/** Seletor buscável (bandeira + código + nome) — mesmo padrão do Central de
 * Comandos (`cmdk` via `Popover`+`Command`), sem precisar de componente novo. */
function SeletorMoeda({ codigo, onChange, id }: { codigo: string; onChange: (codigo: string) => void; id: string }) {
  const [aberto, setAberto] = useState(false);
  const [busca, setBusca] = useState("");
  const buscaRef = useRef<HTMLInputElement>(null);
  const m = moeda(codigo);
  const termo = normalizarTexto(busca);
  const correspondencias = useMemo(() => {
    if (!termo) return MOEDAS.length;
    return MOEDAS.filter((mo) => {
      const palavras = paisesDaMoeda(mo.codigo).map((p) => p.pais);
      return normalizarTexto([`${mo.codigo} ${mo.nome}`, ...palavras].join(" ")).includes(termo);
    }).length;
  }, [termo]);
  const anuncioBusca = !termo
    ? ""
    : correspondencias === 0
      ? "Nenhuma moeda encontrada."
      : correspondencias === 1
        ? "1 moeda encontrada."
        : `${correspondencias} moedas encontradas.`;

  return (
    <Popover
      open={aberto}
      onOpenChange={(proximo) => {
        setAberto(proximo);
        if (!proximo) setBusca("");
      }}
      modal="trap-focus"
    >
      <PopoverTrigger
        id={id}
        aria-labelledby={`${id}-rotulo ${id}-codigo ${id}-nome`}
        className="flex h-8 w-full min-w-0 items-center gap-2 rounded-lg border border-field-border bg-transparent px-2.5 text-sm outline-none hover:bg-surface-hover focus-visible:border-cta focus-visible:ring-2 focus-visible:ring-cta/60"
      >
        <Bandeira codigo={codigo} className="shrink-0" />
        <span id={`${id}-codigo`} className="shrink-0 font-mono tabular-nums">{codigo}</span>
        <span id={`${id}-nome`} className="truncate text-fg-muted">{m?.nome ?? ""}</span>
        <ChevronDown className="ml-auto size-3.5 shrink-0 text-fg-muted" aria-hidden="true" />
      </PopoverTrigger>
      <PopoverContent aria-label="Selecionar moeda" className="w-72 p-0" align="start" initialFocus={buscaRef}>
        <Command
          label="Buscar moeda ou país"
          filter={(valor, termoBusca, palavras) =>
            normalizarTexto([valor, ...(palavras ?? [])].join(" ")).includes(normalizarTexto(termoBusca)) ? 1 : 0
          }
        >
          <CommandInput
            ref={buscaRef}
            value={busca}
            onValueChange={setBusca}
            onKeyDown={(e) => {
              if (e.defaultPrevented) return;
              if (e.nativeEvent.isComposing || e.keyCode === 229) {
                if (e.key === "Enter" || e.key === "Escape") e.stopPropagation();
                return;
              }
              if (e.repeat && (e.key === "Enter" || e.key === "Escape")) {
                e.preventDefault();
                e.stopPropagation();
              }
            }}
            aria-label="Buscar moeda ou país"
            placeholder="Buscar moeda ou país…"
          />
          <div role="status" aria-live="polite" className="sr-only">
            {anuncioBusca}
          </div>
          <CommandList>
            <CommandEmpty>Nenhuma moeda encontrada.</CommandEmpty>
            <CommandGroup>
              {MOEDAS.map((mo) => (
                <CommandItem
                  key={mo.codigo}
                  value={`${mo.codigo} ${mo.nome}`}
                  keywords={paisesDaMoeda(mo.codigo).map((p) => p.pais)}
                  onSelect={() => {
                    onChange(mo.codigo);
                    setAberto(false);
                    setBusca("");
                  }}
                >
                  <Bandeira codigo={mo.codigo} />
                  <span className="font-mono tabular-nums">{mo.codigo}</span>
                  <span className="truncate text-fg-muted">{mo.nome}</span>
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

/**
 * Moeda sem casas no ISO 4217 (JPY, CLP, KRW…): valor inteiro confirma sem ",00"; uma fração digitada
 * fica como está — o campo nunca troca o número que a pessoa escreveu.
 */
function normalizarSemCasas(texto: string): string {
  const centesimos = parseCentavosInput(texto);
  if (centesimos === null || Number.isNaN(centesimos)) return texto;
  const formatado = formatCentavosInputMilhar(centesimos);
  return centesimos % 100 === 0 ? formatado.replace(/,00$/, "") : formatado;
}

const MENSAGEM_GRANDE_DEMAIS = `O valor pode ter até ${formatCentavosInputMilhar(CONVERSOR_MAXIMO_CENTESIMOS)}.`;

const ERRO_TECNICO_CONVERSOR =
  /\b(failed to fetch|econnrefused|enotfound|timed? out|networkerror|database is locked|sqlite|sqlx|ipc|status \d+)\b/i;

function mensagemErroConversor(erro: unknown): string {
  const msg = mensagemDeErro(erro);
  if (!msg || ERRO_TECNICO_CONVERSOR.test(msg) || msg === "falha de rede") {
    return "Não foi possível buscar as cotações agora. Confira sua conexão e tente de novo.";
  }
  return `Não foi possível buscar as cotações agora: ${msg}`;
}

const MOEDAS_CODIGOS = MOEDAS.map((m) => m.codigo);

const PARES_FREQUENTES = [
  { de: "USD", para: "BRL" },
  { de: "EUR", para: "BRL" },
  { de: "GBP", para: "BRL" },
] as const;

export function Conversor() {
  usePrivacidade();
  const taxasQuery = useConversorTaxas();
  const { valor: de, definir: setDe } = useEscolha(MOEDAS_CODIGOS, "USD", onde("de"));
  const { valor: para, definir: setPara } = useEscolha(MOEDAS_CODIGOS, "BRL", onde("para"));
  const valor = useCampo("reais", "100", onde("valor"));

  const taxas = useMemo(() => {
    const mapa: Record<string, number> = {};
    for (const [codigo, t] of Object.entries(taxasQuery.data?.taxas ?? {})) mapa[codigo] = t.taxaBrlNanos;
    return mapa;
  }, [taxasQuery.data]);

  const grandeDemais = valor.valor != null && valor.valor > CONVERSOR_MAXIMO_CENTESIMOS;
  const resultado = valor.valor == null || grandeDemais ? null : converter(valor.valor, de, para, taxas);
  const taxaDe = taxaEmNanos(de, taxas);
  const taxaPara = taxaEmNanos(para, taxas);

  // Fontes únicas envolvidas nesta conversão (máximo 2: de e para).
  const fontes = useMemo(() => {
    if (!taxasQuery.data) return [];
    const { taxas: porCodigo, obtidoEm } = taxasQuery.data;
    return Array.from(new Set([de, para])).flatMap((codigo) => {
      const taxa = porCodigo[codigo];
      return taxa ? [{ codigo, obtidoEm, ...taxa }] : [];
    });
  }, [taxasQuery.data, de, para]);

  // Enquanto busca não há o que dizer: «Sem cotação agora» só depois da resposta.
  const seloConversor = taxasQuery.isPending ? undefined : selo("conversor", [de, para], taxasQuery.data ?? null);
  const idNumeros = useId();

  function trocar() {
    setDe(para);
    setPara(de);
  }

  // Sem dado ainda, a nova busca volta a "buscando" e este aviso (com o botão focado) some no
  // mesmo clique: o foco vai antes ao valor convertido, que o leitor de tela anuncia ao chegar.
  // Com dado prévio (ou resposta vazia), o botão segue montado durante o refetch: só move após sucesso com cotações.
  const resultadoRef = useRef<HTMLElement>(null);
  const botaoTentarRef = useRef<HTMLButtonElement>(null);
  const travarTentativa = useTravaDeEnvio();
  function tentarDeNovo() {
    if (taxasQuery.isFetching) return;
    const tinhaDado = Boolean(taxasQuery.data);
    travarTentativa((liberar) => {
      if (!tinhaDado) resultadoRef.current?.focus();
      void taxasQuery
        .refetch()
        .then((res) => {
          const focoLivre =
            document.activeElement === document.body || document.activeElement === botaoTentarRef.current;
          if (tinhaDado && focoLivre && !res.isError && Object.keys(res.data?.taxas ?? {}).length > 0) {
            resultadoRef.current?.focus();
          }
        })
        .finally(liberar);
    });
  }

  const semNenhumaCotacao = taxasQuery.isSuccess && Object.keys(taxas).length === 0;
  const falhouTaxas = taxasQuery.isError || semNenhumaCotacao;
  const semCotacao = taxasQuery.isSuccess && !semNenhumaCotacao && (taxaDe == null || taxaPara == null);
  const moedasSemCotacao = semCotacao
    ? Array.from(new Set([taxaDe == null ? de : null, taxaPara == null ? para : null].filter(Boolean))).join(" e ")
    : "";
  const textoStatus = taxasQuery.isPending
    ? "Buscando as cotações do dia…"
    : semCotacao
      ? `${moedasSemCotacao} sem cotação hoje — nem o Banco Central (PTAX) nem a AwesomeAPI responderam. A conversão fica em branco em vez de usar um número inventado.`
      : "";

  /** "Sem cotação hoje": abre o seletor da moeda que ficou sem cotação para trocar por outra. */
  function escolherOutraMoeda() {
    const gatilho = document.getElementById(taxaDe == null ? "conv-de" : "conv-para");
    gatilho?.focus();
    gatilho?.click();
  }

  return (
    <CascaCalculadora
      resposta={
        <ResultadoPrincipal ref={resultadoRef} titulo={`Valor em ${para}`} valor={formatar(resultado, para)} selo={seloConversor}>
          {taxaDe != null && taxaPara != null && de !== para && (
            <p className="text-xs text-fg-muted">
              1 {de} = {formatarTaxa(taxaDoPar(taxaDe, taxaPara))} {para}
            </p>
          )}
        </ResultadoPrincipal>
      }
      numeros={
        <section aria-labelledby={idNumeros} className="flex flex-col gap-3 rounded-xl border border-border-hover/60 bg-bg-elevated p-4">
          <h3 id={idNumeros} className="text-selo font-semibold uppercase tracking-wider text-fg-muted">
            Seus números
          </h3>
          <div role="group" aria-label="Pares frequentes" className="flex flex-wrap gap-1.5">
            {PARES_FREQUENTES.map((par) => {
              const ativo = de === par.de && para === par.para;
              return (
                <button
                  key={`${par.de}-${par.para}`}
                  type="button"
                  aria-pressed={ativo}
                  onClick={() => {
                    setDe(par.de);
                    setPara(par.para);
                  }}
                  className={cn(
                    "min-h-7 rounded-md border px-2.5 py-1 text-xs outline-none transition-colors duration-150 motion-reduce:transition-none focus-visible:ring-2 focus-visible:ring-cta/60",
                    ativo
                      ? "border-cta/55 bg-surface-hover font-medium text-fg"
                      : "border-border bg-surface text-fg-muted hover:text-fg",
                  )}
                >
                  {par.de} → {par.para}
                </button>
              );
            })}
          </div>
          <div className="flex flex-col gap-3">
            <div className="flex flex-col gap-1">
              <label id="conv-de-rotulo" htmlFor="conv-de" className="text-xs font-medium text-fg-muted">
                De
              </label>
              <SeletorMoeda id="conv-de" codigo={de} onChange={setDe} />
            </div>

            <div className="flex justify-center -my-1">
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 gap-1.5 border-field-border px-2.5 text-xs text-fg-muted hover:text-fg focus-visible:ring-2 focus-visible:ring-cta/60"
                onClick={trocar}
                aria-label="Inverter moedas"
              >
                <ArrowUpDown className="size-3.5" aria-hidden="true" />
                <span>Inverter moedas</span>
              </Button>
            </div>

            <div className="flex flex-col gap-1">
              <label id="conv-para-rotulo" htmlFor="conv-para" className="text-xs font-medium text-fg-muted">
                Para
              </label>
              <SeletorMoeda id="conv-para" codigo={para} onChange={setPara} />
            </div>

            <CampoNumerico
              id="conv-valor"
              rotulo={`Valor em ${de}`}
              {...propsDoCampo(valor)}
              normalizar={moeda(de)?.casas === 0 ? normalizarSemCasas : valor.normalizar}
              invalido={valor.invalido || grandeDemais}
              mensagemInvalido={grandeDemais ? MENSAGEM_GRANDE_DEMAIS : "Use só números, com vírgula nas casas decimais (ex.: 1.500,25)."}
            />
          </div>
        </section>
      }
    >
      {(valor.invalido || grandeDemais) && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <p role="alert" className="text-sm text-warning">
            {valor.invalido
              ? "O valor tem algo que não é número: use só números, com vírgula nas casas decimais (ex.: 1.500,25)."
              : MENSAGEM_GRANDE_DEMAIS}
          </p>
          <Button
            variant="outline"
            size="xs"
            className="min-h-7 focus-visible:ring-2 focus-visible:ring-cta/60"
            onClick={(e) => focarPrimeiroCampo(e.currentTarget)}
          >
            Ir ao campo
          </Button>
        </div>
      )}

      <p
        role="status"
        aria-busy={taxasQuery.isPending || undefined}
        className={taxasQuery.isPending ? "text-sm text-fg-muted" : semCotacao ? "text-sm text-warning" : "sr-only"}
      >
        {textoStatus}
      </p>

      {falhouTaxas && (
        <div className="flex flex-col gap-2" aria-busy={taxasQuery.isFetching || undefined}>
          <p role="alert" className="text-sm text-negative">
            {taxasQuery.isError
              ? mensagemErroConversor(taxasQuery.error)
              : "Não foi possível buscar as cotações agora. Confira sua conexão e tente de novo."}
          </p>
          <Button
            ref={botaoTentarRef}
            variant="outline"
            size="sm"
            className="self-start focus-visible:ring-2 focus-visible:ring-cta/60"
            aria-disabled={taxasQuery.isFetching || undefined}
            onClick={tentarDeNovo}
          >
            Tentar de novo
          </Button>
        </div>
      )}

      {semCotacao && (
        <Button
          variant="outline"
          size="sm"
          className="-mt-2 self-start focus-visible:ring-2 focus-visible:ring-cta/60"
          onClick={escolherOutraMoeda}
        >
          Escolher outra moeda
        </Button>
      )}

      {taxasQuery.isSuccess && !semNenhumaCotacao && de !== para && <TendenciaDoPar de={de} para={para} />}

      {fontes.length > 0 && (
        <Gaveta titulo="Fontes das cotações">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-fg-muted">
            {fontes.map((fonte) => (
              <div key={fonte.codigo} className="flex items-center gap-1">
                <span>
                  Fonte de {fonte.codigo}: {fonte.fonteNome}
                </span>
                <AuditoriaFonte
                  fonteNome={fonte.fonteNome}
                  fonteUrl={fonte.fonteUrl}
                  obtidoEm={fonte.obtidoEm}
                  label={`cotação de ${fonte.codigo}`}
                />
              </div>
            ))}
          </div>
        </Gaveta>
      )}
    </CascaCalculadora>
  );
}
