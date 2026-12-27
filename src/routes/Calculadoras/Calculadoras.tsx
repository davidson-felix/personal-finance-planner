import { type ComponentType, memo, useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useCtrlZDesfazer } from "@/lib/desfazerProtecao";
import { useEstavel } from "@/hooks/useEstavel";
import { ABAS, abaValida, type IdAba } from "./abas";
import { AmortizarOuInvestir } from "./AmortizarOuInvestir";
import { Conversor } from "./Conversor";
import { FinanciamentoSacPrice } from "./FinanciamentoSacPrice";
import { IdadeDoMilhao } from "./IdadeDoMilhao";
import { IndependenciaFinanceira } from "./IndependenciaFinanceira";
import { JurosCompostos } from "./JurosCompostos";
import { Mesa } from "./Mesa";
import { RailCalculadoras } from "./RailCalculadoras";
import { SimulacoesProvider } from "./SimulacoesContext";

/** Toda calculadora recebe se está aberta; só quem busca dado vencível (Juros Compostos: taxas do dia) usa. */
type ComponenteAba = ComponentType<{ ativa: boolean }>;

const COMPONENTES: Record<IdAba, ComponenteAba> = {
  "juros-compostos": JurosCompostos,
  "sac-price": FinanciamentoSacPrice,
  "amortizar-investir": AmortizarOuInvestir,
  "idade-do-milhao": IdadeDoMilhao,
  "independencia-financeira": IndependenciaFinanceira,
  conversor: Conversor,
};

/** Popover, lista, diálogo ou visor de zoom aberto ganha o Esc antes da Mesa (mesma regra do `?` em `useAtalhos`). */
const CAMADA_ABERTA =
  '[role="dialog"], [role="alertdialog"], [role="listbox"], [role="menu"], [role="group"][aria-label="Zoom da interface"][data-visivel="true"]';

/**
 * Painel de uma calculadora já visitada. `memo`: trocar de calculadora
 * re-renderiza só a que sai e a que entra (muda `ativa`); as outras ficam
 * paradas com os valores digitados.
 */
const PainelAba = memo(function PainelAba({
  id,
  ativa,
}: {
  id: IdAba;
  ativa: boolean;
}) {
  const Componente = COMPONENTES[id];
  const titulo = useRef<HTMLHeadingElement>(null);
  const pergunta = ABAS.find((a) => a.id === id)?.pergunta;

  // Abrir a calculadora leva o foco ao título dela: a Mesa sai da tela e o foco não pode cair no `body`.
  useEffect(() => {
    if (ativa) titulo.current?.focus();
  }, [ativa]);

  return (
    <section hidden={!ativa} aria-labelledby={`titulo-${id}`} className="min-w-0 flex-1">
      <header className="mb-3 flex items-center gap-3">
        <h2 id={`titulo-${id}`} ref={titulo} tabIndex={-1} className="text-base font-semibold text-fg outline-none">
          {pergunta}
        </h2>
      </header>
      <Componente ativa={ativa} />
    </section>
  );
});

/**
 * Cinco calculadoras (conta em centavos inteiros no Rust,
 * `src-tauri/src/calculadoras/`) + o Conversor de moedas, numa tela só. A
 * entrada é a Mesa: um cartão por calculadora com a resposta, o selo e um
 * minigráfico. A calculadora aberta fica na URL (`?aba=`); sem ela, Mesa.
 *
 * Cada calculadora monta na PRIMEIRA vez que é aberta e depois fica montada
 * (escondida com `hidden`): os valores digitados sobrevivem à volta pela
 * Mesa. `ativa` avisa a montada que voltou a ser a aberta (Juros Compostos
 * repede as taxas do dia se venceram). O texto dos campos mora no
 * `SimulacoesProvider`: a Mesa lê os valores de uma calculadora sem montá-la.
 * «Voltar à Mesa» e Esc devolvem o foco ao cartão de onde a pessoa veio.
 */
export function Calculadoras() {
  // decisão B-CALC-7 de 18/11/2026: atalho global Ctrl+Z para desfazer exclusão/desfixar de histórico
  useCtrlZDesfazer();

  const [parametros, setParametros] = useSearchParams();
  const aba = abaValida(parametros.get("aba"));
  const [visitadas, setVisitadas] = useState<ReadonlySet<IdAba>>(() => new Set(aba ? [aba] : []));
  // O cartão que recebe o foco quando a Mesa volta: o da última calculadora aberta.
  const [origem, setOrigem] = useState<IdAba | null>(aba);

  // Sincroniza `visitadas` quando `?aba=` muda externamente (ex.: Ctrl+K) sem usar effect.
  if (aba !== null && !visitadas.has(aba)) {
    setVisitadas((atual) => (atual.has(aba) ? atual : new Set(atual).add(aba)));
  }

  const abrir = useEstavel((id: IdAba) => {
    setOrigem(id);
    setParametros({ aba: id }, { replace: true });
    setVisitadas((atual) => (atual.has(id) ? atual : new Set(atual).add(id)));
  });

  // Identidade fixa para o `memo` do painel.
  const voltar = useEstavel(() => setParametros({}, { replace: true }));

  useEffect(() => {
    if (aba === null) return;
    function aoTeclar(evento: KeyboardEvent) {
      if (
        evento.key !== "Escape" ||
        evento.altKey ||
        evento.ctrlKey ||
        evento.metaKey ||
        evento.defaultPrevented ||
        evento.isComposing ||
        evento.keyCode === 229 ||
        evento.repeat
      ) {
        return;
      }
      if (Array.from(document.querySelectorAll(CAMADA_ABERTA)).some((el) => !el.closest('[hidden], [aria-hidden="true"], [inert]'))) return;
      voltar();
    }
    window.addEventListener("keydown", aoTeclar);
    return () => window.removeEventListener("keydown", aoTeclar);
  }, [aba, voltar]);

  return (
    <SimulacoesProvider>
      <div className="pagina flex h-full flex-col overflow-hidden">
        <h1 className="sr-only">Calculadoras</h1>
        {aba === null && (
          <div className="fade-rolagem overflow-y-auto overflow-x-clip">
            <Mesa focoInicial={origem} aoAbrir={abrir} />
          </div>
        )}
        <div
          hidden={aba === null}
          className={
            aba === null
              ? "hidden"
              : "fade-rolagem flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overflow-x-clip min-[1140px]:flex-row min-[1140px]:items-start"
          }
        >
          {aba !== null && <RailCalculadoras key="rail" ativa={aba} aoAbrir={abrir} aoVoltar={voltar} />}
          {ABAS.map(({ id }) =>
            visitadas.has(id) || id === aba ? <PainelAba key={id} id={id} ativa={id === aba} /> : null,
          )}
        </div>
      </div>
    </SimulacoesProvider>
  );
}
