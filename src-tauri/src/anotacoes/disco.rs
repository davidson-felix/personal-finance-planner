//! Tudo que encosta em disco por causa das anotações. Porte de
//! `anotacoes-disco.js`.
//!
//! O ARQUIVO VIVO É DO USUÁRIO. Ele edita no Bloco de Notas; o app edita
//! na tela. Não há cópia — é a única exceção à regra "o app nunca escreve
//! em `raiz_documentos`", limitada a este arquivo nomeado. Quatro travas
//! protegem contra o risco que todo auto-save cria:
//!
//!   1. ARQUIVA ANTES DE MUDAR — toda versão anterior vai para
//!      `historico/<AAAA-MM>/` antes de qualquer escrita.
//!   2. CONFERE A ASSINATURA — se o arquivo mudou no disco depois que o
//!      app o leu, a gravação é recusada e devolve conflito; nenhum dos
//!      dois lados é descartado.
//!   3. NUNCA ESVAZIA — gravação que deixaria vazio um arquivo que tinha
//!      conteúdo é recusada. É o único erro irreversível de verdade.
//!   4. ESCRITA NO LUGAR, COM fsync — sem rename, de propósito: um
//!      cliente de sincronização de nuvem lê `rename` como "apagaram e
//!      criaram outro" e pode ressuscitar uma versão antiga por cima
//!      minutos depois (achado real do app original, comentário em
//!      `anotacoes-disco.js:88-96`). A atomicidade que se perde aqui é
//!      coberta pela trava 1.

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};

use chrono::{DateTime, Local};

use super::parser::{self, Documento};

/// Quantas versões anteriores guardar por mês.
pub const MAX_VERSOES: usize = 30;
const ARQ_ULTIMO_VISTO: &str = "ultimo-visto.txt";

// ------------------------------------------------------------- utilidades

/// Identidade barata do arquivo no disco: data de modificação + tamanho —
/// permite detectar "mudou por fora" sem reler o arquivo inteiro. Arquivo
/// ausente devolve string vazia, nunca falha. Porte de `assinatura`
/// (`anotacoes-disco.js:57-64`).
pub fn assinatura(caminho: &Path) -> String {
    match fs::metadata(caminho) {
        Ok(meta) => {
            let mtime_ms = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_millis())
                .unwrap_or(0);
            format!("{}:{}", mtime_ms, meta.len())
        }
        Err(_) => String::new(),
    }
}

pub fn ler_texto(caminho: &Path) -> Option<String> {
    fs::read_to_string(caminho).ok()
}

/// Escrita atômica (`.tmp` ao lado, depois rename) — só para arquivos QUE
/// SÃO NOSSOS (histórico, fechamento de mês, último-visto); ninguém mais
/// os edita, então a identidade do arquivo não importa. Porte de
/// `gravarTexto`/`escreverAtomico`.
fn gravar_texto(caminho: &Path, texto: &str) -> std::io::Result<()> {
    crate::gravacao::gravar_atomico(caminho, texto.as_bytes())
}

/// Escrita NO LUGAR, preservando a identidade do arquivo — ver aviso no
/// topo do módulo. `fsync` porque, sem rename para garantir a troca, a
/// única garantia que resta é o dado ter chegado ao disco antes da função
/// retornar. Porte de `gravarNoLugar` (`anotacoes-disco.js:106-116`).
fn gravar_no_lugar(caminho: &Path, texto: &str) -> std::io::Result<()> {
    let mut f = OpenOptions::new().write(true).create(true).truncate(true).open(caminho)?;
    f.write_all(texto.as_bytes())?;
    f.sync_all()
}

fn dois_digitos(n: u32) -> String {
    format!("{n:02}")
}

/// "2026-09" a partir da competência do documento. Sem competência,
/// gaveta própria. Porte de `chaveMes` (`anotacoes-disco.js:123-128`).
pub fn chave_mes(competencia: Option<&parser::Competencia>) -> String {
    match competencia {
        None => "sem-competencia".to_string(),
        Some(c) => match mes_indice(&c.mes) {
            Some(i) => format!("{}-{}", c.ano, dois_digitos(i + 1)),
            None => "sem-competencia".to_string(),
        },
    }
}

fn mes_indice(mes: &str) -> Option<u32> {
    crate::scanner::descoberta::MESES.iter().position(|m| *m == mes).map(|i| i as u32)
}

fn carimbo(agora: DateTime<Local>) -> String {
    agora.format("%Y-%m-%d %H%M%S").to_string()
}

// --------------------------------------------------------------- histórico

fn pasta_historico(dir: &Path, competencia: Option<&parser::Competencia>) -> PathBuf {
    dir.join("historico").join(chave_mes(competencia))
}

/// Poda pelo NOME, não pela data de modificação — os nomes são carimbos
/// de tempo, então a ordem alfabética já é a cronológica, e `mtime` numa
/// pasta sincronizada por nuvem não é confiável. Porte de `podar`
/// (`anotacoes-disco.js:147-154`).
fn podar(pasta: &Path, maximo: usize) {
    let Ok(entradas) = fs::read_dir(pasta) else { return };
    let mut arquivos: Vec<String> = entradas
        .filter_map(Result::ok)
        .filter_map(|e| e.file_name().into_string().ok())
        .filter(|n| n.ends_with(".txt"))
        .collect();
    arquivos.sort();

    let mut vistos = std::collections::HashSet::new();
    let protegidos: std::collections::HashSet<&str> =
        arquivos.iter().filter(|n| vistos.insert(&n[..n.len().min(10)])).map(String::as_str).collect();
    let excedente = arquivos.len().saturating_sub(maximo);
    for velho in arquivos[..excedente].iter().filter(|n| !protegidos.contains(n.as_str())) {
        if let Err(e) = fs::remove_file(pasta.join(velho)) {
            tracing::warn!("poda de {velho}: {e}");
        }
    }
}

/// Guarda uma versão em `historico/<AAAA-MM>/`. Devolve o caminho
/// gravado, ou `None` se não deu — arquivar é best-effort e NUNCA pode
/// impedir a gravação principal. Porte de `arquivarVersao`
/// (`anotacoes-disco.js:161-177`).
pub fn arquivar_versao(
    dir: &Path,
    texto: &str,
    competencia: Option<&parser::Competencia>,
    sufixo: &str,
    agora: DateTime<Local>,
) -> Option<PathBuf> {
    if texto.is_empty() {
        return None;
    }
    let pasta = pasta_historico(dir, competencia);
    if let Err(e) = fs::create_dir_all(&pasta) {
        tracing::warn!("falha ao criar pasta de histórico {}: {e}", pasta.display());
        return None;
    }

    let base = if sufixo.is_empty() { carimbo(agora) } else { format!("{} {}", carimbo(agora), sufixo) };
    let mut alvo = pasta.join(format!("{base}.txt"));
    let mut n = 2;
    while alvo.exists() {
        alvo = pasta.join(format!("{base} ({n}).txt"));
        n += 1;
    }

    if let Err(e) = gravar_texto(&alvo, texto) {
        tracing::warn!("falha ao gravar arquivo de versão {}: {e}", alvo.display());
        return None;
    }
    podar(&pasta, MAX_VERSOES);
    Some(alvo)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VersaoArquivo {
    pub nome: String,
    pub caminho: PathBuf,
}

/// Lista as versões guardadas de um mês, da mais recente para a mais
/// antiga. Porte de `versoes` (`anotacoes-disco.js:180-191`).
pub fn versoes(dir: &Path, competencia: Option<&parser::Competencia>) -> Vec<VersaoArquivo> {
    let pasta = pasta_historico(dir, competencia);
    let Ok(entradas) = fs::read_dir(&pasta) else { return Vec::new() };
    let mut nomes: Vec<String> = entradas
        .filter_map(Result::ok)
        .filter_map(|e| e.file_name().into_string().ok())
        .filter(|n| n.ends_with(".txt"))
        .collect();
    nomes.sort();
    nomes.reverse();
    nomes
        .into_iter()
        .map(|n| VersaoArquivo { caminho: pasta.join(&n), nome: n.trim_end_matches(".txt").to_string() })
        .collect()
}

// ---------------------------------------------------------- virada de mês

fn arquivo_do_mes(dir: &Path, competencia: Option<&parser::Competencia>) -> PathBuf {
    dir.join(format!("{}.txt", chave_mes(competencia)))
}

/// Congela o mês que fechou. Sobrescreve de propósito: o fechamento é
/// sempre a ÚLTIMA versão daquele mês. Porte de `fecharMes`
/// (`anotacoes-disco.js:205-214`).
fn fechar_mes(dir: &Path, texto: &str, competencia: Option<&parser::Competencia>) -> std::io::Result<Option<PathBuf>> {
    let Some(c) = competencia else {
        return Ok(None);
    };
    if texto.trim().is_empty() {
        return Ok(None);
    }
    let alvo = arquivo_do_mes(dir, Some(c));
    gravar_texto(&alvo, texto)?;
    Ok(Some(alvo))
}

// --------------------------------------------------------- meses fechados

/// `AAAA-MM.txt` → competência; qualquer outro nome (histórico, último
/// visto, rascunho) não é um mês fechado.
fn mes_fechado_do_nome(nome: &str) -> Option<parser::Competencia> {
    let (ano, mes) = nome.strip_suffix(".txt")?.split_once('-')?;
    if ano.len() != 4 || mes.len() != 2 || !ano.bytes().chain(mes.bytes()).all(|b| b.is_ascii_digit()) {
        return None;
    }
    let numero: usize = mes.parse().ok()?;
    let sigla = crate::scanner::descoberta::MESES.get(numero.checked_sub(1)?)?;
    Some(parser::Competencia { ano: ano.parse().ok()?, mes: (*sigla).to_string() })
}

/// `true` quando `arquivo` é um arquivo mensal fechado (`AAAA-MM.txt`) dentro de `dir`.
pub fn eh_arquivo_mensal(dir: &Path, arquivo: &Path) -> bool {
    arquivo.parent() == Some(dir)
        && arquivo.file_name().and_then(|n| n.to_str()).and_then(mes_fechado_do_nome).is_some()
}

/// Os meses congelados em `dir`, do mais antigo ao mais novo.
pub fn meses_fechados(dir: &Path) -> Vec<parser::Competencia> {
    let Ok(entradas) = fs::read_dir(dir) else { return Vec::new() };
    let mut achados: Vec<(String, parser::Competencia)> = entradas
        .filter_map(Result::ok)
        .filter(|e| e.file_type().is_ok_and(|t| t.is_file()))
        .filter_map(|e| {
            let nome = e.file_name().into_string().ok()?;
            let comp = mes_fechado_do_nome(&nome)?;
            Some((nome, comp))
        })
        .collect();
    achados.sort_by(|a, b| a.0.cmp(&b.0));
    achados.into_iter().map(|(_, c)| c).collect()
}

pub fn mes_ja_fechado(dir: &Path, comp: &parser::Competencia) -> bool {
    arquivo_do_mes(dir, Some(comp)).is_file()
}

// ----------------------------------------------------- última versão vista

fn caminho_ultimo_visto(dir: &Path) -> PathBuf {
    dir.join(ARQ_ULTIMO_VISTO)
}

/// A última versão que o app viu — nunca é fonte de verdade (quem manda é
/// sempre o arquivo do usuário), só serve para saber o que arquivar
/// quando a mudança veio de fora. Porte de `lerUltimoVisto`.
pub fn ler_ultimo_visto(dir: &Path) -> Option<String> {
    ler_texto(&caminho_ultimo_visto(dir))
}

fn gravar_ultimo_visto(dir: &Path, texto: &str) {
    if let Err(e) = gravar_texto(&caminho_ultimo_visto(dir), texto) {
        tracing::warn!("falha ao gravar último visto em {}: {e}", caminho_ultimo_visto(dir).display());
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct RegistroMudanca {
    pub arquivado: Option<PathBuf>,
    pub mes_fechado: Option<PathBuf>,
    pub falha_fechar_mes: Option<String>,
}

/// Arquiva a versão anterior e fecha o mês se a competência virou,
/// sem atualizar ainda o último visto (usado na gravação antes de escrever).
pub fn arquivar_e_fechar(dir: &Path, anterior: Option<&str>, novo: &str, agora: DateTime<Local>) -> RegistroMudanca {
    let mut resultado = RegistroMudanca::default();

    if let Some(anterior) = anterior {
        if !anterior.is_empty() && anterior != novo {
            let comp_anterior = parser::competencia_de(anterior);
            let comp_nova = parser::competencia_de(novo);
            resultado.arquivado = arquivar_versao(dir, anterior, comp_anterior.as_ref(), "", agora);

            let virou = match (&comp_anterior, &comp_nova) {
                (Some(a), Some(b)) => a.ano != b.ano || a.mes != b.mes,
                _ => false,
            };
            if virou {
                match fechar_mes(dir, anterior, comp_anterior.as_ref()) {
                    Ok(caminho) => resultado.mes_fechado = caminho,
                    Err(e) => {
                        let alvo = arquivo_do_mes(dir, comp_anterior.as_ref());
                        tracing::warn!("falha ao fechar mês anterior em {}: {e}", alvo.display());
                        resultado.falha_fechar_mes =
                            Some(format!("não foi possível fechar o mês anterior em {}: {e}", alvo.display()));
                    }
                }
            }
        }
    }

    resultado
}

/// O ritual antes de qualquer mudança: arquiva a versão anterior, congela
/// o mês se a competência virou, e passa a considerar a nova como
/// conhecida. Chamado tanto quando a mudança veio do app quanto de fora.
/// Porte de `registrarMudanca` (`anotacoes-disco.js:248-264`).
pub fn registrar_mudanca(dir: &Path, anterior: Option<&str>, novo: &str, agora: DateTime<Local>) -> RegistroMudanca {
    let resultado = arquivar_e_fechar(dir, anterior, novo, agora);
    if resultado.falha_fechar_mes.is_none() {
        gravar_ultimo_visto(dir, novo);
    }
    resultado
}

// ------------------------------------------------------------ ler e gravar

#[derive(Debug, Clone, Default)]
pub struct LeituraResultado {
    pub ok: bool,
    pub erro: Option<String>,
    pub nome: Option<String>,
    pub doc: Option<Documento>,
    pub assinatura: Option<String>,
    pub mes_fechado: Option<PathBuf>,
}

/// Lê o arquivo vivo. Registra a leitura como "mudança vinda de fora"
/// quando o conteúdo difere do último visto — o caso de o usuário ter
/// editado no Bloco de Notas com o app fechado, inclusive virando o mês.
/// Porte de `ler` (`anotacoes-disco.js:273-287`).
pub fn ler(dir: &Path, arquivo: &Path, agora: DateTime<Local>) -> LeituraResultado {
    let Some(texto) = ler_texto(arquivo) else {
        return LeituraResultado { erro: Some("não foi possível ler o arquivo".to_string()), ..Default::default() };
    };

    let eh_arquivo_mensal = eh_arquivo_mensal(dir, arquivo);
    let mes_fechado = if eh_arquivo_mensal {
        None
    } else {
        let registro = registrar_mudanca(dir, ler_ultimo_visto(dir).as_deref(), &texto, agora);
        registro.mes_fechado
    };
    let doc = parser::analisar(&texto);

    LeituraResultado {
        ok: true,
        erro: None,
        nome: arquivo.file_name().map(|n| n.to_string_lossy().into_owned()),
        assinatura: Some(assinatura(arquivo)),
        doc: Some(doc),
        mes_fechado,
    }
}

#[derive(Debug, Clone)]
pub enum GravarResultado {
    /// Trava de integridade: o texto tem que sobreviver ao próprio
    /// parser — se não sobrevive, algo está errado e gravar arriscaria
    /// corromper o arquivo do usuário.
    FalhaIntegridade,
    /// Trava do vazio: o único estrago irreversível de verdade.
    RecusadoVazio,
    /// Trava do conflito: o arquivo mudou por fora depois que o app leu.
    /// A versão do app foi guardada em histórico, nenhum lado se perde.
    Conflito {
        texto_atual: String,
        assinatura: String,
        guardado: Option<PathBuf>,
    },
    SemMudanca {
        assinatura: String,
    },
    Ok {
        assinatura: String,
        /// Caminho onde a versão anterior foi arquivada — só bookkeeping
        /// (o `historico/` em disco é o efeito que importa); o app
        /// original também não exibe isso no sucesso, só no conflito
        /// (`guardado`, acima).
        #[cfg(test)]
        arquivado: Option<PathBuf>,
        mes_fechado: Option<PathBuf>,
    },
    ErroEscrita(String),
}

/// Grava o arquivo vivo, com as quatro travas descritas no topo do
/// módulo. `assinatura_esperada` é a que a UI recebeu na última leitura —
/// diferente da que está no disco significa que alguém mexeu no meio do
/// caminho. Porte de `gravar` (`anotacoes-disco.js:297-352`).
pub fn gravar(
    dir: &Path,
    arquivo: &Path,
    texto: &str,
    assinatura_esperada: Option<&str>,
    agora: DateTime<Local>,
) -> GravarResultado {
    if parser::renderizar(&parser::analisar(texto)) != texto {
        return GravarResultado::FalhaIntegridade;
    }

    let texto_atual = ler_texto(arquivo);
    let assinatura_atual = assinatura(arquivo);

    if texto.trim().is_empty() {
        if let Some(atual) = &texto_atual {
            if !atual.trim().is_empty() {
                return GravarResultado::RecusadoVazio;
            }
        }
    }

    if let Some(esperada) = assinatura_esperada {
        if !esperada.is_empty() && !assinatura_atual.is_empty() && esperada != assinatura_atual {
            let guardado =
                arquivar_versao(dir, texto, parser::analisar(texto).competencia.as_ref(), "versao-do-app", agora);
            if !eh_arquivo_mensal(dir, arquivo) {
                registrar_mudanca(dir, ler_ultimo_visto(dir).as_deref(), texto_atual.as_deref().unwrap_or(""), agora);
            }
            return GravarResultado::Conflito {
                texto_atual: texto_atual.unwrap_or_default(),
                assinatura: assinatura_atual,
                guardado,
            };
        }
    }

    if texto_atual.as_deref() == Some(texto) {
        return GravarResultado::SemMudanca { assinatura: assinatura_atual };
    }

    let eh_arquivo_mensal = eh_arquivo_mensal(dir, arquivo);
    let registro = if eh_arquivo_mensal {
        let mut reg = RegistroMudanca::default();
        if let Some(atual) = texto_atual.as_deref() {
            if !atual.is_empty() && atual != texto {
                let comp = parser::competencia_de(atual);
                reg.arquivado = arquivar_versao(dir, atual, comp.as_ref(), "", agora);
            }
        }
        reg
    } else {
        arquivar_e_fechar(dir, texto_atual.as_deref(), texto, agora)
    };

    if let Some(atual) = texto_atual.as_deref() {
        if !atual.is_empty() && atual != texto && registro.arquivado.is_none() {
            return GravarResultado::ErroEscrita(
                "não foi possível arquivar a versão anterior; edição não gravada".to_string(),
            );
        }
    }

    if let Some(falha) = registro.falha_fechar_mes {
        return GravarResultado::ErroEscrita(falha);
    }

    // No LUGAR, nunca por rename — ver aviso no topo do módulo.
    if let Err(e) = gravar_no_lugar(arquivo, texto) {
        return GravarResultado::ErroEscrita(e.to_string());
    }

    if !eh_arquivo_mensal {
        gravar_ultimo_visto(dir, texto);
    }

    GravarResultado::Ok {
        assinatura: assinatura(arquivo),
        #[cfg(test)]
        arquivado: registro.arquivado,
        mes_fechado: registro.mes_fechado,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    fn agora() -> DateTime<Local> {
        Local.with_ymd_and_hms(2026, 9, 14, 12, 0, 0).unwrap()
    }

    #[test]
    fn meses_fechados_lista_so_arquivos_ano_mes_em_ordem() {
        let tmp = tempfile::tempdir().unwrap();
        for n in ["2026-10.txt", "2025-12.txt", "2026-02.txt"] {
            fs::write(tmp.path().join(n), "x").unwrap();
        }
        let r = meses_fechados(tmp.path());
        let pares: Vec<(i32, &str)> = r.iter().map(|c| (c.ano, c.mes.as_str())).collect();
        assert_eq!(pares, vec![(2025, "DEZ"), (2026, "FEV"), (2026, "OUT")]);
    }

    #[test]
    fn meses_fechados_ignora_historico_ultimo_visto_e_nomes_estranhos() {
        let tmp = tempfile::tempdir().unwrap();
        fs::create_dir_all(tmp.path().join("historico").join("2026-10")).unwrap();
        fs::create_dir_all(tmp.path().join("2026-09.txt")).unwrap();
        for n in [
            "ultimo-visto.txt",
            "2026-13.txt",
            "2026-00.txt",
            "26-10.txt",
            "2026-10.bak",
            "2026-1.txt",
            "sem-competencia.txt",
            "2026-10.txt",
        ] {
            fs::write(tmp.path().join(n), "x").unwrap();
        }
        let r = meses_fechados(tmp.path());
        assert_eq!(r, vec![parser::Competencia { ano: 2026, mes: "OUT".to_string() }]);
        assert!(meses_fechados(&tmp.path().join("nao-existe")).is_empty());
    }

    #[test]
    fn assinatura_de_arquivo_ausente_e_vazia() {
        assert_eq!(assinatura(Path::new("Z:/nao/existe.txt")), "");
    }

    #[test]
    fn assinatura_muda_quando_o_conteudo_muda() {
        let tmp = tempfile::tempdir().unwrap();
        let arq = tmp.path().join("a.txt");
        fs::write(&arq, "um").unwrap();
        let a1 = assinatura(&arq);
        fs::write(&arq, "outro tamanho diferente").unwrap();
        let a2 = assinatura(&arq);
        assert_ne!(a1, a2);
    }

    #[test]
    fn gravar_no_lugar_preserva_o_arquivo_e_atualiza_o_conteudo() {
        let tmp = tempfile::tempdir().unwrap();
        let arq = tmp.path().join("vivo.txt");
        fs::write(&arq, "velho").unwrap();
        gravar_no_lugar(&arq, "novo conteudo").unwrap();
        assert_eq!(fs::read_to_string(&arq).unwrap(), "novo conteudo");
    }

    #[test]
    fn ler_arquivo_ausente_devolve_erro_sem_lancar() {
        let tmp = tempfile::tempdir().unwrap();
        let r = ler(tmp.path(), &tmp.path().join("nao-existe.txt"), agora());
        assert!(!r.ok);
        assert!(r.erro.is_some());
    }

    #[test]
    fn ler_arquivo_existente_devolve_texto_e_assinatura() {
        let tmp = tempfile::tempdir().unwrap();
        let arq = tmp.path().join("vivo.txt");
        fs::write(&arq, "1) Água\n").unwrap();

        let r = ler(tmp.path(), &arq, agora());
        assert!(r.ok);
        assert!(r.assinatura.is_some());
        assert_eq!(r.doc.unwrap().itens.len(), 1);
    }

    #[test]
    fn gravar_primeira_vez_cria_o_arquivo_sem_assinatura_esperada() {
        let tmp = tempfile::tempdir().unwrap();
        let arq = tmp.path().join("vivo.txt");
        let r = gravar(tmp.path(), &arq, "1) Água\n", None, agora());
        assert!(matches!(r, GravarResultado::Ok { .. }));
        assert_eq!(fs::read_to_string(&arq).unwrap(), "1) Água\n");
    }

    #[test]
    fn gravar_com_mesmo_conteudo_e_sem_mudanca_e_nao_reescreve() {
        let tmp = tempfile::tempdir().unwrap();
        let arq = tmp.path().join("vivo.txt");
        gravar(tmp.path(), &arq, "1) Água\n", None, agora());
        let assinatura_1 = assinatura(&arq);

        let r = gravar(tmp.path(), &arq, "1) Água\n", Some(&assinatura_1), agora());
        assert!(matches!(r, GravarResultado::SemMudanca { .. }));
    }

    #[test]
    fn gravar_que_esvaziaria_arquivo_com_conteudo_e_recusado() {
        let tmp = tempfile::tempdir().unwrap();
        let arq = tmp.path().join("vivo.txt");
        fs::write(&arq, "1) Água\n").unwrap();

        let r = gravar(tmp.path(), &arq, "", None, agora());
        assert!(matches!(r, GravarResultado::RecusadoVazio));
        assert_eq!(fs::read_to_string(&arq).unwrap(), "1) Água\n", "conteúdo original deve sobreviver à recusa");
    }

    #[test]
    fn gravar_esvaziando_arquivo_ja_vazio_e_permitido() {
        let tmp = tempfile::tempdir().unwrap();
        let arq = tmp.path().join("vivo.txt");
        fs::write(&arq, "").unwrap();

        let r = gravar(tmp.path(), &arq, "", None, agora());
        assert!(!matches!(r, GravarResultado::RecusadoVazio));
    }

    #[test]
    fn gravar_com_assinatura_desatualizada_devolve_conflito_e_preserva_o_disco() {
        let tmp = tempfile::tempdir().unwrap();
        let arq = tmp.path().join("vivo.txt");
        gravar(tmp.path(), &arq, "1) Água\n", None, agora());
        let assinatura_lida = assinatura(&arq);

        // Alguém mudou o arquivo por fora depois da leitura.
        std::thread::sleep(std::time::Duration::from_millis(10));
        fs::write(&arq, "1) Água\n2) Luz\n").unwrap();

        let r = gravar(tmp.path(), &arq, "1) Água FALTA\n", Some(&assinatura_lida), agora());
        match r {
            GravarResultado::Conflito { texto_atual, .. } => {
                assert_eq!(texto_atual, "1) Água\n2) Luz\n");
            }
            outro => panic!("esperava conflito, veio {outro:?}"),
        }
        assert_eq!(
            fs::read_to_string(&arq).unwrap(),
            "1) Água\n2) Luz\n",
            "gravação em conflito nunca sobrescreve o disco"
        );
    }

    #[test]
    fn gravar_arquiva_a_versao_anterior_antes_de_sobrescrever() {
        let tmp = tempfile::tempdir().unwrap();
        let arq = tmp.path().join("vivo.txt");
        gravar(tmp.path(), &arq, "SET26\n1) Água\n", None, agora());

        let r = gravar(tmp.path(), &arq, "SET26\n1) Água OK\n", None, agora());
        let GravarResultado::Ok { arquivado, .. } = r else { panic!("esperava Ok") };
        assert!(arquivado.is_some());
        assert_eq!(fs::read_to_string(arquivado.unwrap()).unwrap(), "SET26\n1) Água\n");
    }

    #[test]
    fn virada_de_mes_congela_o_conteudo_anterior_em_arquivo_proprio() {
        let tmp = tempfile::tempdir().unwrap();
        let arq = tmp.path().join("vivo.txt");
        gravar(tmp.path(), &arq, "SET26\n1) Água OK\n", None, agora());

        let r = gravar(tmp.path(), &arq, "OUT26\n1) Água\n", None, agora());
        let GravarResultado::Ok { mes_fechado, .. } = r else { panic!("esperava Ok") };
        let fechado = mes_fechado.expect("mês deveria ter fechado");
        assert_eq!(fs::read_to_string(fechado).unwrap(), "SET26\n1) Água OK\n");
    }

    #[test]
    fn versoes_lista_da_mais_recente_para_a_mais_antiga() {
        let tmp = tempfile::tempdir().unwrap();
        let comp = Some(parser::Competencia { ano: 2026, mes: "SET".to_string() });
        let pasta = pasta_historico(tmp.path(), comp.as_ref());
        fs::create_dir_all(&pasta).unwrap();
        fs::write(pasta.join("2026-09-01 000000.txt"), "a").unwrap();
        fs::write(pasta.join("2026-09-02 000000.txt"), "b").unwrap();

        let v = versoes(tmp.path(), comp.as_ref());
        assert_eq!(v.len(), 2);
        assert!(v[0].nome.starts_with("2026-09-02"));
    }

    #[test]
    fn versoes_sem_historico_devolve_lista_vazia() {
        let tmp = tempfile::tempdir().unwrap();
        assert!(versoes(tmp.path(), None).is_empty());
    }

    #[test]
    fn podar_remove_so_o_excedente_mais_antigo_pelo_nome() {
        let tmp = tempfile::tempdir().unwrap();
        for i in 1..=5 {
            fs::write(tmp.path().join(format!("2026-09-01 10000{i}.txt")), "x").unwrap();
        }
        podar(tmp.path(), 3);

        let restantes: Vec<String> = fs::read_dir(tmp.path())
            .unwrap()
            .filter_map(|e| e.ok())
            .map(|e| e.file_name().into_string().unwrap())
            .collect();
        assert_eq!(restantes.len(), 4);
        assert!(restantes.contains(&"2026-09-01 100001.txt".to_string()), "a primeira do dia é protegida");
        assert!(!restantes.contains(&"2026-09-01 100002.txt".to_string()), "o segundo arquivo foi podado");
        assert!(restantes.contains(&"2026-09-01 100005.txt".to_string()), "a mais recente sobrevive");
    }

    #[test]
    fn podar_com_40_nomes_protege_primeira_de_cada_dia() {
        let tmp = tempfile::tempdir().unwrap();
        // Dia 16: 8 arquivos
        for i in 1..=8 {
            fs::write(tmp.path().join(format!("2026-09-16 1000{:02}.txt", i)), "x").unwrap();
        }
        // Dia 17: 7 arquivos
        for i in 1..=7 {
            fs::write(tmp.path().join(format!("2026-09-17 1000{:02}.txt", i)), "x").unwrap();
        }
        // Dia 18: 25 arquivos
        for i in 1..=25 {
            fs::write(tmp.path().join(format!("2026-09-18 1000{:02}.txt", i)), "x").unwrap();
        }

        podar(tmp.path(), 30);

        let restantes: Vec<String> = fs::read_dir(tmp.path())
            .unwrap()
            .filter_map(|e| e.ok())
            .map(|e| e.file_name().into_string().unwrap())
            .collect();

        assert!(restantes.len() <= 33);
        assert!(restantes.contains(&"2026-09-16 100001.txt".to_string()), "primeira do dia 16 deve sobreviver");
        assert!(restantes.contains(&"2026-09-17 100001.txt".to_string()), "primeira do dia 17 deve sobreviver");
        assert!(restantes.contains(&"2026-09-18 100001.txt".to_string()), "primeira do dia 18 deve sobreviver");
    }

    #[test]
    fn chave_mes_sem_competencia_e_gaveta_propria() {
        assert_eq!(chave_mes(None), "sem-competencia");
    }

    #[test]
    fn chave_mes_com_competencia_e_ano_mes_numerico() {
        let c = parser::Competencia { ano: 2026, mes: "SET".to_string() };
        assert_eq!(chave_mes(Some(&c)), "2026-09");
    }

    #[test]
    fn registrar_mudanca_sem_anterior_so_grava_ultimo_visto() {
        let tmp = tempfile::tempdir().unwrap();
        let r = registrar_mudanca(tmp.path(), None, "1) Água\n", agora());
        assert_eq!(r, RegistroMudanca::default());
        assert_eq!(ler_ultimo_visto(tmp.path()).as_deref(), Some("1) Água\n"));
    }

    #[test]
    fn registrar_mudanca_com_anterior_igual_ao_novo_nao_arquiva() {
        let tmp = tempfile::tempdir().unwrap();
        let r = registrar_mudanca(tmp.path(), Some("1) Água\n"), "1) Água\n", agora());
        assert_eq!(r.arquivado, None);
    }

    #[test]
    #[allow(clippy::permissions_set_readonly_false)]
    fn erro_de_escrita_preserva_ultimo_visto_anterior() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("historico");
        fs::create_dir_all(&dir).unwrap();
        let arq = tmp.path().join("contas.txt");

        let texto_ant = "versao 1";
        fs::write(&arq, texto_ant).unwrap();
        gravar_ultimo_visto(&dir, texto_ant);

        // Torna o arquivo somente leitura para forçar ErroEscrita
        let mut perms = fs::metadata(&arq).unwrap().permissions();
        perms.set_readonly(true);
        fs::set_permissions(&arq, perms).unwrap();

        let res = gravar(&dir, &arq, "versao 2 que vai falhar", Some(&assinatura(&arq)), agora());
        assert!(matches!(res, GravarResultado::ErroEscrita(_)));

        // O último visto gravado ainda deve ser a versao 1
        assert_eq!(ler_ultimo_visto(&dir).as_deref(), Some(texto_ant));

        // Restaura permissão para limpeza do tempdir
        let mut perms = fs::metadata(&arq).unwrap().permissions();
        perms.set_readonly(false);
        let _ = fs::set_permissions(&arq, perms);
    }

    #[test]
    fn dir_apontando_para_arquivo_regular_recusa_gravacao_ao_falhar_arquivamento() {
        let tmp = tempfile::tempdir().unwrap();
        let dir_invalido = tmp.path().join("arquivo_que_bloqueia_pasta");
        fs::write(&dir_invalido, "bloqueio").unwrap();

        let arq = tmp.path().join("vivo.txt");
        fs::write(&arq, "1) Água\n").unwrap();
        let ass = assinatura(&arq);

        let r = gravar(&dir_invalido, &arq, "1) Água OK\n", Some(&ass), agora());
        match r {
            GravarResultado::ErroEscrita(msg) => {
                assert!(msg.contains("não foi possível arquivar a versão anterior"));
            }
            outro => panic!("esperava ErroEscrita, veio {outro:?}"),
        }
        assert_eq!(fs::read_to_string(&arq).unwrap(), "1) Água\n", "arquivo original não deve ter sido sobrescrito");
    }

    #[test]
    fn falha_ao_fechar_mes_em_registrar_mudanca_e_ler_preserva_ultimo_visto_e_permite_retentativa() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("dados");
        fs::create_dir_all(&dir).unwrap();
        let arq = tmp.path().join("vivo.txt");

        let texto_set = "SET26\n1) Água OK\n";
        let texto_out = "OUT26\n1) Água\n";
        fs::write(&arq, texto_set).unwrap();
        let leitura_1 = ler(&dir, &arq, agora());
        assert!(leitura_1.ok);
        assert_eq!(ler_ultimo_visto(&dir).as_deref(), Some(texto_set));

        // Cria diretório no caminho de `2026-09.txt` para forçar erro ao congelar o mês.
        let bloqueio = dir.join("2026-09.txt");
        fs::create_dir_all(&bloqueio).unwrap();

        fs::write(&arq, texto_out).unwrap();
        let leitura_2 = ler(&dir, &arq, agora());
        assert!(leitura_2.ok);
        assert_eq!(leitura_2.mes_fechado, None);
        assert_eq!(
            ler_ultimo_visto(&dir).as_deref(),
            Some(texto_set),
            "ultimo-visto não pode avançar quando fechar_mes falha na virada via ler/registrar_mudanca"
        );

        let reg = registrar_mudanca(&dir, Some(texto_set), texto_out, agora());
        assert_eq!(reg.mes_fechado, None);
        assert!(reg.falha_fechar_mes.is_some(), "deve sinalizar falha ao fechar o mês");
        assert_eq!(
            ler_ultimo_visto(&dir).as_deref(),
            Some(texto_set),
            "registrar_mudanca direto também deve preservar ultimo-visto quando fechar_mes falha"
        );

        // Quando o bloqueio é removido, a próxima leitura consegue fechar setembro e avançar ultimo-visto.
        fs::remove_dir(&bloqueio).unwrap();
        let leitura_3 = ler(&dir, &arq, agora());
        assert!(leitura_3.ok);
        let fechado = leitura_3.mes_fechado.expect("na retentativa após desbloqueio, setembro deve congelar");
        assert_eq!(fs::read_to_string(fechado).unwrap(), texto_set);
        assert_eq!(ler_ultimo_visto(&dir).as_deref(), Some(texto_out));
    }

    #[test]
    fn falha_ao_fechar_mes_em_gravar_retorna_erro_escrita_sem_tocar_vivo_nem_ultimo_visto() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("dados");
        fs::create_dir_all(&dir).unwrap();
        let arq = tmp.path().join("vivo.txt");

        let texto_set = "SET26\n1) Água OK\n";
        let texto_out = "OUT26\n1) Água\n";
        let r1 = gravar(&dir, &arq, texto_set, None, agora());
        assert!(matches!(r1, GravarResultado::Ok { .. }));
        let ass_set = assinatura(&arq);
        assert_eq!(ler_ultimo_visto(&dir).as_deref(), Some(texto_set));

        // Cria diretório no caminho de `2026-09.txt` para forçar erro ao congelar o mês.
        let bloqueio = dir.join("2026-09.txt");
        fs::create_dir_all(&bloqueio).unwrap();

        let r2 = gravar(&dir, &arq, texto_out, Some(&ass_set), agora());
        match &r2 {
            GravarResultado::ErroEscrita(msg) => {
                assert!(msg.contains("não foi possível fechar o mês anterior"), "mensagem inesperada: {msg}");
            }
            outro => panic!("gravar na virada com falha ao fechar mês deve devolver ErroEscrita, veio {outro:?}"),
        }
        assert_eq!(fs::read_to_string(&arq).unwrap(), texto_set, "arquivo vivo não pode ser sobrescrito");
        assert_eq!(
            ler_ultimo_visto(&dir).as_deref(),
            Some(texto_set),
            "ultimo-visto não pode avançar quando gravar falha ao fechar o mês"
        );

        // Após desbloquear, a gravação funciona, fecha setembro e avança o último visto.
        fs::remove_dir(&bloqueio).unwrap();
        let r3 = gravar(&dir, &arq, texto_out, Some(&ass_set), agora());
        match r3 {
            GravarResultado::Ok { mes_fechado, .. } => {
                let fechado = mes_fechado.expect("mês anterior deveria congelar após desbloqueio");
                assert_eq!(fs::read_to_string(fechado).unwrap(), texto_set);
            }
            outro => panic!("esperava Ok após desbloqueio, veio {outro:?}"),
        }
        assert_eq!(fs::read_to_string(&arq).unwrap(), texto_out);
        assert_eq!(ler_ultimo_visto(&dir).as_deref(), Some(texto_out));
    }

    #[test]
    fn conflito_em_mes_fechado_nao_mexe_no_ultimo_visto() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("dados");
        fs::create_dir_all(&dir).unwrap();

        let texto_vivo = "OUT26\n1) Água\n";
        let texto_fechado = "SET26\n1) Água OK\n";
        let arq_vivo = tmp.path().join("vivo.txt");
        fs::write(&arq_vivo, texto_vivo).unwrap();
        assert!(ler(&dir, &arq_vivo, agora()).ok);
        assert_eq!(ler_ultimo_visto(&dir).as_deref(), Some(texto_vivo));

        let arq_fechado = dir.join("2026-09.txt");
        fs::write(&arq_fechado, texto_fechado).unwrap();
        assert!(eh_arquivo_mensal(&dir, &arq_fechado));

        let resultado = gravar(&dir, &arq_fechado, "SET26\n1) Luz\n", Some("assinatura-antiga"), agora());
        assert!(
            matches!(resultado, GravarResultado::Conflito { .. }),
            "assinatura divergente em mês fechado deve retornar Conflito, veio {resultado:?}"
        );
        assert_eq!(
            ler_ultimo_visto(&dir).as_deref(),
            Some(texto_vivo),
            "conflito ao gravar mês fechado não pode sobrescrever ultimo-visto do mês vivo"
        );
        assert!(!dir.join("2026-10.txt").exists(), "conflito ao gravar mês fechado não pode congelar o mês vivo");
    }
}
