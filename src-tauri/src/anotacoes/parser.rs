//! Parser/editor puro do arquivo de anotações que o usuário mantém a mão,
//! no Bloco de Notas, fora do app ("Vencimento Contas Administração Casa
//! <ano>.txt"). Porte byte-a-byte de `anotacoes.js`.
//!
//! O CONTRATO QUE GOVERNA TUDO AQUI: `renderizar(analisar(txt)) == txt`,
//! sempre, sem exceção. Enquanto essa igualdade vale, abrir o app nunca
//! pode danificar o arquivo do usuário — é o único módulo do projeto que
//! escreve num arquivo que também é editado à mão por fora. A regra de
//! ouro da reescrita: o app só toca em linhas que reconheceu como item, e
//! dentro delas só no token de status. Todo o resto — linhas em branco,
//! separador, área livre, texto solto — volta do jeito exato que veio.
//! "Não entendi" nunca autoriza "então eu reformato".
//!
//! Diferença deliberada do original: `valor` aqui é `Option<i64>` em
//! centavos (nunca `f64`), mesma regra de dinheiro do resto do projeto —
//! o original guardava float porque nunca cruza a fronteira de um cálculo
//! financeiro real, só é lido/escrito de volta como texto, mas manter o
//! tipo consistente evita reintroduzir a classe de bug que centavos existe
//! para eliminar.

use std::sync::LazyLock;

use chrono::{Datelike, NaiveDate};
use regex::Regex;
use serde::{Deserialize, Serialize};

use crate::scanner::descoberta::MESES;

// -------------------------------------------------------------- domínio

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Status {
    Ok,
    Falta,
    Parcial,
}

impl Status {
    fn token(self) -> &'static str {
        match self {
            Status::Ok => "OK",
            Status::Falta => "FALTA",
            Status::Parcial => "PARCIAL",
        }
    }

    fn de_token(token: &str) -> Option<Status> {
        match token.to_uppercase().as_str() {
            "OK" => Some(Status::Ok),
            "FALTA" => Some(Status::Falta),
            "PARCIAL" => Some(Status::Parcial),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Linha {
    pub texto: String,
    /// Terminador desta linha especificamente (`"\r\n"`, `"\n"` ou `""`
    /// na última linha sem quebra) — guardar por linha, não "o EOL do
    /// arquivo", é o que faz o round-trip valer de graça mesmo num
    /// arquivo com CRLF/LF misturado (edição em dois programas
    /// diferentes).
    pub fim: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Marca {
    inicio: usize,
    fim: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Parcela {
    pub atual: u32,
    pub total: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Competencia {
    pub ano: i32,
    pub mes: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Item {
    pub linha: usize,
    pub numero: u32,
    pub destaque: bool,
    pub nome: String,
    pub texto_editavel: String,
    pub parcela: Option<Parcela>,
    pub dia: Option<u32>,
    pub valor_centavos: Option<i64>,
    pub status: Option<Status>,
    pub ambiguo: bool,
    marca: Option<Marca>,
    marca_parcela: Option<Marca>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Documento {
    pub eol: String,
    pub linhas: Vec<Linha>,
    pub separador: Option<usize>,
    pub competencia: Option<Competencia>,
    pub itens: Vec<Item>,
    pub livre: String,
}

fn separador_padrao() -> String {
    "_".repeat(66)
}

// ---------------------------------------------------------------- linhas

/// Separa preservando o terminador de CADA linha individualmente — ver
/// doc do campo `Linha::fim`. Porte de `separarLinhas` (`anotacoes.js:83-94`).
fn separar_linhas(texto: &str) -> Vec<Linha> {
    let bytes = texto.as_bytes();
    let mut linhas = Vec::new();
    let mut inicio = 0usize;
    let mut i = 0usize;
    while i < bytes.len() {
        match bytes[i] {
            b'\r' => {
                let fim = if bytes.get(i + 1) == Some(&b'\n') { "\r\n" } else { "\r" };
                linhas.push(Linha { texto: texto[inicio..i].to_string(), fim: fim.to_string() });
                i += fim.len();
                inicio = i;
            }
            b'\n' => {
                linhas.push(Linha { texto: texto[inicio..i].to_string(), fim: "\n".to_string() });
                i += 1;
                inicio = i;
            }
            _ => i += 1,
        }
    }
    if inicio < texto.len() {
        linhas.push(Linha { texto: texto[inicio..].to_string(), fim: String::new() });
    }
    linhas
}

/// Windows por padrão (arquivo novo, sem nenhuma linha ainda) — porte de
/// `eolDominante` (`anotacoes.js:96-105`).
fn eol_dominante(linhas: &[Linha]) -> String {
    let (mut crlf, mut lf) = (0u32, 0u32);
    for l in linhas {
        match l.fim.as_str() {
            "\r\n" => crlf += 1,
            "\n" => lf += 1,
            _ => {}
        }
    }
    // `crlf == 0 && lf == 0` (arquivo novo) também cai aqui: 0 >= 0.
    if crlf >= lf {
        "\r\n".to_string()
    } else {
        "\n".to_string()
    }
}

// ----------------------------------------------------------- competência

fn sem_acento_maiusculo(s: &str) -> String {
    crate::scanner::normalizacao::sem_acento(s).to_uppercase()
}

fn mes_por_extenso(palavra: &str) -> Option<&'static str> {
    match palavra {
        "JANEIRO" => Some("JAN"),
        "FEVEREIRO" => Some("FEV"),
        "MARCO" => Some("MAR"),
        "ABRIL" => Some("ABR"),
        "MAIO" => Some("MAI"),
        "JUNHO" => Some("JUN"),
        "JULHO" => Some("JUL"),
        "AGOSTO" => Some("AGO"),
        "SETEMBRO" => Some("SET"),
        "OUTUBRO" => Some("OUT"),
        "NOVEMBRO" => Some("NOV"),
        "DEZEMBRO" => Some("DEZ"),
        _ => None,
    }
}

// Os dois estilos de cabeçalho; `ler_competencia` e `trocar_mes_na_linha` leem pelo mesmo padrão.
static RE_EXTENSO: LazyLock<Regex> = LazyLock::new(|| match Regex::new(r"\b(\d{4})\s+([A-Z]+)\b") {
    Ok(r) => r,
    Err(_) => unreachable!(),
});
static RE_CURTO: LazyLock<Regex> = LazyLock::new(|| match Regex::new(r"\b([A-Z]{3})\s*(\d{2})\b") {
    Ok(r) => r,
    Err(_) => unreachable!(),
});

/// Lê a competência do cabeçalho. `None` quando não reconhece — o app
/// prefere não saber o mês a exibir um mês errado. Porte de
/// `lerCompetencia` (`anotacoes.js:117-133`).
pub fn ler_competencia(texto: &str) -> Option<Competencia> {
    let t = sem_acento_maiusculo(texto);

    for c in RE_EXTENSO.captures_iter(&t) {
        if let Some(mes) = mes_por_extenso(&c[2]) {
            if let Ok(ano) = c[1].parse() {
                return Some(Competencia { ano, mes: mes.to_string() });
            }
        }
    }

    for c in RE_CURTO.captures_iter(&t) {
        if MESES.contains(&&c[1]) {
            if let Ok(aa) = c[2].parse::<i32>() {
                return Some(Competencia { ano: 2000 + aa, mes: c[1].to_string() });
            }
        }
    }

    None
}

/// Extrai a competência da primeira linha não vazia sem alocar `Vec<Linha>`
/// nem parsear o documento inteiro.
pub fn competencia_de(texto: &str) -> Option<Competencia> {
    texto.lines().find(|l| !l.trim().is_empty()).and_then(ler_competencia)
}

// ----------------------------------------------------------------- itens

/// Um valor só é "o valor do item" quando é o único da linha — nunca
/// fabricar número financeiro (mesma regra para dia). Porte de
/// `unicoOuNulo` (`anotacoes.js:144-147`).
fn unico_ou_nulo<T: PartialEq + Clone>(valores: &[T]) -> Option<T> {
    let mut distintos: Vec<T> = Vec::new();
    for v in valores {
        if !distintos.contains(v) {
            distintos.push(v.clone());
        }
    }
    if distintos.len() == 1 {
        distintos.pop()
    } else {
        None
    }
}

pub const MAX_CENTAVOS: i64 = 1i64 << 53;

/// Converte "1.234,56" (sempre 2 casas depois da vírgula, garantido pelo
/// regex chamador) em centavos sem passar por `f64` — nunca arredondar
/// dinheiro que já chegou exato como texto.
fn texto_para_centavos(bruto: &str) -> Option<i64> {
    let sem_prefixo = bruto.trim().trim_start_matches("R$").trim();
    let sem_milhar = sem_prefixo.replace('.', "");
    let (inteiro, fracao) = sem_milhar.split_once(',')?;
    let inteiro: i64 = inteiro.parse().ok()?;
    let fracao: i64 = fracao.parse().ok()?;
    let c = inteiro.checked_mul(100)?.checked_add(fracao)?;
    if c > MAX_CENTAVOS {
        return None;
    }
    Some(c)
}

fn ler_valor(resto: &str) -> Option<i64> {
    static RE_VALOR: LazyLock<Regex> =
        LazyLock::new(|| match Regex::new(r"(?:R\$\s*)?\b\d{1,3}(?:\.\d{3})*,\d{2}\b") {
            Ok(r) => r,
            Err(_) => unreachable!(),
        });

    let achados: Vec<i64> = RE_VALOR.find_iter(resto).filter_map(|m| texto_para_centavos(m.as_str())).collect();
    if achados.is_empty() {
        None
    } else {
        unico_ou_nulo(&achados)
    }
}

fn ler_dia(resto: &str) -> Option<u32> {
    static RE_DIA: LazyLock<Regex> = LazyLock::new(|| match Regex::new(r"(?i)\bdia\s+(\d{1,2})\b") {
        Ok(r) => r,
        Err(_) => unreachable!(),
    });

    let achados: Vec<u32> =
        RE_DIA.captures_iter(resto).filter_map(|c| c[1].parse::<u32>().ok()).filter(|d| (1..=31).contains(d)).collect();
    if achados.is_empty() {
        None
    } else {
        unico_ou_nulo(&achados)
    }
}

struct LeituraStatus {
    status: Option<Status>,
    ambiguo: bool,
    marca: Option<Marca>,
}

/// Acha o token de status e ONDE ele começa (em bytes, relativo a
/// `resto`), para que a gravação seja cirúrgica — trocar OK por FALTA
/// mexe só nesses caracteres. Porte de `lerStatus` (`anotacoes.js:174-191`).
fn remover_trecho_e_espaco(texto: &str, mut ini: usize, mut fim: usize) -> String {
    if texto.as_bytes().get(ini.wrapping_sub(1)) == Some(&b' ') {
        ini -= 1;
    } else if texto.as_bytes().get(fim) == Some(&b' ') {
        fim += 1;
    }
    format!("{}{}", &texto[..ini], &texto[fim..])
}

fn re_fim_espacos() -> &'static Regex {
    static RE_FIM_ESPACOS: LazyLock<Regex> = LazyLock::new(|| match Regex::new(r"(\s*)$") {
        Ok(r) => r,
        Err(_) => unreachable!(),
    });
    &RE_FIM_ESPACOS
}

fn ler_parcela(resto: &str, deslocamento: usize) -> Option<(Parcela, Marca)> {
    static RE_PARCELA: LazyLock<Regex> = LazyLock::new(|| match Regex::new(r"\((\d{1,2})\s*/\s*(\d{1,2})\)") {
        Ok(r) => r,
        Err(_) => unreachable!(),
    });

    let mut achados = RE_PARCELA.captures_iter(resto).filter_map(|c| {
        let completo = c.get(0)?;
        let atual: u32 = c[1].parse().ok()?;
        let total: u32 = c[2].parse().ok()?;
        if !(2..=99).contains(&total) || atual > total {
            return None;
        }
        Some((
            Parcela { atual, total },
            Marca { inicio: deslocamento + completo.start(), fim: deslocamento + completo.end() },
        ))
    });

    let primeiro = achados.next()?;
    if achados.next().is_some() {
        return None;
    }
    Some(primeiro)
}

fn dentro_de_parenteses(texto: &str, pos_byte: usize) -> bool {
    let mut profundidade = 0usize;
    for &b in &texto.as_bytes()[..pos_byte.min(texto.len())] {
        match b {
            b'(' => profundidade += 1,
            b')' => profundidade = profundidade.saturating_sub(1),
            _ => {}
        }
    }
    profundidade > 0
}

fn dentro_parentetico_com_outro_texto(texto: &str, ini: usize, fim: usize) -> bool {
    let bytes = texto.as_bytes();
    let Some(abre) = bytes[..ini].iter().rposition(|&b| b == b'(' || b == b')') else {
        return false;
    };
    if bytes[abre] != b'(' {
        return false;
    }
    let Some(rel_fecha) = bytes[fim..].iter().position(|&b| b == b')' || b == b'(') else {
        return true;
    };
    if bytes[fim + rel_fecha] != b')' {
        return true;
    }
    let antes = texto[abre + 1..ini].trim();
    let depois = texto[fim..fim + rel_fecha].trim();
    !antes.is_empty() || !depois.is_empty()
}

fn ler_status(resto: &str, deslocamento: usize) -> LeituraStatus {
    static RE_STATUS: LazyLock<Regex> = LazyLock::new(|| match Regex::new(r"(?i)\b(OK|FALTA|PARCIAL)\b") {
        Ok(r) => r,
        Err(_) => unreachable!(),
    });

    let achados: Vec<(Status, usize, usize, bool)> = RE_STATUS
        .find_iter(resto)
        .filter(|m| !dentro_parentetico_com_outro_texto(resto, m.start(), m.end()))
        .filter_map(|m| {
            Status::de_token(m.as_str())
                .map(|s| (s, deslocamento + m.start(), deslocamento + m.end(), dentro_de_parenteses(resto, m.start())))
        })
        .collect();

    if achados.is_empty() {
        return LeituraStatus { status: None, ambiguo: false, marca: None };
    }

    let fora_paren: Vec<_> = achados.iter().copied().filter(|&(_, _, _, dentro)| !dentro).collect();
    let candidatos = if fora_paren.is_empty() { &achados } else { &fora_paren };

    let valores: Vec<Status> = candidatos.iter().map(|(s, _, _, _)| *s).collect();
    let distintos = unico_ou_nulo(&valores);
    match distintos {
        None => LeituraStatus { status: None, ambiguo: true, marca: None },
        Some(status) => {
            let &(_, inicio, fim, _) = candidatos.last().unwrap();
            LeituraStatus { status: Some(status), ambiguo: false, marca: Some(Marca { inicio, fim }) }
        }
    }
}

/// Porte de `lerNome` (`anotacoes.js:193-203`), preservando `:` internos quando há
/// marcador de vencimento (`: até dia X` / `: dia X`) ou valor separado por `:`.
fn ler_nome(resto: &str, marca: Option<Marca>, deslocamento: usize) -> String {
    static RE_VENCIMENTO: LazyLock<Regex> = LazyLock::new(|| match Regex::new(r"(?i):\s*(?:até\s+)?dia\s+\d{1,2}\b") {
        Ok(r) => r,
        Err(_) => unreachable!(),
    });
    static RE_VALOR_DOIS_PONTOS: LazyLock<Regex> =
        LazyLock::new(|| match Regex::new(r":\s*(?:R\$\s*)?\d{1,3}(?:\.\d{3})*,\d{2}\b") {
            Ok(r) => r,
            Err(_) => unreachable!(),
        });

    if let Some(m) = RE_VENCIMENTO.find(resto) {
        if m.start() > 0 {
            return resto[..m.start()].trim().to_string();
        }
    }

    if let Some(m) = RE_VALOR_DOIS_PONTOS.find(resto) {
        if m.start() > 0 {
            return resto[..m.start()].trim().to_string();
        }
    }

    if let Some(dois) = resto.find(':') {
        if dois > 0 {
            return resto[..dois].trim().to_string();
        }
    }

    match marca {
        None => resto.trim().to_string(),
        Some(m) => {
            let ini = m.inicio - deslocamento;
            let fim = m.fim - deslocamento;
            format!("{}{}", &resto[..ini], &resto[fim..]).trim().to_string()
        }
    }
}

// -------------------------------------------------------------- análise

static RE_ITEM: LazyLock<Regex> = LazyLock::new(|| match Regex::new(r"^(\s*)(\*?)\s*(\d{1,3})\)\s?(.*)$") {
    Ok(r) => r,
    Err(_) => unreachable!(),
});

fn re_item() -> &'static Regex {
    &RE_ITEM
}

static RE_SEPARADOR: LazyLock<Regex> = LazyLock::new(|| match Regex::new(r"^\s*_{5,}\s*$") {
    Ok(r) => r,
    Err(_) => unreachable!(),
});

fn re_separador() -> &'static Regex {
    &RE_SEPARADOR
}

fn analisar_linhas(linhas: Vec<Linha>) -> Documento {
    let eol = eol_dominante(&linhas);

    let separador = linhas.iter().position(|l| re_separador().is_match(&l.texto));

    let competencia = linhas.iter().find(|l| !l.texto.trim().is_empty()).and_then(|l| ler_competencia(&l.texto));

    let limite = separador.unwrap_or(linhas.len());
    let mut itens = Vec::new();
    for (i, linha) in linhas.iter().enumerate().take(limite) {
        let Some(m) = re_item().captures(&linha.texto) else { continue };
        let destaque = &m[2] == "*";
        let numero: u32 = match m[3].parse() {
            Ok(n) => n,
            Err(_) => continue,
        };
        let resto = m[4].to_string();
        let deslocamento = linha.texto.len() - resto.len();
        let leitura = ler_status(&resto, deslocamento);
        let parcela_lida = ler_parcela(&resto, deslocamento);
        let texto_editavel = match leitura.marca {
            None => resto.trim().to_string(),
            Some(marca) => remover_trecho_e_espaco(&resto, marca.inicio - deslocamento, marca.fim - deslocamento)
                .trim()
                .to_string(),
        };

        itens.push(Item {
            linha: i,
            numero,
            destaque,
            nome: ler_nome(&resto, leitura.marca, deslocamento),
            texto_editavel,
            parcela: parcela_lida.map(|(p, _)| p),
            dia: ler_dia(&resto),
            valor_centavos: ler_valor(&resto),
            status: leitura.status,
            ambiguo: leitura.ambiguo,
            marca: leitura.marca,
            marca_parcela: parcela_lida.map(|(_, m)| m),
        });
    }

    let livre = match separador {
        None => String::new(),
        Some(sep) => linhas[sep + 1..].iter().map(|l| format!("{}{}", l.texto, l.fim)).collect(),
    };

    Documento { eol, linhas, separador, competencia, itens, livre }
}

pub fn analisar(texto: &str) -> Documento {
    analisar_linhas(separar_linhas(texto))
}

pub fn renderizar(doc: &Documento) -> String {
    let cap: usize = doc.linhas.iter().map(|l| l.texto.len() + l.fim.len()).sum();
    let mut out = String::with_capacity(cap);
    for l in &doc.linhas {
        out.push_str(&l.texto);
        out.push_str(&l.fim);
    }
    out
}

// -------------------------------------------------------------- edições

/// Toda edição devolve um documento NOVO, reanalisado a partir das linhas
/// resultantes — nunca remenda os campos derivados, evita a classe de bug
/// em que a tela mostra um estado e o arquivo tem outro.
fn achar_item(doc: &Documento, linha: usize) -> Result<&Item, String> {
    doc.itens.iter().find(|i| i.linha == linha).ok_or_else(|| format!("não há item na linha {linha}"))
}

/// Troca (ou remove, com `None`) o status de UM item, sem tocar no resto.
/// Porte de `definirStatus` (`anotacoes.js:272-310`).
pub fn definir_status(doc: &Documento, linha: usize, status: Option<Status>) -> Result<Documento, String> {
    let item = achar_item(doc, linha)?;
    if item.ambiguo {
        return Err(
            "linha ambígua: tem mais de um status escrito, edite o texto a mão para dizer qual vale".to_string()
        );
    }

    let original = &doc.linhas[linha].texto;
    let texto = match item.marca {
        Some(marca) => match status {
            None => remover_trecho_e_espaco(original, marca.inicio, marca.fim),
            Some(s) => format!("{}{}{}", &original[..marca.inicio], s.token(), &original[marca.fim..]),
        },
        None => match status {
            None => return Ok(doc.clone()), // já não tinha status
            Some(s) => re_fim_espacos()
                .replace(original, |c: &regex::Captures| format!(" {}{}", s.token(), &c[1]))
                .into_owned(),
        },
    };

    let mut linhas_novas = doc.linhas.clone();
    linhas_novas[linha] = Linha { texto, fim: doc.linhas[linha].fim.clone() };
    Ok(analisar_linhas(linhas_novas))
}

/// Atualiza, insere ou remove a marca `(X/Y)` de uma conta sem mexer no restante da linha.
pub fn definir_parcela(doc: &Documento, linha: usize, parcela: Option<Parcela>) -> Result<Documento, String> {
    let item = achar_item(doc, linha)?;
    if item.ambiguo {
        return Err("linha ambígua: edite o texto à mão para separar".to_string());
    }
    if let Some(p) = parcela {
        if !(2..=99).contains(&p.total) || p.atual > p.total {
            return Err("parcela inválida (use de 0 até o total, entre 2 e 99 parcelas)".to_string());
        }
    }

    let original = &doc.linhas[linha].texto;
    let texto = match item.marca_parcela {
        Some(mp) => match parcela {
            None => remover_trecho_e_espaco(original, mp.inicio, mp.fim),
            Some(p) => format!("{}({}/{}){}", &original[..mp.inicio], p.atual, p.total, &original[mp.fim..]),
        },
        None => match parcela {
            None => return Ok(doc.clone()),
            Some(p) => match item.marca {
                Some(ms) => {
                    let prefixo = &original[..ms.inicio];
                    let sep = if prefixo.ends_with(' ') || prefixo.is_empty() { "" } else { " " };
                    format!("{prefixo}{sep}({}/{}) {}", p.atual, p.total, &original[ms.inicio..])
                }
                None => re_fim_espacos()
                    .replace(original, |c: &regex::Captures| format!(" ({}/{}){}", p.atual, p.total, &c[1]))
                    .into_owned(),
            },
        },
    };

    let mut linhas_novas = doc.linhas.clone();
    linhas_novas[linha] = Linha { texto, fim: doc.linhas[linha].fim.clone() };
    Ok(analisar_linhas(linhas_novas))
}

/// Edita o corpo de um item preservando exatamente prefixo (`1) `), token de status (`OK`/`FALTA`/`PARCIAL`)
/// e espaços/quebra de linha finais.
pub fn editar_item(doc: &Documento, linha: usize, texto_novo: &str) -> Result<Documento, String> {
    let item = achar_item(doc, linha)?;
    if item.ambiguo {
        return Err("linha ambígua: edite o texto no arquivo para separar".to_string());
    }
    let limpo = texto_novo.trim();
    if limpo.is_empty() {
        return Err("o texto da conta não pode ficar vazio".to_string());
    }
    if texto_novo.contains('\r') || texto_novo.contains('\n') || limpo.len() > 1000 {
        return Err("texto inválido para a linha".to_string());
    }

    let original = &doc.linhas[linha].texto;
    let caps = re_item().captures(original).ok_or_else(|| format!("não há item na linha {linha}"))?;
    let resto = caps.get(4).map(|m| m.as_str()).unwrap_or("");
    let prefixo = &original[..original.len() - resto.len()];
    let espacos_finais = re_fim_espacos().find(original).map(|m| m.as_str()).unwrap_or("");

    let status_no_novo = ler_status(limpo, 0);
    let sufixo = match item.status {
        Some(s) if status_no_novo.status.is_none() && !status_no_novo.ambiguo => format!(" {}", s.token()),
        _ => String::new(),
    };

    let mut linhas_novas = doc.linhas.clone();
    linhas_novas[linha] =
        Linha { texto: format!("{prefixo}{limpo}{sufixo}{espacos_finais}"), fim: doc.linhas[linha].fim.clone() };
    Ok(analisar_linhas(linhas_novas))
}

/// Substitui a área livre ("Não esquecer"), preservando os itens. Porte
/// de `definirLivre` (`anotacoes.js:313-335`).
pub fn definir_livre(doc: &Documento, texto_novo: &str) -> Documento {
    let eol = doc.eol.clone();
    let partes = separar_linhas(texto_novo);
    let n = partes.len();
    let corpo: Vec<Linha> = partes
        .into_iter()
        .enumerate()
        .map(|(i, l)| Linha {
            texto: l.texto,
            fim: if i == n - 1 {
                eol.clone()
            } else if !l.fim.is_empty() {
                l.fim
            } else {
                eol.clone()
            },
        })
        .collect();

    if let Some(sep) = doc.separador {
        let mut linhas_novas = doc.linhas[..=sep].to_vec();
        linhas_novas.extend(corpo);
        return analisar_linhas(linhas_novas);
    }

    // Sem separador: cria um, para que a próxima leitura reencontre a área.
    let mut antes = doc.linhas.clone();
    if let Some(ultima) = antes.last_mut() {
        if ultima.fim.is_empty() {
            ultima.fim = eol.clone();
        }
    }
    antes.push(Linha { texto: separador_padrao(), fim: eol.clone() });
    antes.extend(corpo);
    analisar_linhas(antes)
}

/// Formata centavos como numeral BRL sem o prefixo "R$" (ponto de milhar,
/// vírgula decimal) — é o texto que entra literalmente no arquivo do
/// usuário, não uma exibição de UI. Porte de `formatarValor`
/// (`anotacoes.js:337-339`).
fn formatar_valor(centavos: i64) -> String {
    let negativo = centavos < 0;
    let abs = centavos.unsigned_abs();
    let inteiro = abs / 100;
    let fracao = abs % 100;

    let digitos = inteiro.to_string();
    let bytes = digitos.as_bytes();
    let mut agrupado = String::new();
    for (i, b) in bytes.iter().enumerate() {
        if i > 0 && (bytes.len() - i).is_multiple_of(3) {
            agrupado.push('.');
        }
        agrupado.push(*b as char);
    }

    format!("{}{},{:02}", if negativo { "-" } else { "" }, agrupado, fracao)
}

/// Acrescenta um item depois do último, com o próximo número livre. Porte
/// de `adicionarItem` (`anotacoes.js:342-372`).
pub fn adicionar_item(
    doc: &Documento,
    nome: &str,
    dia: Option<u32>,
    valor_centavos: Option<i64>,
) -> Result<Documento, String> {
    let limpo = nome.trim();
    if limpo.is_empty() {
        return Err("item sem nome".to_string());
    }
    if limpo.contains(['\r', '\n']) {
        return Err("nome do item não pode conter quebra de linha".to_string());
    }
    if matches!(dia, Some(d) if !(1..=31).contains(&d)) {
        return Err("dia deve estar entre 1 e 31".to_string());
    }
    if matches!(valor_centavos, Some(v) if v < 0) {
        return Err("valor não pode ser negativo".to_string());
    }

    let numero = doc.itens.iter().map(|i| i.numero).max().map(|n| n + 1).unwrap_or(1);

    let mut texto = format!("{numero}) {limpo}");
    if let Some(d) = dia {
        texto += &format!(": até dia {d}");
    }
    if let Some(v) = valor_centavos {
        texto += &format!(" ({})", formatar_valor(v));
    }

    let eol = doc.eol.clone();
    let mut linhas_novas = doc.linhas.clone();
    if let Some(ultima) = linhas_novas.last_mut() {
        if ultima.fim.is_empty() {
            ultima.fim = eol.clone();
        }
    }

    let depois_do_ultimo = match doc.itens.last() {
        Some(ultimo) => ultimo.linha + 1,
        None => doc.separador.unwrap_or(linhas_novas.len()),
    };

    // Linha em branco antes: é o ritmo do arquivo do usuário, um item por
    // parágrafo — sem ela o item novo gruda no anterior.
    linhas_novas.splice(
        depois_do_ultimo..depois_do_ultimo,
        [Linha { texto: String::new(), fim: eol.clone() }, Linha { texto, fim: eol }],
    );

    Ok(analisar_linhas(linhas_novas))
}

/// Remove a linha de um item. Não renumera os outros: o número é do
/// usuário. Porte de `removerItem` (`anotacoes.js:375-380`).
pub fn remover_item(doc: &Documento, linha: usize) -> Result<Documento, String> {
    achar_item(doc, linha)?;
    let mut linhas_novas = doc.linhas.clone();
    linhas_novas.remove(linha);
    Ok(analisar_linhas(linhas_novas))
}

// ------------------------------------------------------------- mês novo

const MESES_EXTENSO: [&str; 12] = [
    "JANEIRO",
    "FEVEREIRO",
    "MARÇO",
    "ABRIL",
    "MAIO",
    "JUNHO",
    "JULHO",
    "AGOSTO",
    "SETEMBRO",
    "OUTUBRO",
    "NOVEMBRO",
    "DEZEMBRO",
];

/// Posição do mês na linha do tempo (ano × 12 + mês), para comparar com o calendário;
/// `None` quando a sigla do mês não é reconhecida.
pub fn ordinal(c: &Competencia) -> Option<i32> {
    let i = MESES.iter().position(|m| *m == c.mes)?;
    Some(c.ano * 12 + i as i32)
}

/// O mês depois de `c`; dezembro vira janeiro do ano seguinte.
pub fn mes_seguinte(c: &Competencia) -> Competencia {
    match MESES.iter().position(|m| *m == c.mes) {
        Some(i) if i < 11 => Competencia { ano: c.ano, mes: MESES[i + 1].to_string() },
        _ => Competencia { ano: c.ano + 1, mes: MESES[0].to_string() },
    }
}

/// Maiúsculas, minúsculas ou só a inicial, igual ao texto que está sendo trocado.
fn com_a_caixa_de(modelo: &str, novo: &str) -> String {
    let letras: Vec<char> = modelo.chars().filter(|c| c.is_alphabetic()).collect();
    if letras.iter().all(|c| !c.is_uppercase()) {
        novo.to_lowercase()
    } else if letras.len() > 1 && letras.iter().skip(1).all(|c| !c.is_uppercase()) {
        let mut cs = novo.to_lowercase().chars().collect::<Vec<_>>();
        if let Some(p) = cs.first_mut() {
            *p = p.to_uppercase().next().unwrap_or(*p);
        }
        cs.into_iter().collect()
    } else {
        novo.to_uppercase()
    }
}

/// Texto normalizado (sem acento, maiúsculo) e, para cada byte dele, o byte
/// de onde veio no original; o último item é o tamanho do original.
fn normalizar_com_posicoes(texto: &str) -> (String, Vec<usize>) {
    let mut norm = String::new();
    let mut pos = Vec::new();
    for (i, c) in texto.char_indices() {
        let n = sem_acento_maiusculo(&c.to_string());
        pos.extend(std::iter::repeat_n(i, n.len()));
        norm.push_str(&n);
    }
    pos.push(texto.len());
    (norm, pos)
}

/// Troca só o mês e o ano do cabeçalho, mantendo o resto da linha e o estilo
/// (`OUT26`, `OUT 26`, `2026 OUTUBRO`). `None` quando não reconhece o mês.
fn trocar_mes_na_linha(texto: &str, novo: &Competencia) -> Option<String> {
    let (norm, pos) = normalizar_com_posicoes(texto);
    let indice = MESES.iter().position(|m| *m == novo.mes)?;

    for c in RE_EXTENSO.captures_iter(&norm) {
        if mes_por_extenso(&c[2]).is_some() {
            let (ano, mes) = (c.get(1)?, c.get(2)?);
            let (ia, fa, im, fm) = (pos[ano.start()], pos[ano.end()], pos[mes.start()], pos[mes.end()]);
            let nome = com_a_caixa_de(&texto[im..fm], MESES_EXTENSO[indice]);
            return Some(format!("{}{}{}{}{}", &texto[..ia], novo.ano, &texto[fa..im], nome, &texto[fm..]));
        }
    }

    for c in RE_CURTO.captures_iter(&norm) {
        if MESES.contains(&&c[1]) {
            let (sigla, aa) = (c.get(1)?, c.get(2)?);
            let (is, fs, ia, fa) = (pos[sigla.start()], pos[sigla.end()], pos[aa.start()], pos[aa.end()]);
            let nome = com_a_caixa_de(&texto[is..fs], &novo.mes);
            return Some(format!(
                "{}{}{}{:02}{}",
                &texto[..is],
                nome,
                &texto[fs..ia],
                novo.ano.rem_euclid(100),
                &texto[fa..]
            ));
        }
    }

    None
}

/// O documento do mês seguinte: mesma lista, avança `(X/Y)` pago em +1,
/// remove quem quitou (`atual >= total` e `OK`), tira marcas OK/FALTA/PARCIAL e
/// troca o mês do cabeçalho; item ambíguo e texto livre ficam como estão.
pub fn novo_mes_a_partir(doc: &Documento) -> Result<Documento, String> {
    const SEM_MES: &str = "não achei o mês na primeira linha";
    let atual = doc.competencia.as_ref().ok_or_else(|| SEM_MES.to_string())?;
    let cabecalho = doc.linhas.iter().position(|l| !l.texto.trim().is_empty()).ok_or_else(|| SEM_MES.to_string())?;
    let texto =
        trocar_mes_na_linha(&doc.linhas[cabecalho].texto, &mes_seguinte(atual)).ok_or_else(|| SEM_MES.to_string())?;

    let mut trabalhado = doc.clone();
    let mut linhas_remover = Vec::new();

    for item in doc.itens.iter().filter(|i| !i.ambiguo && i.status == Some(Status::Ok)) {
        if let Some(p) = item.parcela {
            if p.atual >= p.total {
                linhas_remover.push(item.linha);
            } else {
                trabalhado =
                    definir_parcela(&trabalhado, item.linha, Some(Parcela { atual: p.atual + 1, total: p.total }))?;
            }
        }
    }

    for item in doc.itens.iter().filter(|i| !i.ambiguo && i.status.is_some() && !linhas_remover.contains(&i.linha)) {
        trabalhado = definir_status(&trabalhado, item.linha, None)?;
    }

    let mut linhas = trabalhado.linhas;
    linhas[cabecalho] = Linha { texto, fim: linhas[cabecalho].fim.clone() };
    linhas_remover.sort_unstable();
    for linha in linhas_remover.into_iter().rev() {
        if linha < linhas.len() {
            linhas.remove(linha);
            if linha > 0
                && linha < linhas.len()
                && linhas[linha - 1].texto.trim().is_empty()
                && linhas[linha].texto.trim().is_empty()
            {
                linhas.remove(linha);
            }
        }
    }
    Ok(analisar_linhas(linhas))
}

// ------------------------------------------------------------- markdown

/// O `.md` que se baixa é uma FOTOGRAFIA para leitura, nunca a fonte de
/// verdade — essa continua sendo o `.txt`. Nunca preenche lacuna: item sem
/// valor sai sem valor, nunca com zero. Porte de `paraMarkdown`
/// (`anotacoes.js:390-421`).
pub fn para_markdown(doc: &Documento) -> String {
    let mut linhas = Vec::new();
    match &doc.competencia {
        Some(c) => linhas.push(format!("# Contas de casa — {}/{}", c.mes, c.ano)),
        None => linhas.push("# Contas de casa".to_string()),
    }
    linhas.push(String::new());

    if doc.itens.is_empty() {
        linhas.push("_Nenhum item na lista._".to_string());
    } else {
        for i in &doc.itens {
            let caixa = if i.status == Some(Status::Ok) { "- [x] " } else { "- [ ] " };
            let mut partes = vec![i.nome.clone()];
            if let Some(d) = i.dia {
                partes.push(format!("até dia {d}"));
            }
            if let Some(v) = i.valor_centavos {
                partes.push(format!("R$ {}", formatar_valor(v)));
            }
            if i.status == Some(Status::Parcial) {
                partes.push("parcial".to_string());
            }
            if i.status == Some(Status::Falta) {
                partes.push("falta".to_string());
            }
            if i.ambiguo {
                partes.push("conferir".to_string());
            }
            linhas.push(format!("{caixa}{}", partes.join(" · ")));
        }
    }

    let livre = doc.livre.trim_end();
    if !livre.is_empty() {
        linhas.push(String::new());
        linhas.push("## Não esquecer".to_string());
        linhas.push(String::new());
        linhas.push(livre.to_string());
    }

    linhas.push(String::new());
    linhas.join("\n")
}

// --------------------------------------------------------------- leitura

/// Quantas contas ainda pedem alguma coisa — pendente é tudo que NÃO está
/// pago, inclui o que ainda não foi marcado e as linhas ambíguas. Porte de
/// `contarPendentes` (`anotacoes.js:431-434`).
pub fn contar_pendentes(doc: &Documento) -> usize {
    doc.itens.iter().filter(|i| i.status != Some(Status::Ok)).count()
}

/// Ordem de LEITURA da lista — não mexe no arquivo, devolve os ÍNDICES de
/// `doc.itens` na ordem em que a tela deveria mostrar: em aberto e
/// vencida primeiro, depois em aberto por dia, depois em aberto sem dia,
/// paga por último. Porte de `ordenarParaLeitura` (`anotacoes.js:452-469`).
pub fn ordenar_para_leitura(itens: &[Item], dia_de_hoje: Option<u32>) -> Vec<usize> {
    fn grupo(item: &Item, dia_de_hoje: Option<u32>) -> u8 {
        if item.status == Some(Status::Ok) {
            return 3;
        }
        if let (Some(hoje), Some(dia)) = (dia_de_hoje, item.dia) {
            if dia < hoje {
                return 0;
            }
        }
        if item.dia.is_some() {
            return 1;
        }
        2
    }

    let mut ordem: Vec<usize> = (0..itens.len()).collect();
    ordem.sort_by_key(|&i| (grupo(&itens[i], dia_de_hoje), itens[i].dia.unwrap_or(99), i));
    ordem
}

/// Já venceu e continua em aberto? Falso quando não dá para saber. Porte
/// de `estaAtrasado` (`anotacoes.js:472-475`).
pub fn esta_atrasado(item: &Item, dia_de_hoje: Option<u32>) -> bool {
    match (dia_de_hoje, item.dia) {
        (Some(hoje), Some(dia)) => dia < hoje && item.status != Some(Status::Ok),
        _ => false,
    }
}

/// O dia do mês de hoje, mas só se a competência do arquivo for o mês
/// corrente — senão `None`, e a tela deixa de falar em atraso (abrir uma
/// anotação de mês passado não pode marcar tudo como atrasado). Porte de
/// `diaDeHojeSe` (`anotacoes.js:481-486`).
pub fn dia_de_hoje_se(competencia: Option<&Competencia>, agora: NaiveDate) -> Option<u32> {
    let c = competencia?;
    let mes_atual = MESES[agora.month0() as usize];
    if c.mes != mes_atual || c.ano != agora.year() {
        return None;
    }
    Some(agora.day())
}

#[cfg(test)]
mod tests {
    use super::*;

    // ---------------------------------------------------------- round-trip

    #[test]
    fn round_trip_e_a_identidade_para_qualquer_texto_reconhecido() {
        let casos = [
            "1) Aluguel: dia 10 (1.500,00) OK\n2) Água FALTA\n",
            "1) Aluguel\r\n2) Luz\r\n",
            "SET26\r\n\r\n1) Água: dia 10 (85,00)\r\n_____________________\r\nNão esquecer:\r\nligar pro banco\r\n",
            "sem quebra no final",
            "",
            "1) Item com espaço no fim   \n2) Outro\t\n",
        ];
        for texto in casos {
            let doc = analisar(texto);
            assert_eq!(renderizar(&doc), texto, "round-trip falhou para {texto:?}");
        }
    }

    #[test]
    fn round_trip_sobrevive_a_crlf_e_lf_misturados_no_mesmo_arquivo() {
        let texto = "1) Aluguel OK\r\n2) Água FALTA\n3) Luz\r\n";
        let doc = analisar(texto);
        assert_eq!(renderizar(&doc), texto);
        assert_eq!(doc.eol, "\r\n", "CRLF é maioria (2 contra 1), deve dominar");
    }

    // ------------------------------------------------------------ mês novo

    const MES_OUT: &str = "OUT26\n1) Água: dia 10 (85,00) OK\n2) Luz: dia 15 (120,00) FALTA\n3) Gás: dia 20 (60,00) PARCIAL\n4) Net OK FALTA\n______________________\nlembrar do síndico\n";

    #[test]
    fn mes_seguinte_vira_o_ano_em_dezembro() {
        let dez = Competencia { ano: 2026, mes: "DEZ".to_string() };
        assert_eq!(mes_seguinte(&dez), Competencia { ano: 2027, mes: "JAN".to_string() });
        let out = Competencia { ano: 2026, mes: "OUT".to_string() };
        assert_eq!(mes_seguinte(&out), Competencia { ano: 2026, mes: "NOV".to_string() });
    }

    #[test]
    fn novo_mes_troca_a_primeira_linha_no_estilo_curto_e_no_extenso() {
        let casos = [
            ("OUT26\n1) Água\n", "NOV26\n1) Água\n"),
            ("OUT 26 contas\n1) Água\n", "NOV 26 contas\n1) Água\n"),
            ("2026 OUTUBRO\n1) Água\n", "2026 NOVEMBRO\n1) Água\n"),
            ("2026 Outubro\n1) Água\n", "2026 Novembro\n1) Água\n"),
            ("DEZ26\n1) Água\n", "JAN27\n1) Água\n"),
            ("2026 DEZEMBRO\n1) Água\n", "2027 JANEIRO\n1) Água\n"),
            ("\nFEV26\n1) Água\n", "\nMAR26\n1) Água\n"),
            ("2026 FEVEREIRO\n1) Água\n", "2026 MARÇO\n1) Água\n"),
        ];
        for (antes, depois) in casos {
            let novo = novo_mes_a_partir(&analisar(antes)).expect(antes);
            assert_eq!(renderizar(&novo), depois, "para {antes:?}");
        }
    }

    #[test]
    fn novo_mes_zera_as_marcas_e_mantem_valores_dias_e_texto_livre() {
        let novo = novo_mes_a_partir(&analisar(MES_OUT)).unwrap();
        assert_eq!(novo.competencia, Some(Competencia { ano: 2026, mes: "NOV".to_string() }));
        assert_eq!(novo.itens.len(), 4);
        assert_eq!(novo.itens[0].status, None);
        assert_eq!(novo.itens[1].status, None);
        assert_eq!(novo.itens[2].status, None);
        assert_eq!(novo.itens[0].nome, "Água");
        assert_eq!(novo.itens[1].dia, Some(15));
        assert_eq!(novo.itens[1].valor_centavos, Some(12_000));
        assert_eq!(novo.livre, "lembrar do síndico\n");
        assert_eq!(renderizar(&analisar(&renderizar(&novo))), renderizar(&novo));
    }

    #[test]
    fn novo_mes_preserva_o_fim_de_linha_de_cada_linha() {
        let novo = novo_mes_a_partir(&analisar("OUT26\r\n1) Água OK\n2) Luz FALTA\r\n___________\r\nlivre")).unwrap();
        assert_eq!(renderizar(&novo), "NOV26\r\n1) Água\n2) Luz\r\n___________\r\nlivre");
    }

    #[test]
    fn novo_mes_sem_competencia_recusa() {
        let err = novo_mes_a_partir(&analisar("contas da casa\n1) Água OK\n")).unwrap_err();
        assert_eq!(err, "não achei o mês na primeira linha");
        assert!(novo_mes_a_partir(&analisar("")).is_err());
    }

    #[test]
    fn novo_mes_deixa_item_ambiguo_como_esta() {
        let novo = novo_mes_a_partir(&analisar(MES_OUT)).unwrap();
        let ambiguo = novo.itens.iter().find(|i| i.nome.starts_with("Net")).unwrap();
        assert!(ambiguo.ambiguo);
        assert_eq!(novo.linhas[ambiguo.linha].texto, "4) Net OK FALTA");
    }

    #[test]
    fn novo_mes_avanca_e_encerra_parcelas_pagas_mantendo_nao_pagas() {
        let texto = "DEZ26\n\
                     1) Seguro (1/3) - 336,00 OK\n\
                     2) Remédio (0/10) - 67,00 OK\n\
                     3) Empréstimo (2/2) - 2.000,00 OK\n\
                     4) Cartão (1/3) - 100,00 FALTA\n\
                     5) Curso (3/3) - 200,00\n\
                     6) Água - 85,00 OK\n";
        let novo = novo_mes_a_partir(&analisar(texto)).unwrap();
        let out = renderizar(&novo);
        assert_eq!(
            out,
            "JAN27\n\
             1) Seguro (2/3) - 336,00\n\
             2) Remédio (1/10) - 67,00\n\
             4) Cartão (1/3) - 100,00\n\
             5) Curso (3/3) - 200,00\n\
             6) Água - 85,00\n"
        );
    }

    // ------------------------------------------------------------- itens

    #[test]
    fn item_simples_com_dia_e_valor_e_status() {
        let doc = analisar("1) Aluguel: dia 10 (1.500,00) OK\n");
        assert_eq!(doc.itens.len(), 1);
        let i = &doc.itens[0];
        assert_eq!(i.numero, 1);
        assert_eq!(i.nome, "Aluguel");
        assert_eq!(i.dia, Some(10));
        assert_eq!(i.valor_centavos, Some(150_000));
        assert_eq!(i.status, Some(Status::Ok));
        assert!(!i.ambiguo);
    }

    #[test]
    fn item_sem_dois_pontos_usa_a_linha_inteira_tirando_o_status() {
        let doc = analisar("1) REVISAO CARRO FALTA\n");
        assert_eq!(doc.itens[0].nome, "REVISAO CARRO");
        assert_eq!(doc.itens[0].status, Some(Status::Falta));
    }

    #[test]
    fn pago_no_meio_da_frase_nao_e_status() {
        // "Parcela Casa de Material: 85,00 (5/7 pago)" — "pago" descreve
        // 5 de 7 parcelas, não pode virar status "ok" do mês.
        let doc = analisar("1) Parcela Casa de Material: 85,00 (5/7 pago)\n");
        assert_eq!(doc.itens[0].status, None);
    }

    #[test]
    fn linha_com_dois_status_diferentes_fica_ambigua_sem_status() {
        let doc = analisar("1) Bradesco FALTA / Credicard PARCIAL\n");
        assert!(doc.itens[0].ambiguo);
        assert_eq!(doc.itens[0].status, None);
    }

    #[test]
    fn linha_com_dois_valores_diferentes_nao_fabrica_um_deles() {
        // Empréstimo citando valor antigo -> novo: nenhum dos dois é "o" valor.
        let doc = analisar("1) Emprestimo: 100,00 -> 120,00\n");
        assert_eq!(doc.itens[0].valor_centavos, None);
    }

    #[test]
    fn linha_com_dois_dias_diferentes_nao_fabrica_um_deles() {
        let doc = analisar("1) Conta: dia 5 ou dia 10\n");
        assert_eq!(doc.itens[0].dia, None);
    }

    #[test]
    fn destaque_com_asterisco_e_lido() {
        let doc = analisar("*1) Cartão\n");
        assert!(doc.itens[0].destaque);
    }

    #[test]
    fn separador_encerra_a_lista_de_itens_e_abre_area_livre() {
        let texto = "1) Água\n__________\nNão esquecer\nligar pro banco\n";
        let doc = analisar(texto);
        assert_eq!(doc.itens.len(), 1);
        assert_eq!(doc.separador, Some(1));
        assert_eq!(doc.livre, "Não esquecer\nligar pro banco\n");
    }

    #[test]
    fn linhas_depois_do_separador_nunca_viram_item_mesmo_parecendo_um() {
        let texto = "1) Água\n_____\n2) Isto não é item, é texto livre\n";
        let doc = analisar(texto);
        assert_eq!(doc.itens.len(), 1);
    }

    // -------------------------------------------------------- competência

    #[test]
    fn competencia_formato_extenso() {
        let c = ler_competencia("CHECK-LIST CONTAS CASA 2023 DEZEMBRO!").unwrap();
        assert_eq!(c, Competencia { ano: 2023, mes: "DEZ".to_string() });
    }

    #[test]
    fn competencia_formato_curto() {
        let c = ler_competencia("CHECK-LIST CONTAS CASA SET26!").unwrap();
        assert_eq!(c, Competencia { ano: 2026, mes: "SET".to_string() });
    }

    #[test]
    fn competencia_nao_reconhecida_e_none() {
        assert_eq!(ler_competencia("lista de contas"), None);
    }

    // -------------------------------------------------------------- edições

    #[test]
    fn definir_status_troca_so_o_token_sem_mexer_no_resto_da_linha() {
        let doc = analisar("1) Água: dia 10 (85,00) OK\n");
        let novo = definir_status(&doc, 0, Some(Status::Falta)).unwrap();
        assert_eq!(renderizar(&novo), "1) Água: dia 10 (85,00) FALTA\n");
    }

    #[test]
    fn definir_status_none_remove_o_token_e_o_espaco_vizinho() {
        let doc = analisar("1) Água OK\n");
        let novo = definir_status(&doc, 0, None).unwrap();
        assert_eq!(renderizar(&novo), "1) Água\n");
    }

    #[test]
    fn definir_status_insere_antes_dos_espacos_finais_sem_comer_los() {
        let doc = analisar("1) Água   \n");
        let novo = definir_status(&doc, 0, Some(Status::Ok)).unwrap();
        assert_eq!(renderizar(&novo), "1) Água OK   \n");
    }

    #[test]
    fn definir_status_em_linha_ambigua_recusa() {
        let doc = analisar("1) Bradesco FALTA / Credicard PARCIAL\n");
        let erro = definir_status(&doc, 0, Some(Status::Ok)).unwrap_err();
        assert!(erro.contains("ambígua"));
    }

    #[test]
    fn definir_status_linha_inexistente_devolve_erro() {
        let doc = analisar("1) Água\n");
        assert!(definir_status(&doc, 5, Some(Status::Ok)).is_err());
    }

    #[test]
    fn definir_livre_substitui_area_apos_separador_preservando_itens() {
        let doc = analisar("1) Água\n_____\nvelho\n");
        let novo = definir_livre(&doc, "novo texto");
        assert_eq!(novo.itens.len(), 1);
        assert_eq!(novo.livre, "novo texto\n", "arquivo é LF-dominante (3 linhas em \\n), deve preservar");
    }

    #[test]
    fn definir_livre_sem_separador_cria_um() {
        let doc = analisar("1) Água\n");
        let novo = definir_livre(&doc, "lembrete");
        assert!(novo.separador.is_some());
        assert_eq!(novo.livre, "lembrete\n");
    }

    #[test]
    fn adicionar_item_usa_o_proximo_numero_livre_e_linha_em_branco_antes() {
        let doc = analisar("1) Água\n2) Luz\n");
        let novo = adicionar_item(&doc, "Internet", Some(15), None).unwrap();
        assert_eq!(renderizar(&novo), "1) Água\n2) Luz\n\n3) Internet: até dia 15\n");
    }

    #[test]
    fn adicionar_item_com_valor_formata_como_numeral_brl_sem_prefixo() {
        let doc = analisar("");
        let novo = adicionar_item(&doc, "Aluguel", None, Some(150_000)).unwrap();
        assert_eq!(renderizar(&novo), "\r\n1) Aluguel (1.500,00)\r\n");
    }

    #[test]
    fn adicionar_item_sem_nome_falha() {
        let doc = analisar("");
        assert!(adicionar_item(&doc, "   ", None, None).is_err());
    }

    #[test]
    fn adicionar_item_com_validacoes_de_borda_recusa() {
        let doc = analisar("1) Água\n");
        assert!(adicionar_item(&doc, "Luz\nNova", None, None).is_err());
        assert!(adicionar_item(&doc, "Luz\rNova", None, None).is_err());
        assert!(adicionar_item(&doc, "Luz", Some(0), None).is_err());
        assert!(adicionar_item(&doc, "Luz", Some(32), None).is_err());
        assert!(adicionar_item(&doc, "Luz", Some(10), Some(-100)).is_err());

        let valido = adicionar_item(&doc, "Luz", Some(10), Some(15000)).unwrap();
        assert_eq!(analisar(&renderizar(&valido)).itens.len(), valido.itens.len());
    }

    #[test]
    fn remover_item_tira_so_a_linha_dele_sem_renumerar_os_outros() {
        let doc = analisar("1) Água\n2) Luz\n3) Gás\n");
        let novo = remover_item(&doc, 1).unwrap();
        assert_eq!(renderizar(&novo), "1) Água\n3) Gás\n");
    }

    // ------------------------------------------------------------- leitura

    #[test]
    fn contar_pendentes_ignora_pagos() {
        let doc = analisar("1) A OK\n2) B FALTA\n3) C\n");
        assert_eq!(contar_pendentes(&doc), 2);
    }

    #[test]
    fn ordenar_para_leitura_atrasada_primeiro_depois_por_dia_depois_sem_dia_pago_por_ultimo() {
        let doc = analisar("1) Pago OK\n2) SemDia\n3) Vence10: dia 10\n4) Atrasada: dia 1\n");
        let ordem = ordenar_para_leitura(&doc.itens, Some(5));
        let nomes: Vec<&str> = ordem.iter().map(|&i| doc.itens[i].nome.as_str()).collect();
        assert_eq!(nomes, vec!["Atrasada", "Vence10", "SemDia", "Pago"]);
    }

    #[test]
    fn ordenar_para_leitura_sem_dia_de_hoje_nunca_marca_atraso() {
        let doc = analisar("1) Vencida: dia 1\n");
        let ordem = ordenar_para_leitura(&doc.itens, None);
        assert_eq!(ordem, vec![0]);
        assert!(!esta_atrasado(&doc.itens[0], None));
    }

    #[test]
    fn esta_atrasado_verdadeiro_so_com_dia_conhecido_e_ja_passado_e_nao_pago() {
        let doc = analisar("1) A: dia 5\n2) B: dia 5 OK\n");
        assert!(esta_atrasado(&doc.itens[0], Some(10)));
        assert!(!esta_atrasado(&doc.itens[1], Some(10)), "pago nunca está atrasado");
    }

    #[test]
    fn dia_de_hoje_se_mes_e_ano_batem_devolve_o_dia() {
        let c = Competencia { ano: 2026, mes: "SET".to_string() };
        let hoje = NaiveDate::from_ymd_opt(2026, 9, 14).unwrap();
        assert_eq!(dia_de_hoje_se(Some(&c), hoje), Some(14));
    }

    #[test]
    fn dia_de_hoje_se_competencia_de_outro_mes_devolve_none() {
        let c = Competencia { ano: 2026, mes: "AGO".to_string() };
        let hoje = NaiveDate::from_ymd_opt(2026, 9, 14).unwrap();
        assert_eq!(dia_de_hoje_se(Some(&c), hoje), None);
    }

    #[test]
    fn dia_de_hoje_se_sem_competencia_devolve_none() {
        let hoje = NaiveDate::from_ymd_opt(2026, 9, 14).unwrap();
        assert_eq!(dia_de_hoje_se(None, hoje), None);
    }

    // ------------------------------------------------------------ markdown

    #[test]
    fn para_markdown_marca_pago_como_caixa_e_nunca_inventa_valor_ausente() {
        let doc = analisar("SET26\n1) Água: dia 10 (85,00) OK\n2) Luz FALTA\n3) Gás\n");
        let md = para_markdown(&doc);
        assert!(md.contains("# Contas de casa — "));
        assert!(md.contains("- [x] Água · até dia 10 · R$ 85,00"));
        assert!(md.contains("- [ ] Luz · falta"));
        assert!(md.contains("- [ ] Gás"));
        assert!(!md.contains("Gás · R$"), "item sem valor não pode ganhar um na exportação");
    }

    #[test]
    fn para_markdown_sem_itens_avisa_lista_vazia() {
        let doc = analisar("");
        assert!(para_markdown(&doc).contains("_Nenhum item na lista._"));
    }

    #[test]
    fn formatar_valor_agrupa_milhar_com_ponto_e_decimal_com_virgula() {
        assert_eq!(formatar_valor(150_000), "1.500,00");
        assert_eq!(formatar_valor(8_500), "85,00");
        assert_eq!(formatar_valor(123_456_789), "1.234.567,89");
        assert_eq!(formatar_valor(50), "0,50");
    }

    #[test]
    fn parser_sem_estouro_de_centavos() {
        let doc = analisar("1) X (92.233.720.368.547.759,00)\n");
        assert_eq!(doc.itens[0].valor_centavos, None);
    }

    #[test]
    fn competencia_de_extrai_da_primeira_linha_nao_vazia() {
        assert_eq!(competencia_de("\n\nSET26\n1) Conta\n"), Some(Competencia { ano: 2026, mes: "SET".to_string() }));
        assert_eq!(competencia_de("\n\n"), None);
    }

    #[test]
    fn regexes_estaticos_compilam_e_inicializam_sem_falha() {
        // RE_EXTENSO e RE_CURTO
        assert!(ler_competencia("2025 JANEIRO").is_some());
        assert!(ler_competencia("JAN 25").is_some());
        // RE_VALOR
        assert_eq!(ler_valor("150,00"), Some(15000));
        // RE_DIA
        assert_eq!(ler_dia("dia 10"), Some(10));
        // RE_STATUS
        assert!(ler_status("OK", 0).status.is_some());
        // RE_ITEM
        assert!(re_item().is_match("1) Conta"));
        // RE_SEPARADOR
        assert!(re_separador().is_match("_____"));
        // RE_FIM_ESPACOS (usado ao definir status em linha que nao tinha)
        let doc = analisar("1) Conta\n");
        let atualizado = definir_status(&doc, 0, Some(Status::Ok)).unwrap();
        assert!(atualizado.linhas[0].texto.contains("OK"));
    }

    #[test]
    fn b_ex_18_preserva_dois_pontos_internos_ao_separar_vencimento() {
        let doc = analisar("");
        let novo = adicionar_item(&doc, "Cartão: Nu", Some(15), Some(10_000)).unwrap();
        assert_eq!(novo.itens[0].nome, "Cartão: Nu");
        assert_eq!(novo.itens[0].dia, Some(15));
        assert_eq!(novo.itens[0].valor_centavos, Some(10_000));

        let com_obs = analisar("1) Aluguel: até dia 10 (obs: contrato antigo)\n");
        assert_eq!(com_obs.itens[0].nome, "Aluguel");
        assert_eq!(com_obs.itens[0].dia, Some(10));
    }

    #[test]
    fn ler_parcela_reconhece_apenas_padrao_valido_entre_parenteses() {
        let doc = analisar(
            "1) Seguro (1/3) - 336,00 OK\n\
             2) DIU (0/10) - 121,39 OK\n\
             3) Conta 01/12 sem parêntese\n\
             4) Parcela inválida (5/3)\n\
             5) Total um (1/1)\n\
             6) Dois (1/3) e (2/4)\n",
        );
        assert_eq!(doc.itens[0].parcela, Some(Parcela { atual: 1, total: 3 }));
        assert_eq!(doc.itens[0].texto_editavel, "Seguro (1/3) - 336,00");
        assert_eq!(doc.itens[1].parcela, Some(Parcela { atual: 0, total: 10 }));
        assert_eq!(doc.itens[2].parcela, None);
        assert_eq!(doc.itens[3].parcela, None);
        assert_eq!(doc.itens[4].parcela, None);
        assert_eq!(doc.itens[5].parcela, None);
    }

    #[test]
    fn definir_parcela_atualiza_insere_remove_e_rejeita_invalido() {
        let doc = analisar("1) Seguro (1/3) - 336,00 OK   \n2) Água - 85,00 FALTA\n");
        let subiu = definir_parcela(&doc, 0, Some(Parcela { atual: 2, total: 3 })).unwrap();
        assert_eq!(renderizar(&subiu), "1) Seguro (2/3) - 336,00 OK   \n2) Água - 85,00 FALTA\n");

        let limpou = definir_parcela(&subiu, 0, None).unwrap();
        assert_eq!(renderizar(&limpou), "1) Seguro - 336,00 OK   \n2) Água - 85,00 FALTA\n");

        let inseriu = definir_parcela(&limpou, 1, Some(Parcela { atual: 1, total: 6 })).unwrap();
        assert_eq!(renderizar(&inseriu), "1) Seguro - 336,00 OK   \n2) Água - 85,00 (1/6) FALTA\n");

        assert!(definir_parcela(&doc, 0, Some(Parcela { atual: 4, total: 3 })).is_err());
        assert!(definir_parcela(&doc, 0, Some(Parcela { atual: 1, total: 1 })).is_err());
    }

    #[test]
    fn editar_item_preserva_prefixo_status_e_eol() {
        let doc = analisar("*1) Seguro (1/3) - 336,00 OK\r\n");
        let editado = editar_item(&doc, 0, "Seguro Auto (2/3) - 350,00").unwrap();
        assert_eq!(renderizar(&editado), "*1) Seguro Auto (2/3) - 350,00 OK\r\n");
        assert_eq!(editado.itens[0].parcela, Some(Parcela { atual: 2, total: 3 }));
        assert_eq!(editado.itens[0].valor_centavos, Some(35_000));
        assert!(editar_item(&doc, 0, "   ").is_err());
        assert!(editar_item(&doc, 0, "linha1\nlinha2").is_err());
    }

    #[test]
    fn b_rust_2_palavra_de_status_no_meio_da_descricao_nao_corrompe_edicao_nem_virada() {
        let doc = analisar("OUT26\n1) Energia (falta boleto) FALTA\n");
        assert_eq!(doc.itens[0].status, Some(Status::Falta));
        assert!(!doc.itens[0].ambiguo);

        let marcado_ok = definir_status(&doc, 1, Some(Status::Ok)).unwrap();
        assert_eq!(renderizar(&marcado_ok), "OUT26\n1) Energia (falta boleto) OK\n");
        assert_eq!(marcado_ok.itens[0].status, Some(Status::Ok));
        assert!(!marcado_ok.itens[0].ambiguo);

        let virado = novo_mes_a_partir(&doc).unwrap();
        assert_eq!(renderizar(&virado), "NOV26\n1) Energia (falta boleto)\n");
        assert_eq!(virado.itens[0].status, None);
    }

    #[test]
    fn b_rust_6_competencia_e_virada_aceitam_mes_com_prefixo_nao_mes() {
        assert_eq!(ler_competencia("MÊS 09 — SET26"), Some(Competencia { ano: 2026, mes: "SET".to_string() }));
        let novo = novo_mes_a_partir(&analisar("MÊS 09 — SET26\n1) Água OK\n")).unwrap();
        assert_eq!(renderizar(&novo), "MÊS 09 — OUT26\n1) Água\n");
    }

    #[test]
    fn virada_de_mes_ao_remover_parcelado_quitado_colapsa_linha_em_branco_dupla() {
        let texto = "DEZ26\n\n\
                     1) Seguro (1/3) - 336,00 OK\n\n\
                     2) Empréstimo (10/10) - 500,00 OK\n\n\
                     3) Água - 85,00 OK\n";
        let novo = novo_mes_a_partir(&analisar(texto)).unwrap();
        assert_eq!(
            renderizar(&novo),
            "JAN27\n\n\
             1) Seguro (2/3) - 336,00\n\n\
             3) Água - 85,00\n"
        );
    }
}
