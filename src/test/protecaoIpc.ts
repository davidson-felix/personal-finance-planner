import { aplicarAlternancia, aplicarInatividade, aplicarPrivacidade } from "@/lib/protecao";
import statusExemplo from "@/test/fixtures/protecao-status.json";
import type {
  BackupCifradoDto,
  CopiasClarasDto,
  MinutosInatividade,
  ProtecaoErro,
  ProtecaoStatusDto,
  ResumoIADto,
} from "@/types/protecao";

/*
 * Rust falso dos testes da seção Proteção: guarda o status, confere o PIN como o backend (PIN ausente =
 * PIN_OBRIGATORIO, errado = PIN_INCORRETO) e deixa o teste segurar ou derrubar a próxima resposta.
 * Dado fictício: PIN de teste constante «1234».
 */

export const PIN_DE_TESTE = "1234";

export interface Chamada {
  cmd: string;
  args?: Record<string, unknown>;
}

export const ipc = {
  status: base(),
  temPin: true,
  exportarPedePin: false,
  chamadas: [] as Chamada[],
  /** Erro que o próximo `protecao_camada_alternar` devolve. */
  falharCom: null as ProtecaoErro | null,
  falharStatus: null as ProtecaoErro | null,
  /** Resposta presa até o teste chamar `soltar()`. */
  soltar: null as (() => void) | null,
  segurarProximo: false,
  /** O que o próximo `protecao_pastas_verificar` acha (caminhos fictícios). */
  pastasAchadas: null as { codigo: string; caminhos: string[] } | null,
  /** Conteúdo de `backups/cifrados` (nomes fictícios). */
  backupsCifrados: [] as BackupCifradoDto[],
  /** Atraso de `protecao_backup_cifrado_listar`, como sob carga no portão. */
  atrasoListarMs: 0,
  /** O que `protecao_resumo_ia_previa` devolve (carteira fictícia). */
  resumoPrevia: resumoExemplo(),
  /** O que `protecao_copias_claras_listar` devolve (só contagens fictícias). */
  copiasClaras: copiasClarasExemplo(),
  /** Pasta de cópia extra do backup (`BackupStatus.extra`); `null` = não configurada. Caminho fictício. */
  pastaExtra: null as string | null,
  /** Quantas cópias o próximo `protecao_copias_claras_apagar` deixa para trás (apagamento parcial). */
  apagarFalhas: 0,
  limpezaAtiva: true,
};

/** Caminho que o `protecao_resumo_ia_gravar` falso devolve (fictício). */
export const CAMINHO_RESUMO = "D:\\Dados\\resumo-ia.json";

/** Carteira fictícia: 3 classes, sem destino nem meta (como o Rust antes do merge das Metas). */
export function resumoExemplo(): ResumoIADto {
  return {
    geradoEm: "2026-10-16T12:00:00.000Z",
    patrimonioTotalCentavosBrl: 1_000_000,
    porClasse: [
      { classe: "Ações BR", totalCentavosBrl: 600_000, percentualBp: 6000 },
      { classe: "FIIs", totalCentavosBrl: 300_000, percentualBp: 3000 },
      { classe: "Internacional", totalCentavosBrl: 100_000, percentualBp: 1000 },
    ],
    porDestino: [],
    metasProgresso: [],
  };
}

/** Seis cópias em claro fictícias, no tamanho do JSON de contrato do Rust. */
export function copiasClarasExemplo(): CopiasClarasDto {
  return {
    diarios: { quantidade: 2, tamanhoBytes: 8_192 },
    preMigracao: { quantidade: 1, tamanhoBytes: 4_096 },
    preRestauracao: { quantidade: 3, tamanhoBytes: 12_288 },
    totalArquivos: 6,
    totalBytes: 24_576,
  };
}

/** Nome que o `protecao_backup_cifrado_exportar` falso devolve. */
export const NOME_EXPORTADO = "planejador_20261016_120000.planbak";

/** Hora fixa da varredura falsa, para o texto «Verificado …» não depender do relógio. */
export const VERIFICADO_EM = "2026-10-16T12:00:00.000Z";

/** Estado sem pendência no placar: pastas limpas, travamento desligado, PIN definido. */
function base(): ProtecaoStatusDto {
  const copia = structuredClone(statusExemplo) as ProtecaoStatusDto;
  copia.camadasLigadas = 1;
  copia.discoProtegido = { ativo: false, declaradoEm: null };
  copia.pastasSeguras = { ativo: true, ultimaVerificacao: null, alertaSincronizacao: null, pastasAfetadas: [] };
  copia.bloqueioInatividade = { ativo: false, minutos: 15, travarNaBandeja: false };
  copia.backupCifrado = { ultimoTesteEm: null, validoParaBancoCifrado: false };
  copia.bancoCifrado.backupRecenteDisponivel = false;
  return copia;
}

export function reiniciarIpc(ajusta?: (status: ProtecaoStatusDto) => void) {
  ipc.status = base();
  ajusta?.(ipc.status);
  ipc.temPin = true;
  ipc.exportarPedePin = false;
  ipc.limpezaAtiva = true;
  ipc.chamadas = [];
  ipc.falharCom = null;
  ipc.falharStatus = null;
  ipc.soltar = null;
  ipc.segurarProximo = false;
  ipc.pastasAchadas = null;
  ipc.backupsCifrados = [];
  ipc.atrasoListarMs = 0;
  ipc.resumoPrevia = resumoExemplo();
  ipc.copiasClaras = copiasClarasExemplo();
  ipc.pastaExtra = null;
  ipc.apagarFalhas = 0;
}

export function chamadasDe(cmd: string): Chamada[] {
  return ipc.chamadas.filter((chamada) => chamada.cmd === cmd);
}

function erroDoPin(pin: unknown): ProtecaoErro | null {
  if (!ipc.temPin) return { codigo: "PIN_NAO_CONFIGURADO", mensagem: "Defina um PIN em Bloqueio para mudar a proteção." };
  if (pin === undefined) return { codigo: "PIN_OBRIGATORIO", mensagem: "Digite o PIN para desligar esta proteção." };
  if (pin !== PIN_DE_TESTE) return { codigo: "PIN_INCORRETO", mensagem: "PIN incorreto. Digite de novo." };
  return null;
}

async function esperarSeSegurado() {
  if (!ipc.segurarProximo) return;
  ipc.segurarProximo = false;
  await new Promise<void>((resolver) => {
    ipc.soltar = resolver;
  });
}

export async function responder(cmd: string, args?: Record<string, unknown>): Promise<unknown> {
  ipc.chamadas.push({ cmd, args });
  switch (cmd) {
    case "protecao_status":
      if (ipc.falharStatus) throw ipc.falharStatus;
      return structuredClone(ipc.status);
    case "protecao_camada_alternar": {
      await esperarSeSegurado();
      const { camada, ativar, pin } = (args as { requisicao: { camada: never; ativar: boolean; pin?: string } }).requisicao;
      if (ipc.falharCom) throw ipc.falharCom;
      // Como o Rust: ligar a inatividade sem PIN em Bloqueio não existe (nada para travar).
      if (ativar && camada === "bloqueioInatividade" && !ipc.temPin) {
        throw { codigo: "PIN_NAO_CONFIGURADO", mensagem: "Defina um PIN em Bloqueio para mudar a proteção." };
      }
      const erro = ativar ? null : erroDoPin(pin);
      if (erro) throw erro;
      if (camada === "resumoIA") {
        // Só desliga por aqui; ligar é «Ligar e gravar» (o Rust recusa).
        if (ativar) throw { codigo: "ARGUMENTO_INVALIDO", mensagem: "Pedido inválido." };
        if (ipc.status.resumoIA.ativo) ipc.status.camadasLigadas -= 1;
        ipc.status.resumoIA = { ativo: false, caminhoArquivo: null };
        return structuredClone(ipc.status);
      }
      ipc.status = aplicarAlternancia(ipc.status, camada, ativar);
      return structuredClone(ipc.status);
    }
    case "protecao_inatividade_definir": {
      await esperarSeSegurado();
      const dados = (args as { dados: { minutos: MinutosInatividade; travarNaBandeja: boolean } }).dados;
      if (ipc.falharCom) throw ipc.falharCom;
      ipc.status = aplicarInatividade(ipc.status, dados);
      return structuredClone(ipc.status);
    }
    case "protecao_pastas_verificar": {
      await esperarSeSegurado();
      if (ipc.falharCom) throw ipc.falharCom;
      ipc.status.pastasSeguras = {
        ...ipc.status.pastasSeguras,
        ultimaVerificacao: VERIFICADO_EM,
        alertaSincronizacao: ipc.pastasAchadas?.codigo ?? null,
        pastasAfetadas: ipc.pastasAchadas?.caminhos ?? [],
      };
      return structuredClone(ipc.status);
    }
    case "protecao_privacidade_definir": {
      await esperarSeSegurado();
      const { sempreAbrirOculto } = (args as { dados: { sempreAbrirOculto: boolean } }).dados;
      if (ipc.falharCom) throw ipc.falharCom;
      if (sempreAbrirOculto && !ipc.status.modoPrivacidade.ativo) throw { codigo: "ARGUMENTO_INVALIDO", mensagem: "Pedido inválido." };
      ipc.status = aplicarPrivacidade(ipc.status, sempreAbrirOculto);
      return structuredClone(ipc.status);
    }
    case "protecao_backup_cifrado_listar":
      if (ipc.atrasoListarMs > 0) await new Promise<void>((resolver) => setTimeout(resolver, ipc.atrasoListarMs));
      return structuredClone(ipc.backupsCifrados);
    case "protecao_backup_cifrado_exportar": {
      await esperarSeSegurado();
      if (ipc.falharCom) throw ipc.falharCom;
      const novo = { nome: NOME_EXPORTADO, tamanhoBytes: 4_154_473 };
      ipc.backupsCifrados = [novo, ...ipc.backupsCifrados.filter((b) => b.nome !== novo.nome)];
      return structuredClone(novo);
    }
    case "protecao_backup_cifrado_testar": {
      await esperarSeSegurado();
      if (ipc.falharCom) throw ipc.falharCom;
      ipc.status.backupCifrado = { ultimoTesteEm: VERIFICADO_EM, validoParaBancoCifrado: true };
      return structuredClone(ipc.status);
    }
    case "protecao_resumo_ia_previa":
      if (ipc.falharCom) throw ipc.falharCom;
      return structuredClone(ipc.resumoPrevia);
    case "protecao_resumo_ia_gravar": {
      await esperarSeSegurado();
      if (ipc.falharCom) throw ipc.falharCom;
      if (!ipc.status.resumoIA.ativo) ipc.status.camadasLigadas += 1;
      ipc.status.resumoIA = { ativo: true, caminhoArquivo: CAMINHO_RESUMO };
      return { sucesso: true, caminhoArquivo: CAMINHO_RESUMO, tamanhoBytes: 412 };
    }
    case "protecao_banco_cifrar":
    case "protecao_banco_decifrar": {
      await esperarSeSegurado();
      if (ipc.falharCom) throw ipc.falharCom;
      const cifrando = cmd === "protecao_banco_cifrar";
      const erro = erroDoPin((args as { dados: { pin?: string } }).dados.pin);
      if (erro) throw erro;
      // Como o Rust: já no estado pedido = pedido inválido; cifrar sem teste de backup recente = SEM_BACKUP_RECENTE.
      if (ipc.status.bancoCifrado.ativo === cifrando) throw { codigo: "ARGUMENTO_INVALIDO", mensagem: "Pedido inválido." };
      if (cifrando && !ipc.status.bancoCifrado.backupRecenteDisponivel) {
        throw { codigo: "SEM_BACKUP_RECENTE", mensagem: "Teste um backup cifrado antes. O teste vale por 7 dias." };
      }
      ipc.status.bancoCifrado.migracaoPendente = true;
      return { reiniciando: true };
    }
    case "protecao_copias_claras_listar":
      if (ipc.falharCom) throw ipc.falharCom;
      return structuredClone(ipc.copiasClaras);
    case "protecao_copias_claras_apagar": {
      await esperarSeSegurado();
      if (ipc.falharCom) throw ipc.falharCom;
      // Ordem do Rust: banco cifrado, depois backup cifrado recente, depois o PIN.
      if (!ipc.status.bancoCifrado.ativo) throw { codigo: "ARGUMENTO_INVALIDO", mensagem: "Pedido inválido." };
      if (!ipc.status.bancoCifrado.backupRecenteDisponivel) {
        throw { codigo: "SEM_BACKUP_RECENTE", mensagem: "Teste um backup cifrado antes. O teste vale por 7 dias." };
      }
      const erro = erroDoPin((args as { dados: { pin?: string } }).dados.pin);
      if (erro) throw erro;
      const { totalArquivos, totalBytes } = ipc.copiasClaras;
      ipc.copiasClaras = {
        diarios: { quantidade: 0, tamanhoBytes: 0 },
        preMigracao: { quantidade: 0, tamanhoBytes: 0 },
        preRestauracao: { quantidade: 0, tamanhoBytes: 0 },
        totalArquivos: 0,
        totalBytes: 0,
      };
      // Cada cópia que não sai deixa 4 KB para trás (valor fictício).
      const falhas = ipc.apagarFalhas;
      return { apagados: totalArquivos - falhas, falhas, bytesLiberados: totalBytes - 4_096 * falhas };
    }
    case "protecao_disco_abrir_config":
      if (ipc.falharCom) throw ipc.falharCom;
      return null;
    case "seguranca_read":
      return {
        ativo: ipc.temPin,
        minutosAutoTrava: ipc.status.bloqueioInatividade.minutos,
        limiteAtivo: true,
        exportarPedePin: ipc.exportarPedePin,
        recuperacaoAtiva: false,
        bloqueadoSegundos: null,
      };
    case "backup_status":
      return {
        configurado: true,
        destino: "D:\\backups",
        ultimoBackup: new Date().toISOString(),
        extra: ipc.pastaExtra,
      };
    case "area_transferencia_config_ler":
      return ipc.limpezaAtiva;
    case "area_transferencia_config_definir":
      ipc.limpezaAtiva = (args as { ativo: boolean }).ativo;
      return null;
    default:
      return null;
  }
}
