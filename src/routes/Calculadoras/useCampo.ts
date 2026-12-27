import { useCallback, useState, useSyncExternalStore } from "react";
import {
  formatCentavosInputMilhar,
  formatPercentualInput,
  parseCentavosInput,
  parseInteiroInput,
  parseMesesDeAnosInput,
  parsePercentualInput,
} from "@/lib/format";
import { useLojaSimulacoes } from "./SimulacoesContext";

/** Como o texto do campo vira o inteiro que o Rust recebe. */
export type TipoCampo = "reais" | "percentual" | "anos" | "inteiro";

const LEITORES: Record<TipoCampo, (texto: string) => number | null> = {
  reais: parseCentavosInput, // → centavos
  percentual: parsePercentualInput, // → pontos-base
  anos: parseMesesDeAnosInput, // → meses
  inteiro: parseInteiroInput,
};

const MESES_POR_ANO = 12;
const CENTESIMOS = 100;

/** Meses → anos em texto pt-BR com até 2 casas ("30" → "2,5"); relido por `parseMesesDeAnosInput` volta o mesmo mês. */
function anosDeMeses(meses: number): string {
  const centesimos = Math.round((meses * CENTESIMOS) / MESES_POR_ANO);
  const inteira = Math.trunc(centesimos / CENTESIMOS);
  const fracao = String(centesimos % CENTESIMOS).padStart(2, "0").replace(/0+$/, "");
  return fracao ? `${inteira},${fracao}` : `${inteira}`;
}

const ESCRITORES: Record<TipoCampo, (valor: number) => string> = {
  reais: formatCentavosInputMilhar,
  percentual: formatPercentualInput,
  anos: anosDeMeses,
  inteiro: String,
};

/**
 * Dinheiro "confirmado" (Enter ou saída do campo): milhar e centavos sempre
 * ("1500" → "1.500,00", "2500000,5" → "2.500.000,50"). Vazio ou inválido fica
 * como está — o aviso do próprio campo explica.
 */
function normalizarReais(texto: string): string {
  const centavos = parseCentavosInput(texto);
  return centavos === null || Number.isNaN(centavos) ? texto : formatCentavosInputMilhar(centavos);
}

/** Só dinheiro é reescrito; %, anos e inteiros ficam como digitados. Funções de módulo: identidade estável para o `memo` do campo. */
const NORMALIZADORES: Partial<Record<TipoCampo, (texto: string) => string>> = { reais: normalizarReais };

/** O inverso do leitor: o inteiro do contrato de volta ao texto do campo (restaurar do histórico). */
export function textoDoCampo(tipo: TipoCampo, valor: number): string {
  return ESCRITORES[tipo](valor);
}

export interface EstadoCampo {
  tipo: TipoCampo;
  texto: string;
  definir: (texto: string) => void;
  /** Inteiro pronto para o contrato, ou `null` se vazio/inválido. */
  valor: number | null;
  /** Texto preenchido que não é número — a tela avisa no próprio campo. */
  invalido: boolean;
  /** O usuário já mexeu (ou restaurou do histórico): o valor não é mais só o padrão/pré-preenchido. */
  tocado: boolean;
  /** Reescreve o texto no formato do tipo ao confirmar (Enter ou saída do campo); `undefined` = não mexe. */
  normalizar?: (texto: string) => string;
}

/** Onde o texto do campo mora no `SimulacoesProvider`: a aba da calculadora e o nome do campo. */
interface OndeGuardar {
  calculadora: string;
  chave: string;
}

/** `const onde = guardarEm("idade-do-milhao")` no módulo; `useCampo(tipo, padrao, onde("aporte"))` no campo. */
export function guardarEm(calculadora: string): (chave: string) => OndeGuardar {
  return (chave) => ({ calculadora, chave });
}

/**
 * Texto guardado no `SimulacoesProvider` em `onde` (ou no estado local, sem
 * provedor ou sem `onde`). `null` = nunca escrito: vale o padrão de quem lê.
 */
function useTextoGuardado(onde?: OndeGuardar): [string | null, (texto: string) => void] {
  const [local, setLocal] = useState<string | null>(null);
  // Sem provedor (calculadora montada sozinha num teste) ou sem `onde`, o texto fica no estado local.
  const provedor = useLojaSimulacoes();
  const loja = onde ? provedor : null;
  const calculadora = onde?.calculadora ?? "";
  const chave = onde?.chave ?? "";
  const assinar = useCallback(
    (aoMudar: () => void) => (loja ? loja.assinar(calculadora, chave, aoMudar) : () => {}),
    [loja, calculadora, chave],
  );
  const naLoja = useSyncExternalStore(assinar, () => loja?.ler(calculadora, chave) ?? null);
  const definirNaLoja = useCallback(
    (texto: string) => loja?.escrever(calculadora, chave, texto),
    [loja, calculadora, chave],
  );
  return loja ? [naLoja, definirNaLoja] : [local, setLocal];
}

/**
 * Escolha entre opções fixas (o modo do Amortizar) guardada como o texto dos
 * campos: a Mesa enxerga a escolha feita dentro da calculadora. `escolhido`
 * é `null` enquanto vale o padrão (não conta como mexer).
 */
export function useEscolha<T extends string>(
  opcoes: readonly T[],
  padrao: T,
  onde?: OndeGuardar,
): { valor: T; escolhido: T | null; definir: (valor: T) => void } {
  const [guardado, definir] = useTextoGuardado(onde);
  const escolhido = opcoes.find((o) => o === guardado) ?? null;
  return { valor: escolhido ?? padrao, escolhido, definir };
}

/**
 * Campo de calculadora guardado como TEXTO (o que o usuário vê) e lido como
 * inteiro sem passar por float — "1.500,25" → 150025 centavos, "10,5" →
 * 1050 pontos-base. `padrao` pode mudar depois (patrimônio real chegando
 * do backend): vale até o usuário digitar, sem `useEffect` copiando dado
 * assíncrono para o estado.
 */
export function useCampo(tipo: TipoCampo, padrao: string, onde?: OndeGuardar): EstadoCampo {
  const [digitado, setDigitado] = useTextoGuardado(onde);
  const normalizar = NORMALIZADORES[tipo];
  // Padrão e pré-preenchido já nascem no formato confirmado: passar o Tab por eles não muda nada
  // (e não conta como "mexeu", que mandaria a simulação ao histórico).
  const texto = digitado ?? (normalizar ? normalizar(padrao) : padrao);
  const lido = LEITORES[tipo](texto);
  const invalido = lido !== null && Number.isNaN(lido);
  return {
    tipo,
    texto,
    definir: setDigitado,
    valor: lido === null || invalido ? null : lido,
    invalido,
    tocado: digitado !== null,
    normalizar,
  };
}

/** Todos os valores, ou `null` se qualquer campo estiver vazio ou inválido. */
export function lerCampos<K extends string>(campos: Record<K, EstadoCampo>): Record<K, number> | null {
  const valores = {} as Record<K, number>;
  for (const chave of Object.keys(campos) as K[]) {
    const valor = campos[chave].valor;
    if (valor === null) return null;
    valores[chave] = valor;
  }
  return valores;
}

/** Algum campo já foi mexido? Sem isso, nada vai para o histórico (valores iniciais não são simulação). */
export function algumTocado(campos: Record<string, EstadoCampo>): boolean {
  return Object.values(campos).some((c) => c.tocado);
}

/**
 * Devolve aos campos a entrada de uma simulação salva. `chaves` liga cada
 * campo à chave da entrada no contrato. Só escreve se TODAS as chaves forem
 * inteiros seguros — entrada estranha vinda do banco não deixa a tela meio
 * restaurada. Devolve se restaurou.
 */
export function restaurarCampos<K extends string>(
  campos: Record<K, EstadoCampo>,
  chaves: Record<K, string>,
  entrada: Record<string, unknown>,
): boolean {
  const nomes = Object.keys(campos) as K[];
  const valores = nomes.map((nome) => entrada[chaves[nome]]);
  if (!valores.every((v): v is number => Number.isSafeInteger(v))) return false;
  nomes.forEach((nome, i) => campos[nome].definir(textoDoCampo(campos[nome].tipo, valores[i])));
  return true;
}

/** Inteiro não aceita vírgula: a mensagem da unidade ("ex.: 30 ou 2,5" em anos) daria um exemplo recusado. */
const MENSAGEM_INVALIDO_POR_TIPO: Partial<Record<TipoCampo, string>> = { inteiro: "Use só números inteiros (ex.: 30)." };

/** Espalha um `EstadoCampo` nas props de `CampoNumerico`. */
export function propsDoCampo(campo: EstadoCampo) {
  return {
    texto: campo.texto,
    invalido: campo.invalido,
    definir: campo.definir,
    normalizar: campo.normalizar,
    mensagemInvalido: MENSAGEM_INVALIDO_POR_TIPO[campo.tipo],
  };
}
