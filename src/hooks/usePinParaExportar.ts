import { createElement, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useSegurancaRead } from "@/hooks/useSeguranca";
import type { SegurancaLeitura } from "@/types/configuracoes";
import { PedirPinDialog } from "@/components/PedirPinDialog";
import { mensagemDeErro } from "@/lib/erros";
import { marcarBloqueado } from "@/lib/trava";

export interface OpcoesUsePinParaExportar {
  idDoGatilho?: string;
  titulo?: string;
  rotuloConfirmar?: string;
  descricao?: string;
}

export interface OpcoesExecutarComPin {
  forcar?: boolean;
  idDoGatilho?: string;
  titulo?: string;
  rotuloConfirmar?: string;
  descricao?: string;
}

interface OpcoesPedirPin {
  erro?: string;
  forcar?: boolean;
  idDoGatilho?: string;
  titulo?: string;
  rotuloConfirmar?: string;
  descricao?: string;
}

export function ehErroDePin(erro: unknown): boolean {
  if (typeof erro === "object" && erro !== null && "codigo" in erro) {
    const cod = (erro as { codigo: unknown }).codigo;
    if (cod === "PIN_OBRIGATORIO" || cod === "PIN_INCORRETO") return true;
  }
  const msg = mensagemDeErro(erro);
  return (
    msg.startsWith("Digite o PIN para exportar") ||
    msg.startsWith("Digite o PIN para restaurar") ||
    msg.startsWith("PIN incorreto") ||
    msg.startsWith("Muitas tentativas")
  );
}

export function ehErroAppTravado(erro: unknown): boolean {
  if (typeof erro === "object" && erro !== null && "codigo" in erro) {
    const cod = (erro as { codigo: unknown }).codigo;
    if (cod === "APP_TRAVADO") return true;
  }
  const msg = mensagemDeErro(erro);
  return msg.includes("O app está travado") || msg.toLowerCase().includes("app está travado");
}

export interface RetornoUsePinParaExportar {
  executarComPin: <T>(acao: (pin?: string) => Promise<T>, opcoes?: OpcoesExecutarComPin) => Promise<T | null>;
  dialogoPin: ReactNode;
}

export function usePinParaExportar(opcoesIniciais?: OpcoesUsePinParaExportar): RetornoUsePinParaExportar {
  const queryClient = useQueryClient();
  const { data: segurancaData } = useSegurancaRead();
  const [aberto, setAberto] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  const idDoGatilhoInicial = opcoesIniciais?.idDoGatilho;
  const tituloInicial = opcoesIniciais?.titulo;
  const rotuloConfirmarInicial = opcoesIniciais?.rotuloConfirmar;
  const descricaoInicial = opcoesIniciais?.descricao;
  const [idDoGatilho, setIdDoGatilho] = useState<string | undefined>(idDoGatilhoInicial);
  const [titulo, setTitulo] = useState<string | undefined>(tituloInicial);
  const [rotuloConfirmar, setRotuloConfirmar] = useState<string | undefined>(rotuloConfirmarInicial);
  const [descricao, setDescricao] = useState<string | undefined>(descricaoInicial);

  const resolverRef = useRef<((valor: string | null | undefined) => void) | null>(null);

  useEffect(() => {
    return () => {
      resolverRef.current?.(null);
      resolverRef.current = null;
    };
  }, []);

  const fechar = useCallback(() => {
    setAberto(false);
    setErro(null);
    setTitulo(tituloInicial);
    setRotuloConfirmar(rotuloConfirmarInicial);
    setDescricao(descricaoInicial);
    resolverRef.current?.(null);
    resolverRef.current = null;
  }, [descricaoInicial, rotuloConfirmarInicial, tituloInicial]);

  const confirmar = useCallback((pin: string) => {
    setAberto(false);
    setErro(null);
    resolverRef.current?.(pin);
    resolverRef.current = null;
  }, []);

  const pedirPin = useCallback((opcoes?: OpcoesPedirPin): Promise<string | null | undefined> => {
    const seg = queryClient.getQueryData<SegurancaLeitura>(["seguranca"]) ?? segurancaData;
    const forcar = Boolean(opcoes?.forcar);
    if (!forcar && (!seg?.ativo || !seg?.exportarPedePin)) {
      return Promise.resolve(undefined);
    }

    if (resolverRef.current) {
      resolverRef.current(null);
    }

    setErro(opcoes?.erro ?? null);
    setIdDoGatilho(opcoes?.idDoGatilho ?? idDoGatilhoInicial);
    setTitulo(opcoes?.titulo ?? tituloInicial);
    setRotuloConfirmar(opcoes?.rotuloConfirmar ?? rotuloConfirmarInicial);
    setDescricao(opcoes?.descricao ?? descricaoInicial);

    setAberto(true);

    return new Promise<string | null | undefined>((resolve) => {
      resolverRef.current = resolve;
    });
  }, [descricaoInicial, idDoGatilhoInicial, queryClient, rotuloConfirmarInicial, segurancaData, tituloInicial]);

  const executarComPin = useCallback(
    async <T>(acao: (pin?: string) => Promise<T>, opcoes?: OpcoesExecutarComPin): Promise<T | null> => {
      setIdDoGatilho(opcoes?.idDoGatilho ?? idDoGatilhoInicial);
      setTitulo(opcoes?.titulo ?? tituloInicial);
      setRotuloConfirmar(opcoes?.rotuloConfirmar ?? rotuloConfirmarInicial);
      setDescricao(opcoes?.descricao ?? descricaoInicial);
      let erroPin: string | undefined = undefined;
      let forcar = Boolean(opcoes?.forcar);
      while (true) {
        const temOpcoes =
          Boolean(erroPin) ||
          forcar ||
          opcoes?.idDoGatilho !== undefined ||
          opcoes?.titulo !== undefined ||
          opcoes?.rotuloConfirmar !== undefined ||
          opcoes?.descricao !== undefined;
        const pin = await pedirPin(
          temOpcoes
            ? {
                ...(erroPin ? { erro: erroPin } : {}),
                ...(forcar ? { forcar: true } : {}),
                idDoGatilho: opcoes?.idDoGatilho,
                titulo: opcoes?.titulo,
                rotuloConfirmar: opcoes?.rotuloConfirmar,
                descricao: opcoes?.descricao,
              }
            : undefined,
        );
        if (pin === null) return null;
        try {
          return await acao(pin);
        } catch (erroAcao: unknown) {
          if (ehErroAppTravado(erroAcao)) {
            marcarBloqueado();
            if (typeof window !== "undefined") {
              window.location.hash = "#/bloqueio";
            }
            return null;
          }
          if (ehErroDePin(erroAcao)) {
            erroPin = mensagemDeErro(erroAcao);
            forcar = true;
            continue;
          }
          throw erroAcao;
        }
      }
    },
    [descricaoInicial, idDoGatilhoInicial, pedirPin, rotuloConfirmarInicial, tituloInicial],
  );

  const dialogoPin = createElement(PedirPinDialog, {
    aberto,
    erro,
    aoConfirmar: confirmar,
    aoCancelar: fechar,
    aoLimparErro: () => setErro(null),
    idDoGatilho,
    titulo,
    rotuloConfirmar,
    descricao,
  });

  return {
    executarComPin,
    dialogoPin,
  };
}
