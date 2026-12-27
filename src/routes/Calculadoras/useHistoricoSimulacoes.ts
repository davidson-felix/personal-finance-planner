import type { FocusEvent } from "react";
import { useCallback, useEffect, useRef } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { limparDesfazerPendente, oferecerDesfazer } from "@/lib/desfazerProtecao";
import { avisarErro, avisarGravado } from "@/lib/feedback";
import { invokeCommand } from "@/lib/tauri";
import {
  type IdCalculadora,
  mensagemErroHistorico,
  type ResultadoGravado,
  type SimulacaoNova,
  type SimulacaoSalva,
} from "./historicoSimulacoes";

/** Resultado parado este tempo, sem digitação, vira uma simulação no histórico. */
export const ESPERA_GRAVAR_MS = 2_000;

const chaveHistorico = (calculadora: IdCalculadora) => ["calculadora-historico", calculadora] as const;

/** Lista do botão "Recentes" (fixados primeiro, depois recentes) — só é pedida quando a lista abre (`habilitado`). */
export function useSimulacoesRecentes(calculadora: IdCalculadora, habilitado: boolean) {
  return useQuery({
    queryKey: chaveHistorico(calculadora),
    queryFn: () => invokeCommand<SimulacaoSalva[]>("calculadora_historico_listar", { calculadora }),
    enabled: habilitado,
  });
}

/**
 * Ações do usuário sobre o histórico (apagar, limpar, fixar, renomear,
 * desfixar) confirmam com o toast de 1,5 s (`avisarGravado`, `aria-live`),
 * além da microbarra. A gravação automática de `useGravarSimulacao` fica só
 * na microbarra: anunciar a cada 2 s parado seria ruído.
 */
function useInvalidarHistorico(calculadora: IdCalculadora) {
  const cliente = useQueryClient();
  return () => cliente.invalidateQueries({ queryKey: chaveHistorico(calculadora) });
}

interface AlvoApagarSimulacao {
  id: number;
  recente?: SimulacaoNova;
}

export function useApagarSimulacao(calculadora: IdCalculadora) {
  const cliente = useQueryClient();
  const invalidar = useInvalidarHistorico(calculadora);
  return useMutation({
    mutationFn: ({ id }: AlvoApagarSimulacao) =>
      invokeCommand<boolean>("calculadora_historico_apagar", { id }),
    onSuccess: (apagou, { id, recente }) => {
      if (apagou) {
        cliente.setQueryData<SimulacaoSalva[]>(chaveHistorico(calculadora), (anteriores) =>
          anteriores?.filter((s) => s.id !== id),
        );
      }
      if (apagou && recente) {
        oferecerDesfazer(
          "Simulação apagada.",
          async () => {
            // decisão B-CALC-8 de 18/11/2026: tratar rejeição do IPC sem unhandled rejection
            try {
              await invokeCommand<void>("calculadora_historico_salvar", { simulacao: recente });
              await invalidar();
              avisarGravado("Simulação restaurada.");
            } catch (e) {
              avisarErro(mensagemErroHistorico(e));
            }
          },
          undefined,
          { empilhar: true },
        );
      } else {
        avisarGravado("Simulação apagada.");
      }
    },
    onSettled: invalidar,
  });
}

/** "Limpar recentes": o Rust apaga só as não fixadas. */
export function useLimparHistorico(calculadora: IdCalculadora) {
  const invalidar = useInvalidarHistorico(calculadora);
  return useMutation({
    mutationFn: () => invokeCommand<number>("calculadora_historico_limpar", { calculadora }),
    onSuccess: (apagadas) => {
      limparDesfazerPendente();
      avisarGravado(apagadas === 1 ? "1 simulação apagada." : `${apagadas} simulações apagadas.`);
    },
    onSettled: invalidar,
  });
}

interface NomeDoCenario {
  id: number;
  nome: string;
}

interface AlvoRenomearSimulacao {
  id: number;
  nome: string;
  nomeAnterior?: string | null;
}

/** Fixa (★) com um nome; recusado pelo Rust ao passar do teto ou com nome inválido. */
export function useFixarSimulacao(calculadora: IdCalculadora) {
  const cliente = useQueryClient();
  const invalidar = useInvalidarHistorico(calculadora);
  return useMutation({
    mutationFn: ({ id, nome }: NomeDoCenario) => invokeCommand<void>("calculadora_historico_fixar", { id, nome }),
    onSuccess: (_, { id, nome }) => {
      cliente.setQueryData<SimulacaoSalva[]>(chaveHistorico(calculadora), (anteriores) =>
        anteriores?.map((s) => (s.id === id ? { ...s, fixadoEm: new Date().toISOString(), nome } : s)),
      );
      avisarGravado(`Cenário “${nome}” fixado.`);
    },
    onSettled: invalidar,
  });
}

const filasDesfazerRenomear = new Map<string, Promise<void>>();

export function useRenomearSimulacao(calculadora: IdCalculadora) {
  const cliente = useQueryClient();
  const invalidar = useInvalidarHistorico(calculadora);
  return useMutation({
    mutationFn: ({ id, nome }: AlvoRenomearSimulacao) =>
      invokeCommand<void>("calculadora_historico_renomear", { id, nome }),
    onSuccess: (_, { id, nome, nomeAnterior }) => {
      cliente.setQueryData<SimulacaoSalva[]>(chaveHistorico(calculadora), (anteriores) =>
        anteriores?.map((s) => (s.id === id ? { ...s, nome } : s)),
      );
      if (nomeAnterior != null && nomeAnterior !== nome) {
        oferecerDesfazer(
          `Cenário renomeado para “${nome}”.`,
          () => {
            const chaveFila = `${calculadora}:${id}`;
            const anterior = filasDesfazerRenomear.get(chaveFila) ?? Promise.resolve();
            const executar = async () => {
              const dados = cliente.getQueryData<SimulacaoSalva[]>(chaveHistorico(calculadora));
              const atual = dados?.find((s) => s.id === id);
              if (dados && !atual?.fixadoEm) {
                avisarErro("Esse cenário não está mais fixado.");
                return;
              }
              try {
                await invokeCommand<void>("calculadora_historico_renomear", { id, nome: nomeAnterior });
                cliente.setQueryData<SimulacaoSalva[]>(chaveHistorico(calculadora), (anteriores) =>
                  anteriores?.map((s) => (s.id === id ? { ...s, nome: nomeAnterior } : s)),
                );
                await invalidar();
                avisarGravado("Nome restaurado.");
              } catch (e) {
                avisarErro(mensagemErroHistorico(e));
              }
            };
            const proxima = anterior
              .then(executar, executar)
              .finally(() => {
                if (filasDesfazerRenomear.get(chaveFila) === proxima) {
                  filasDesfazerRenomear.delete(chaveFila);
                }
              });
            filasDesfazerRenomear.set(chaveFila, proxima);
            return proxima;
          },
          undefined,
          { empilhar: true },
        );
      } else {
        avisarGravado(`Cenário renomeado para “${nome}”.`);
      }
    },
    onSettled: invalidar,
  });
}

interface AlvoDesfixarSimulacao {
  id: number;
  nome?: string | null;
}

/** Tira a ★: a simulação volta ao topo de "Recentes" (e à regra dos 30 dias). */
export function useDesfixarSimulacao(calculadora: IdCalculadora) {
  const cliente = useQueryClient();
  const invalidar = useInvalidarHistorico(calculadora);
  return useMutation({
    mutationFn: ({ id }: AlvoDesfixarSimulacao) =>
      invokeCommand<boolean>("calculadora_historico_desfixar", { id }),
    onSuccess: (desfixou, { id, nome }) => {
      if (desfixou) {
        // B2-CALC-1: atualiza o cache na hora para que Desfazer/Ctrl+Z funcione mesmo após fechar Recentes ou durante refetch
        cliente.setQueryData<SimulacaoSalva[]>(chaveHistorico(calculadora), (anteriores) =>
          anteriores?.map((s) => (s.id === id ? { ...s, fixadoEm: null, nome: null } : s)),
        );
      }
      if (desfixou && nome) {
        oferecerDesfazer(
          "Cenário desfixado: voltou para Recentes.",
          async () => {
            // decisão B-CALC-8 e B-CALC-9 de 18/11/2026: verificar estado no cache e capturar falha de IPC
            const dados = cliente.getQueryData<SimulacaoSalva[]>(chaveHistorico(calculadora));
            const atual = dados?.find((s) => s.id === id);
            if (atual?.fixadoEm) {
              avisarErro("Esse cenário já está fixado.");
              return;
            }
            try {
              await invokeCommand<void>("calculadora_historico_fixar", { id, nome });
              cliente.setQueryData<SimulacaoSalva[]>(chaveHistorico(calculadora), (anteriores) =>
                anteriores?.map((s) => (s.id === id ? { ...s, fixadoEm: new Date().toISOString(), nome } : s)),
              );
              await invalidar();
              avisarGravado(`Cenário “${nome}” fixado.`);
            } catch (e) {
              avisarErro(mensagemErroHistorico(e));
            }
          },
          undefined,
          { empilhar: true },
        );
      } else {
        avisarGravado("Cenário desfixado: voltou para Recentes.");
      }
    },
    onSettled: invalidar,
  });
}

function useSalvarSimulacao(calculadora: IdCalculadora) {
  const invalidar = useInvalidarHistorico(calculadora);
  return useMutation({
    mutationFn: (simulacao: SimulacaoNova) => invokeCommand<void>("calculadora_historico_salvar", { simulacao }),
    onSuccess: invalidar,
    // A tela avisa em "Recentes" (`falhouGravar`); o detalhe fica no console.
    onError: (erro) => console.warn(`[calculadoras] simulação de ${calculadora} não entrou no histórico`, erro),
  });
}

interface OpcoesGravacao<R> {
  calculadora: IdCalculadora;
  entrada: object | null;
  calculo: { data?: R; emDia: boolean };
  /** O usuário mexeu em algo? Valores iniciais/pré-preenchidos intocados não são simulação. */
  tocada: boolean;
  resultado: (r: R) => ResultadoGravado;
}

/**
 * Decide QUANDO uma simulação entra no histórico — nunca a cada tecla:
 * - o resultado da entrada atual (`emDia`, válido) ficou parado
 *   `ESPERA_GRAVAR_MS` sem digitação; ou
 * - o foco saiu da calculadora (outra sub-aba, outra janela) — `aoDesfocar`
 *   no contêiner; ou a calculadora desmontou (saiu da tela).
 * A mesma entrada não é regravada em seguida; voltar a ela depois de outra
 * regrava (o Rust só atualiza a data — upsert).
 */
export function useGravarSimulacao<R>({ calculadora, entrada, calculo, tocada, resultado }: OpcoesGravacao<R>) {
  const salvar = useSalvarSimulacao(calculadora);
  const { mutate } = salvar;
  const pronta: SimulacaoNova | null =
    tocada && entrada !== null && calculo.emDia && calculo.data !== undefined
      ? { calculadora, entrada, ...paraContrato(resultado(calculo.data)) }
      : null;
  const chave = pronta ? JSON.stringify(pronta.entrada) : null;

  const pendente = useRef<SimulacaoNova | null>(null);
  const gravada = useRef<string | null>(null);
  useEffect(() => {
    pendente.current = pronta;
  });

  const gravarAgora = useCallback(() => {
    const simulacao = pendente.current;
    if (!simulacao) return;
    const chaveAtual = JSON.stringify(simulacao.entrada);
    if (chaveAtual === gravada.current) return;
    gravada.current = chaveAtual;
    // Falhou: a mesma entrada volta a valer para a saída do foco ou a desmontagem, que tentam de novo.
    mutate(simulacao, {
      onError: () => {
        if (gravada.current === chaveAtual) gravada.current = null;
      },
    });
  }, [mutate]);

  useEffect(() => {
    if (chave === null) return;
    const espera = setTimeout(gravarAgora, ESPERA_GRAVAR_MS);
    return () => clearTimeout(espera);
  }, [chave, gravarAgora]);

  useEffect(() => () => gravarAgora(), [gravarAgora]);

  const aoDesfocar = useCallback(
    (evento: FocusEvent<HTMLElement>) => {
      if (!evento.currentTarget.contains(evento.relatedTarget as Node | null)) gravarAgora();
    },
    [gravarAgora],
  );

  return { aoDesfocar, falhouGravar: salvar.isError };
}

function paraContrato(r: ResultadoGravado) {
  return { resultadoCentavos: r.centavos, resultadoMeses: r.meses };
}
