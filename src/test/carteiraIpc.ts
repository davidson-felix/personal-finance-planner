import type {
  MoedaAtivo,
  PortfolioAtivoResultado,
  PosicaoComCotacao,
  TipoAtivo,
} from "@/types/domain";

export interface AtivoLogFalso {
  ativoId: string;
  operacao: "insert" | "update" | "delete";
  tipo: TipoAtivo;
  ticker: string;
  moeda: MoedaAtivo;
  quantidadeMicros: number;
  precoMedioCentavos: number;
  ativoCriadoEm: string;
}

export interface VendaFalsa {
  id: number;
  ativoId: string;
  quantidadeMicros: number;
  precoMedioCentavos: number;
  zerouPosicao: boolean;
  desfeita: boolean;
}

export interface ChamadaIpc {
  cmd: string;
  args?: Record<string, unknown>;
}

export const carteiraIpc = {
  posicoes: [] as PosicaoComCotacao[],
  ativosLog: [] as AtivoLogFalso[],
  vendas: [] as VendaFalsa[],
  chamadas: [] as ChamadaIpc[],
  ultimoIdVenda: 0,
};

export function reiniciarCarteiraIpc(posicoesIniciais: PosicaoComCotacao[] = []) {
  carteiraIpc.posicoes = structuredClone(posicoesIniciais);
  carteiraIpc.ativosLog = posicoesIniciais.map((p) => ({
    ativoId: p.id,
    operacao: "insert",
    tipo: p.tipo,
    ticker: p.ticker,
    moeda: p.moeda,
    quantidadeMicros: p.quantidadeMicros,
    precoMedioCentavos: p.precoMedioCentavos,
    ativoCriadoEm: "2026-01-01T00:00:00Z",
  }));
  carteiraIpc.vendas = [];
  carteiraIpc.chamadas = [];
  carteiraIpc.ultimoIdVenda = 0;
}

export async function responderCarteiraIpc(
  cmd: string,
  args?: Record<string, unknown>,
): Promise<unknown> {
  carteiraIpc.chamadas.push({ cmd, args });

  switch (cmd) {
    case "portfolio_listar":
      return structuredClone(carteiraIpc.posicoes);

    case "portfolio_ativo_criar": {
      const novo = (args?.novo ?? {}) as {
        id?: string;
        tipo: TipoAtivo;
        ticker: string;
        tickerGlobal?: string | null;
        quantidadeMicros: number;
        precoMedioCentavos: number;
        moeda: MoedaAtivo;
      };

      if (carteiraIpc.posicoes.some((p) => p.ticker.toUpperCase() === novo.ticker.toUpperCase())) {
        return {
          ok: false,
          erro: "já existe um ativo com esse ticker",
          posicoes: structuredClone(carteiraIpc.posicoes),
        } satisfies PortfolioAtivoResultado;
      }

      const id = novo.id ?? `ativo-${Date.now()}`;
      const novoAtivo: PosicaoComCotacao = {
        id,
        tipo: novo.tipo,
        ticker: novo.ticker.toUpperCase(),
        tickerGlobal: novo.tickerGlobal ?? null,
        quantidadeMicros: novo.quantidadeMicros,
        precoMedioCentavos: novo.precoMedioCentavos,
        moeda: novo.moeda,
        precoAtualCentavos: novo.precoMedioCentavos,
        valorAtualCentavos: novo.precoMedioCentavos,
        valorAtualCentavosBrl: novo.precoMedioCentavos,
        lucroPrejuizoCentavosBrl: 0,
        cotacaoObtidaEm: null,
        cotacaoFonteNome: null,
        cotacaoFonteUrl: null,
        controladoB3: false,
        valorLiquidoCentavos: null,
        irEstimadoCentavos: null,
        custodiaEstimadaCentavos: null,
        lotesLiquido: null,
      };

      carteiraIpc.posicoes.push(novoAtivo);
      carteiraIpc.ativosLog.push({
        ativoId: id,
        operacao: "insert",
        tipo: novo.tipo,
        ticker: novo.ticker.toUpperCase(),
        moeda: novo.moeda,
        quantidadeMicros: novo.quantidadeMicros,
        precoMedioCentavos: novo.precoMedioCentavos,
        ativoCriadoEm: "2026-01-01T00:00:00Z",
      });

      return {
        ok: true,
        erro: null,
        posicoes: structuredClone(carteiraIpc.posicoes),
      } satisfies PortfolioAtivoResultado;
    }

    case "portfolio_ativo_atualizar": {
      const id = args?.id as string;
      const patch = (args?.patch ?? {}) as {
        quantidadeMicros?: number;
        precoMedioCentavos?: number;
      };

      const ativo = carteiraIpc.posicoes.find((p) => p.id === id);
      if (!ativo) {
        return {
          ok: false,
          erro: "ativo não encontrado",
          posicoes: structuredClone(carteiraIpc.posicoes),
        } satisfies PortfolioAtivoResultado;
      }

      if (patch.quantidadeMicros !== undefined) {
        ativo.quantidadeMicros = patch.quantidadeMicros;
      }
      if (patch.precoMedioCentavos !== undefined) {
        ativo.precoMedioCentavos = patch.precoMedioCentavos;
      }

      carteiraIpc.ativosLog.push({
        ativoId: id,
        operacao: "update",
        tipo: ativo.tipo,
        ticker: ativo.ticker,
        moeda: ativo.moeda,
        quantidadeMicros: ativo.quantidadeMicros,
        precoMedioCentavos: ativo.precoMedioCentavos,
        ativoCriadoEm: "2026-01-01T00:00:00Z",
      });

      return {
        ok: true,
        erro: null,
        posicoes: structuredClone(carteiraIpc.posicoes),
      } satisfies PortfolioAtivoResultado;
    }

    case "portfolio_ativo_remover": {
      const id = args?.id as string;
      const index = carteiraIpc.posicoes.findIndex((p) => p.id === id);
      if (index === -1) {
        return {
          ok: false,
          erro: "ativo não encontrado",
          posicoes: structuredClone(carteiraIpc.posicoes),
        } satisfies PortfolioAtivoResultado;
      }

      const [removido] = carteiraIpc.posicoes.splice(index, 1);
      carteiraIpc.ativosLog.push({
        ativoId: id,
        operacao: "delete",
        tipo: removido.tipo,
        ticker: removido.ticker,
        moeda: removido.moeda,
        quantidadeMicros: removido.quantidadeMicros,
        precoMedioCentavos: removido.precoMedioCentavos,
        ativoCriadoEm: "2026-01-01T00:00:00Z",
      });

      return {
        ok: true,
        erro: null,
        posicoes: structuredClone(carteiraIpc.posicoes),
      } satisfies PortfolioAtivoResultado;
    }

    case "portfolio_ativo_restaurar": {
      const id = args?.id as string;
      const logRecente = [...carteiraIpc.ativosLog].reverse().find((l) => l.ativoId === id);

      // Regra 1: o ativo precisa ter última operação 'delete'
      if (!logRecente || logRecente.operacao !== "delete") {
        return {
          ok: false,
          erro: "o ativo não está removido",
          posicoes: structuredClone(carteiraIpc.posicoes),
        } satisfies PortfolioAtivoResultado;
      }

      // Regra 2: não pode já existir ativo com o mesmo ticker na carteira
      if (carteiraIpc.posicoes.some((p) => p.ticker === logRecente.ticker)) {
        return {
          ok: false,
          erro: "já existe um ativo com esse ticker",
          posicoes: structuredClone(carteiraIpc.posicoes),
        } satisfies PortfolioAtivoResultado;
      }

      const restaurado: PosicaoComCotacao = {
        id,
        tipo: logRecente.tipo,
        ticker: logRecente.ticker,
        tickerGlobal: null,
        quantidadeMicros: logRecente.quantidadeMicros,
        precoMedioCentavos: logRecente.precoMedioCentavos,
        moeda: logRecente.moeda,
        precoAtualCentavos: logRecente.precoMedioCentavos,
        valorAtualCentavos: logRecente.precoMedioCentavos,
        valorAtualCentavosBrl: logRecente.precoMedioCentavos,
        lucroPrejuizoCentavosBrl: 0,
        cotacaoObtidaEm: null,
        cotacaoFonteNome: null,
        cotacaoFonteUrl: null,
        controladoB3: false,
        valorLiquidoCentavos: null,
        irEstimadoCentavos: null,
        custodiaEstimadaCentavos: null,
        lotesLiquido: null,
      };

      carteiraIpc.posicoes.push(restaurado);
      carteiraIpc.ativosLog.push({
        ativoId: id,
        operacao: "insert",
        tipo: logRecente.tipo,
        ticker: logRecente.ticker,
        moeda: logRecente.moeda,
        quantidadeMicros: logRecente.quantidadeMicros,
        precoMedioCentavos: logRecente.precoMedioCentavos,
        ativoCriadoEm: logRecente.ativoCriadoEm,
      });

      return {
        ok: true,
        erro: null,
        posicoes: structuredClone(carteiraIpc.posicoes),
      } satisfies PortfolioAtivoResultado;
    }

    case "portfolio_ativo_vender": {
      const id = args?.id as string;
      const vendaArgs = (args?.venda ?? {}) as {
        quantidadeMicros: number;
        precoVendaCentavos: number;
      };

      const ativo = carteiraIpc.posicoes.find((p) => p.id === id);
      if (!ativo) {
        return {
          ok: false,
          erro: "ativo não encontrado",
          posicoes: structuredClone(carteiraIpc.posicoes),
          venda: null,
        };
      }

      if (vendaArgs.quantidadeMicros > ativo.quantidadeMicros) {
        return {
          ok: false,
          erro: "quantidade vendida maior que a posição",
          posicoes: structuredClone(carteiraIpc.posicoes),
          venda: null,
        };
      }

      const zerou = ativo.quantidadeMicros === vendaArgs.quantidadeMicros;
      const vendaId = ++carteiraIpc.ultimoIdVenda;

      carteiraIpc.vendas.push({
        id: vendaId,
        ativoId: id,
        quantidadeMicros: vendaArgs.quantidadeMicros,
        precoMedioCentavos: ativo.precoMedioCentavos,
        zerouPosicao: zerou,
        desfeita: false,
      });

      if (zerou) {
        const index = carteiraIpc.posicoes.indexOf(ativo);
        carteiraIpc.posicoes.splice(index, 1);
        carteiraIpc.ativosLog.push({
          ativoId: id,
          operacao: "delete",
          tipo: ativo.tipo,
          ticker: ativo.ticker,
          moeda: ativo.moeda,
          quantidadeMicros: ativo.quantidadeMicros,
          precoMedioCentavos: ativo.precoMedioCentavos,
          ativoCriadoEm: "2026-01-01T00:00:00Z",
        });
      } else {
        ativo.quantidadeMicros -= vendaArgs.quantidadeMicros;
        carteiraIpc.ativosLog.push({
          ativoId: id,
          operacao: "update",
          tipo: ativo.tipo,
          ticker: ativo.ticker,
          moeda: ativo.moeda,
          quantidadeMicros: ativo.quantidadeMicros,
          precoMedioCentavos: ativo.precoMedioCentavos,
          ativoCriadoEm: "2026-01-01T00:00:00Z",
        });
      }

      return {
        ok: true,
        erro: null,
        posicoes: structuredClone(carteiraIpc.posicoes),
        venda: {
          id: vendaId,
          resultadoRealizadoCentavos: 0,
          resultadoRealizadoCentavosBrl: 0,
          zerouPosicao: zerou,
        },
      };
    }

    case "portfolio_venda_desfazer": {
      const vendaId = (typeof args?.vendaId === "number" ? args.vendaId : Number(args?.vendaId)) as number;
      const venda = carteiraIpc.vendas.find((v) => v.id === vendaId);

      // Regra 1: venda precisa existir
      if (!venda) {
        return {
          ok: false,
          erro: "venda não encontrada",
          posicoes: structuredClone(carteiraIpc.posicoes),
        } satisfies PortfolioAtivoResultado;
      }

      // Regra 2: não pode já ter sido desfeita
      if (venda.desfeita) {
        return {
          ok: false,
          erro: "venda já foi desfeita",
          posicoes: structuredClone(carteiraIpc.posicoes),
        } satisfies PortfolioAtivoResultado;
      }

      // Regra 3: tem que ser a última venda não desfeita daquele ativo
      const existeMaisNova = carteiraIpc.vendas.some(
        (v) => v.ativoId === venda.ativoId && v.id > venda.id && !v.desfeita,
      );
      if (existeMaisNova) {
        return {
          ok: false,
          erro: "não é a última venda não desfeita",
          posicoes: structuredClone(carteiraIpc.posicoes),
        } satisfies PortfolioAtivoResultado;
      }

      // Regra 4: posição não pode ter mudado depois da venda
      if (venda.zerouPosicao) {
        // Ativo não pode existir atualmente
        if (carteiraIpc.posicoes.some((p) => p.id === venda.ativoId)) {
          return {
            ok: false,
            erro: "posição mudou depois da venda",
            posicoes: structuredClone(carteiraIpc.posicoes),
          } satisfies PortfolioAtivoResultado;
        }

        const logRecente = [...carteiraIpc.ativosLog].reverse().find((l) => l.ativoId === venda.ativoId);
        if (!logRecente || logRecente.operacao !== "delete") {
          return {
            ok: false,
            erro: "posição mudou depois da venda",
            posicoes: structuredClone(carteiraIpc.posicoes),
          } satisfies PortfolioAtivoResultado;
        }

        // Ticker não pode ter sido recriado
        if (carteiraIpc.posicoes.some((p) => p.ticker === logRecente.ticker)) {
          return {
            ok: false,
            erro: "já existe um ativo com esse ticker",
            posicoes: structuredClone(carteiraIpc.posicoes),
          } satisfies PortfolioAtivoResultado;
        }

        venda.desfeita = true;

        const restaurado: PosicaoComCotacao = {
          id: venda.ativoId,
          tipo: logRecente.tipo,
          ticker: logRecente.ticker,
          tickerGlobal: null,
          quantidadeMicros: logRecente.quantidadeMicros,
          precoMedioCentavos: logRecente.precoMedioCentavos,
          moeda: logRecente.moeda,
          precoAtualCentavos: logRecente.precoMedioCentavos,
          valorAtualCentavos: logRecente.precoMedioCentavos,
          valorAtualCentavosBrl: logRecente.precoMedioCentavos,
          lucroPrejuizoCentavosBrl: 0,
          cotacaoObtidaEm: null,
          cotacaoFonteNome: null,
          cotacaoFonteUrl: null,
          controladoB3: false,
          valorLiquidoCentavos: null,
          irEstimadoCentavos: null,
          custodiaEstimadaCentavos: null,
          lotesLiquido: null,
        };

        carteiraIpc.posicoes.push(restaurado);
        carteiraIpc.ativosLog.push({
          ativoId: venda.ativoId,
          operacao: "insert",
          tipo: logRecente.tipo,
          ticker: logRecente.ticker,
          moeda: logRecente.moeda,
          quantidadeMicros: logRecente.quantidadeMicros,
          precoMedioCentavos: logRecente.precoMedioCentavos,
          ativoCriadoEm: logRecente.ativoCriadoEm,
        });
      } else {
        const ativo = carteiraIpc.posicoes.find((p) => p.id === venda.ativoId);
        if (!ativo || ativo.precoMedioCentavos !== venda.precoMedioCentavos) {
          return {
            ok: false,
            erro: "posição mudou depois da venda",
            posicoes: structuredClone(carteiraIpc.posicoes),
          } satisfies PortfolioAtivoResultado;
        }

        const logRecente = [...carteiraIpc.ativosLog].reverse().find((l) => l.ativoId === venda.ativoId);
        if (
          !logRecente ||
          logRecente.operacao !== "update" ||
          logRecente.quantidadeMicros !== ativo.quantidadeMicros ||
          logRecente.precoMedioCentavos !== ativo.precoMedioCentavos
        ) {
          return {
            ok: false,
            erro: "posição mudou depois da venda",
            posicoes: structuredClone(carteiraIpc.posicoes),
          } satisfies PortfolioAtivoResultado;
        }

        venda.desfeita = true;
        ativo.quantidadeMicros += venda.quantidadeMicros;

        carteiraIpc.ativosLog.push({
          ativoId: venda.ativoId,
          operacao: "update",
          tipo: ativo.tipo,
          ticker: ativo.ticker,
          moeda: ativo.moeda,
          quantidadeMicros: ativo.quantidadeMicros,
          precoMedioCentavos: ativo.precoMedioCentavos,
          ativoCriadoEm: "2026-01-01T00:00:00Z",
        });
      }

      return {
        ok: true,
        erro: null,
        posicoes: structuredClone(carteiraIpc.posicoes),
      } satisfies PortfolioAtivoResultado;
    }

    default:
      return null;
  }
}
