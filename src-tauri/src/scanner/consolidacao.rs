//! Agrupamento de arquivos em contas e consolidação de valores (5 casos).
//! Porte de `scanner.js:349-500` — a ordem dos 5 casos importa (ver
//! comentário em [`consolidar_valores`]) e não deve ser reordenada.

use super::analise_arquivo::{Arquivo, Confianca, Tipo};
use super::descoberta::mes_num;
use super::faixas::FaixaPagamento;
use std::collections::HashMap;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Origem {
    Documento,
    Comprovante,
    Anulada,
}

#[derive(Debug, Clone)]
pub struct Conta {
    pub id: String,
    pub entidade_chave: Option<String>,
    pub entidade_nome: String,
    pub categoria: String,
    pub competencia_ano: String,
    pub competencia_mes: String,
    pub competencia_origem: &'static str,
    pub parcela: Option<u32>,
    pub arquivos: Vec<Arquivo>,
    /// Centavos. `None` = valor ausente (nunca `0`, que é reservado para
    /// conta anulada/confirmada — regra de ouro do domínio).
    pub valor_final: Option<i64>,
    pub vencimento: Option<String>,
    pub desconto_valor: Option<i64>,
    pub desconto_ate: Option<String>,
    /// Faixas do primeiro documento que as tiver (mesma regra do vencimento).
    pub faixas: Option<Vec<FaixaPagamento>>,
    /// Data de pagamento do primeiro comprovante que a tiver.
    pub data_pagamento: Option<String>,
    pub origem: Option<Origem>,
    pub consolidado: bool,
    pub valores_divergentes: bool,
    pub confianca_baixa: bool,
    /// O valor final foi lido igual por duas fontes independentes (ver
    /// [`valor_confirmado_por_duas_fontes`]). Quando `true`, `confianca_baixa`
    /// é sempre `false` — a confiança gravada por arquivo não muda.
    pub valor_confirmado: bool,
    pub observacao: Option<String>,
    pub nao_classificado: bool,
}

impl Conta {
    fn nova(chave: String, a: &Arquivo) -> Self {
        let entidade_chave = if a.nao_conta {
            Some(format!("nao-conta:{}", a.nome_arquivo.to_lowercase()))
        } else {
            a.entidade.as_ref().map(|e| e.chave.clone())
        };
        let entidade_nome = if a.nao_conta {
            "Não classificado".to_string()
        } else {
            a.entidade.as_ref().map(|e| e.nome.clone()).unwrap_or_else(|| a.nome_exibicao.clone())
        };
        Conta {
            id: chave,
            entidade_chave,
            entidade_nome,
            categoria: a
                .categoria_pasta
                .clone()
                .or_else(|| a.entidade.as_ref().map(|e| e.categoria.clone()))
                .unwrap_or_else(|| "Outros".to_string()),
            competencia_ano: a.competencia.ano.clone(),
            competencia_mes: a.competencia.mes.clone(),
            competencia_origem: a.competencia.origem,
            parcela: a.parcela,
            arquivos: Vec::new(),
            valor_final: None,
            vencimento: None,
            desconto_valor: None,
            desconto_ate: None,
            faixas: None,
            data_pagamento: None,
            origem: None,
            consolidado: false,
            valores_divergentes: false,
            confianca_baixa: false,
            valor_confirmado: false,
            observacao: None,
            nao_classificado: a.nao_conta || a.entidade.is_none(),
        }
    }
}

/// Chave de agrupamento = entidade + competência (+ parcela). Deliberadamente
/// não usa a pasta física em que o arquivo está fisicamente — é isso que faz
/// um "Aluguel DEZ24" arquivado por engano em 2025/JAN virar sua própria
/// linha, com competência DEZ/24. Porte de `chaveGrupo` (`scanner.js:354-363`).
pub fn chave_grupo(a: &Arquivo) -> String {
    let mes_n = mes_num(&a.competencia.mes).unwrap_or(0);
    let comp = format!("{}-{:02}", a.competencia.ano, mes_n);
    let parcela = a.parcela.map(|n| format!("|p{n}")).unwrap_or_default();

    if let Some(entidade) = &a.entidade {
        format!("{}|{}{}", entidade.chave, comp, parcela)
    } else {
        // Camada 2: sem entidade conhecida -> conjunto de tokens ordenado,
        // dentro da MESMA competência. Usa tokens_distintivos (com dígitos)
        // de propósito, para não fundir "Pix Pessoa 1" com "Pix Pessoa 2".
        let mut tokens = a.tokens_distintivos.clone();
        tokens.sort();
        let assinatura = if tokens.is_empty() { "sem-tokens".to_string() } else { tokens.join("-") };
        format!("outros:{assinatura}|{comp}{parcela}")
    }
}

/// Formata centavos como "R$ 1.234,56" (padrão pt-BR). Porte de `fmtBRL`
/// (`scanner.js:67-70`).
pub(crate) fn fmt_brl(centavos: i64) -> String {
    let negativo = centavos < 0;
    let abs = centavos.unsigned_abs();
    let reais = abs / 100;
    let cents = abs % 100;

    let reais_str = reais.to_string();
    let mut agrupado_invertido = String::new();
    for (i, c) in reais_str.chars().rev().enumerate() {
        if i > 0 && i % 3 == 0 {
            agrupado_invertido.push('.');
        }
        agrupado_invertido.push(c);
    }
    let agrupado: String = agrupado_invertido.chars().rev().collect();

    format!("{}R$ {},{:02}", if negativo { "-" } else { "" }, agrupado, cents)
}

/// `confianca` conta como "não alta" só quando está de fato definida (Baixa
/// ou Nenhuma) — `Pendente` (arquivo nunca passou por extração) é o
/// equivalente ao `undefined` falso do original e não marca confiancaBaixa.
/// Porte de `algumaNaoAlta` (`scanner.js:407`).
fn nao_alta(c: Confianca) -> bool {
    matches!(c, Confianca::Baixa | Confianca::Nenhuma)
}

fn alguma_nao_alta(arquivos: &[&Arquivo]) -> bool {
    arquivos.iter().any(|a| nao_alta(a.confianca))
}

/// Consolidação de valor — 5 casos, nesta ordem. A ordem importa: Z antes de
/// tudo, porque uma fatura anulada não deve nem tentar extração (senão vira
/// "falha" e polui a fila de revisão manual). Porte de `consolidarValores`
/// (`scanner.js:370-460`).
pub fn consolidar_valores(mut conta: Conta, hoje_iso: &str) -> Conta {
    let docs: Vec<&Arquivo> = conta.arquivos.iter().filter(|a| a.tipo == Tipo::Documento).collect();
    let comps: Vec<&Arquivo> = conta.arquivos.iter().filter(|a| a.tipo == Tipo::Comprovante).collect();

    // Vencimento: lê apenas dos DOCUMENTOS — comprovante de pagamento não
    // carrega data de vencimento própria. Primeiro documento com data
    // extraída vence; nunca fabrica quando nenhum tem.
    let vencimento_geral = docs.iter().find(|a| a.vencimento.is_some()).and_then(|a| a.vencimento.clone());

    // Desconto por pagamento antecipado: mesma regra do vencimento acima.
    let doc_com_desconto = docs.iter().find(|a| a.desconto_valor.is_some() && a.desconto_ate.is_some());
    conta.desconto_valor = doc_com_desconto.and_then(|a| a.desconto_valor);
    conta.desconto_ate = doc_com_desconto.and_then(|a| a.desconto_ate.clone());

    // Faixas: só de documento (comprovante nunca tem, nem no extrator).
    // Data de pagamento: só de comprovante.
    conta.faixas = docs.iter().find_map(|a| a.faixas.clone().filter(|f| !f.is_empty()));
    conta.data_pagamento = comps.iter().find_map(|a| a.data_pagamento.clone());

    // "1º vencimento": prioriza o 1º vencimento, junto da correção do
    // Regra de 1º vencimento (desconto antecipado)
    // (`RE_VENCIMENTO_TABELA_FEBRABAN`, `extrator_valores.py`). Enquanto o
    // prazo do desconto por pagamento antecipado ainda não passou, ele é a
    // data que importa pro usuário decidir quando pagar (perder o prazo
    // custa o desconto) — só depois que o prazo passa é que a data geral do
    // boleto volta a ser a relevante. Comparação de string funciona porque
    // as duas datas são `aaaa-mm-dd`. Override manual (`conta_overrides`,
    // aplicado em `contas::scan_month` por cima do que o scanner produz)
    // continua vencendo, exatamente como já vencia sobre `vencimento_geral`.
    conta.vencimento = match &conta.desconto_ate {
        Some(desconto_ate) if hoje_iso <= desconto_ate.as_str() => Some(desconto_ate.clone()),
        _ => vencimento_geral,
    };

    // Z — Anulada. Retorna cedo: nunca tenta interpretar valor de uma fatura
    // marcada como anulada/zerada.
    if conta.arquivos.iter().any(|a| a.anulada) {
        conta.valor_final = Some(0);
        conta.origem = Some(Origem::Anulada);
        conta.observacao = Some("Fatura anulada/zerada — valor R$ 0,00.".to_string());
        return conta;
    }

    let val_comps: Vec<i64> = comps.iter().filter_map(|a| a.valor_extraido).collect();
    let val_docs: Vec<i64> = docs.iter().filter_map(|a| a.valor_extraido).collect();
    let mut distintos: Vec<i64> = Vec::new();
    for v in &val_comps {
        if !distintos.contains(v) {
            distintos.push(*v);
        }
    }

    if distintos.is_empty() {
        // A — nenhum comprovante legível (fotos sem número extraível).
        let doc_com_valor = docs.iter().find(|a| a.valor_extraido.is_some());
        conta.valor_final = doc_com_valor.and_then(|a| a.valor_extraido);
        conta.origem = doc_com_valor.map(|_| Origem::Documento);
        if conta.valor_final.is_none() {
            conta.observacao = Some(
                if !comps.is_empty() {
                    "Comprovante sem valor legível — informe manualmente."
                } else {
                    "Valor não extraído — informe manualmente."
                }
                .to_string(),
            );
        } else if let Some(doc) = doc_com_valor {
            if nao_alta(doc.confianca) {
                conta.confianca_baixa = true;
                conta.observacao = Some("Valor lido por OCR — confira antes de confirmar.".to_string());
            }
        }
    } else if distintos.len() == 1 && val_comps.len() > 1 {
        // B — CONSOLIDAÇÃO: N comprovantes com valor idêntico, contado 1x.
        let valor = distintos[0];
        conta.valor_final = Some(valor);
        conta.origem = Some(Origem::Comprovante);
        conta.consolidado = true;
        let iguais: Vec<&Arquivo> = comps.iter().filter(|a| a.valor_extraido == Some(valor)).copied().collect();
        conta.observacao = Some(format!(
            "Valores idênticos detectados e consolidados automaticamente ({} comprovantes de {} — contado 1x).",
            val_comps.len(),
            fmt_brl(valor)
        ));
        if alguma_nao_alta(&iguais) {
            conta.confianca_baixa = true;
        }
    } else if distintos.len() > 1 {
        // C — DIVERGÊNCIA. Nunca soma; prefere o que bate com o documento,
        // senão o maior.
        let bate = distintos.iter().find(|v| val_docs.contains(v)).copied();
        let vencedor = bate.unwrap_or_else(|| distintos.iter().copied().fold(i64::MIN, i64::max));
        conta.valor_final = Some(vencedor);
        conta.origem = Some(Origem::Comprovante);
        conta.valores_divergentes = true;
        let valores_fmt: Vec<String> = distintos.iter().map(|v| fmt_brl(*v)).collect();
        conta.observacao = Some(format!(
            "Comprovantes com valores diferentes ({}). Confirme o correto — a escolha manual prevalece.",
            valores_fmt.join(" / ")
        ));
        let vencedores: Vec<&Arquivo> = comps.iter().filter(|a| a.valor_extraido == Some(vencedor)).copied().collect();
        if alguma_nao_alta(&vencedores) {
            conta.confianca_baixa = true;
        }
    } else {
        // D — normal: um comprovante, um valor.
        conta.valor_final = distintos.first().copied();
        conta.origem = Some(Origem::Comprovante);
        if alguma_nao_alta(&comps) {
            conta.confianca_baixa = true;
            conta.observacao = Some("Valor lido por OCR — confira antes de confirmar.".to_string());
        }
    }

    if valor_confirmado_por_duas_fontes(&conta, &docs, &comps) {
        conta.valor_confirmado = true;
        if conta.confianca_baixa {
            conta.confianca_baixa = false;
            // O aviso de OCR (casos A/D) perde o sentido; os de consolidação
            // e divergência continuam valendo.
            if conta.observacao.as_deref().is_some_and(|o| o.contains("OCR")) {
                conta.observacao = None;
            }
        }
    }

    conta
}

/// Duas fontes independentes leram o MESMO valor final: um comprovante com
/// esse valor E (a fatura com esse valor OU uma faixa de pagamento da fatura
/// com esse valor). Exige um de cada tipo de propósito — N comprovantes
/// iguais são o mesmo pagamento consolidado (caso B),
/// e dois documentos iguais tendem a ser cópias da mesma fatura. Nulo ou zero
/// nunca confirma (zero é anulada, que retorna antes). A confiança gravada
/// por arquivo não muda: a decisão é só da consolidação.
fn valor_confirmado_por_duas_fontes(conta: &Conta, docs: &[&Arquivo], comps: &[&Arquivo]) -> bool {
    let Some(v) = conta.valor_final.filter(|v| *v > 0) else { return false };
    if !comps.iter().any(|a| a.valor_extraido == Some(v)) {
        return false;
    }
    let bate_documento = docs.iter().any(|a| a.valor_extraido == Some(v));
    let bate_faixa = conta.faixas.as_ref().is_some_and(|fs| fs.iter().any(|f| f.valor_centavos == v));
    bate_documento || bate_faixa
}

/// Agrupa arquivos já analisados em contas e roda a consolidação de valores
/// em cada grupo. Porte de `agrupar` (`scanner.js:462-500`). `hoje_iso`
/// (`aaaa-mm-dd`) só existe pro "1º vencimento" de `consolidar_valores` —
/// mesmo padrão de `Local::now()` calculado no call site e passado como
/// parâmetro já usado em `anotacoes::mod` (`disco::gravar(..., Local::now())`),
/// em vez de a função em si chamar o relógio (perderia testabilidade).
pub fn agrupar(arquivos: Vec<Arquivo>, hoje_iso: &str) -> Vec<Conta> {
    let mut indice: HashMap<String, usize> = HashMap::new();
    let mut contas: Vec<Conta> = Vec::new();

    for a in arquivos {
        // Camada 3: não parece conta -> balde explícito por nome de arquivo,
        // nunca absorvido por proximidade.
        let chave = if a.nao_conta || (a.entidade.is_none() && a.tokens.is_empty()) {
            format!("nao-classificado|{}", a.nome_arquivo.to_lowercase())
        } else {
            chave_grupo(&a)
        };

        let i = *indice.entry(chave.clone()).or_insert_with(|| {
            contas.push(Conta::nova(chave, &a));
            contas.len() - 1
        });
        contas[i].arquivos.push(a);
    }

    // A subpasta do mês ganha do dicionário (spec da caixa, §5 peça 4), não
    // importa a ordem dos arquivos; duas subpastas: a primeira em ordem alfabética.
    for c in &mut contas {
        if let Some(pasta) = c.arquivos.iter().filter_map(|a| a.categoria_pasta.as_ref()).min() {
            c.categoria = pasta.clone();
        }
    }

    contas.into_iter().map(|c| consolidar_valores(c, hoje_iso)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::scanner::normalizacao::Competencia;
    use std::path::{Path, PathBuf};

    fn arquivo_teste(tipo: Tipo, valor: Option<i64>, confianca: Confianca) -> Arquivo {
        Arquivo {
            caminho: PathBuf::from("arquivo-teste"),
            nome_arquivo: "arquivo-teste.pdf".to_string(),
            nome_exibicao: "Arquivo teste".to_string(),
            tokens: Vec::new(),
            tokens_distintivos: Vec::new(),
            entidade: None,
            competencia: Competencia { mes: "JAN".to_string(), ano: "2025".to_string(), origem: "pasta" },
            parcela: None,
            tipo,
            anulada: false,
            nao_conta: false,
            tamanho: 0,
            valor_extraido: valor,
            confianca,
            vencimento: None,
            desconto_valor: None,
            desconto_ate: None,
            faixas: None,
            data_pagamento: None,
            pdf_com_senha: false,
            categoria_pasta: None,
        }
    }

    fn conta_de(arquivos: Vec<Arquivo>) -> Conta {
        Conta {
            id: "teste".to_string(),
            entidade_chave: None,
            entidade_nome: "Teste".to_string(),
            categoria: "Outros".to_string(),
            competencia_ano: "2025".to_string(),
            competencia_mes: "JAN".to_string(),
            competencia_origem: "pasta",
            parcela: None,
            arquivos,
            valor_final: None,
            vencimento: None,
            desconto_valor: None,
            desconto_ate: None,
            faixas: None,
            data_pagamento: None,
            origem: None,
            consolidado: false,
            valores_divergentes: false,
            confianca_baixa: false,
            valor_confirmado: false,
            observacao: None,
            nao_classificado: false,
        }
    }

    // Data neutra pros testes que não são sobre o "1º vencimento" em si —
    // nenhuma fixture deles define desconto_ate, então o valor aqui nunca
    // muda o resultado esperado (ver consolidar_valores).
    const HOJE: &str = "2026-01-01";

    // ---- consolidarValores — confiancaBaixa (OCR de imagem) ----

    #[test]
    fn caminho_d_um_comprovante_confianca_alta_nao_marca_confianca_baixa() {
        let conta =
            consolidar_valores(conta_de(vec![arquivo_teste(Tipo::Comprovante, Some(150), Confianca::Alta)]), HOJE);
        assert_eq!(conta.valor_final, Some(150));
        assert!(!conta.confianca_baixa);
    }

    #[test]
    fn caminho_d_um_comprovante_confianca_baixa_ocr_marca_confianca_baixa_e_observacao() {
        let conta =
            consolidar_valores(conta_de(vec![arquivo_teste(Tipo::Comprovante, Some(150), Confianca::Baixa)]), HOJE);
        assert_eq!(conta.valor_final, Some(150));
        assert!(conta.confianca_baixa);
        assert!(conta.observacao.unwrap().contains("OCR"));
    }

    #[test]
    fn caminho_a_so_documento_sem_comprovante_legivel_confianca_baixa_marca_confianca_baixa() {
        let conta =
            consolidar_valores(conta_de(vec![arquivo_teste(Tipo::Documento, Some(200), Confianca::Baixa)]), HOJE);
        assert_eq!(conta.valor_final, Some(200));
        assert!(conta.confianca_baixa);
    }

    #[test]
    fn caminho_b_consolidacao_valores_iguais_fonte_baixa_entre_identicas_marca_confianca_baixa() {
        let conta = consolidar_valores(
            conta_de(vec![
                arquivo_teste(Tipo::Comprovante, Some(300), Confianca::Alta),
                arquivo_teste(Tipo::Comprovante, Some(300), Confianca::Baixa),
            ]),
            HOJE,
        );
        assert_eq!(conta.valor_final, Some(300));
        assert!(conta.consolidado);
        assert!(conta.confianca_baixa);
    }

    #[test]
    fn caminho_c_divergencia_fonte_vencedora_com_confianca_baixa_marca_confianca_baixa() {
        let conta = consolidar_valores(
            conta_de(vec![
                arquivo_teste(Tipo::Comprovante, Some(100), Confianca::Baixa),
                arquivo_teste(Tipo::Comprovante, Some(200), Confianca::Alta),
            ]),
            HOJE,
        );
        assert!(conta.valores_divergentes);
        // vencedor é o maior (nenhum bate com documento) = 200, confiança alta
        assert_eq!(conta.valor_final, Some(200));
        assert!(!conta.confianca_baixa);
    }

    // ---- consolidarValores — vencimento (Bloco B3) ----

    fn com_vencimento(tipo: Tipo, valor: i64, vencimento: &str) -> Arquivo {
        let mut a = arquivo_teste(tipo, Some(valor), Confianca::Alta);
        a.vencimento = Some(vencimento.to_string());
        a
    }

    #[test]
    fn documento_com_vencimento_conta_herda_a_data() {
        let conta = consolidar_valores(conta_de(vec![com_vencimento(Tipo::Documento, 150, "2026-09-12")]), HOJE);
        assert_eq!(conta.vencimento.as_deref(), Some("2026-09-12"));
    }

    #[test]
    fn so_comprovante_sem_documento_vencimento_fica_none() {
        let conta = consolidar_valores(conta_de(vec![com_vencimento(Tipo::Comprovante, 150, "2026-09-12")]), HOJE);
        assert_eq!(conta.vencimento, None);
    }

    #[test]
    fn nenhum_arquivo_com_vencimento_extraido_fica_none_nunca_fabrica() {
        let conta = consolidar_valores(
            conta_de(vec![
                arquivo_teste(Tipo::Documento, Some(150), Confianca::Alta),
                arquivo_teste(Tipo::Comprovante, Some(150), Confianca::Alta),
            ]),
            HOJE,
        );
        assert_eq!(conta.vencimento, None);
    }

    #[test]
    fn dois_documentos_so_o_segundo_com_vencimento_usa_o_que_tem_data() {
        let conta = consolidar_valores(
            conta_de(vec![
                arquivo_teste(Tipo::Documento, Some(150), Confianca::Alta),
                com_vencimento(Tipo::Documento, 150, "2026-01-05"),
            ]),
            HOJE,
        );
        assert_eq!(conta.vencimento.as_deref(), Some("2026-01-05"));
    }

    #[test]
    fn conta_anulada_ainda_recebe_vencimento_se_o_documento_tiver_um() {
        let mut doc = com_vencimento(Tipo::Documento, 0, "2026-03-10");
        doc.anulada = true;
        let conta = consolidar_valores(conta_de(vec![doc]), HOJE);
        assert_eq!(conta.valor_final, Some(0));
        assert_eq!(conta.vencimento.as_deref(), Some("2026-03-10"));
    }

    // ---- consolidarValores — "1º vencimento" (desconto por pagamento
    // antecipado; RE_VENCIMENTO_TABELA_FEBRABAN, extrator_valores.py).

    fn com_desconto(vencimento_geral: &str, desconto_valor: i64, desconto_ate: &str) -> Arquivo {
        let mut a = com_vencimento(Tipo::Documento, 20000, vencimento_geral);
        a.desconto_valor = Some(desconto_valor);
        a.desconto_ate = Some(desconto_ate.to_string());
        a
    }

    #[test]
    fn antes_do_prazo_do_desconto_vencimento_mostrado_e_a_data_do_desconto() {
        let conta = consolidar_valores(conta_de(vec![com_desconto("2026-09-10", 1000, "2026-09-05")]), "2026-09-01");
        assert_eq!(conta.vencimento.as_deref(), Some("2026-09-05"));
    }

    #[test]
    fn no_proprio_dia_do_prazo_do_desconto_inclusive_ainda_mostra_a_data_do_desconto() {
        let conta = consolidar_valores(conta_de(vec![com_desconto("2026-09-10", 1000, "2026-09-05")]), "2026-09-05");
        assert_eq!(conta.vencimento.as_deref(), Some("2026-09-05"));
    }

    #[test]
    fn depois_do_prazo_do_desconto_volta_a_mostrar_a_data_geral_de_vencimento() {
        let conta = consolidar_valores(conta_de(vec![com_desconto("2026-09-10", 1000, "2026-09-05")]), "2026-09-06");
        assert_eq!(conta.vencimento.as_deref(), Some("2026-09-10"));
    }

    #[test]
    fn sem_desconto_no_documento_comportamento_inalterado_usa_a_data_geral() {
        let conta =
            consolidar_valores(conta_de(vec![com_vencimento(Tipo::Documento, 20000, "2026-09-10")]), "2026-09-01");
        assert_eq!(conta.vencimento.as_deref(), Some("2026-09-10"));
    }

    // ---- agrupar / chave_grupo — cenários sintéticos dos casos reais ----
    // (mesmos cenários de teste/scanner.test.js "dados reais", recriados com
    // dados sintéticos em vez de ler a pasta pessoal do usuário.)

    use crate::scanner::analise_arquivo::analisar_arquivo;
    use crate::scanner::dicionario::Dicionario;

    fn analisar_com_valor(nome: &str, dic: &Dicionario, valor: Option<i64>, confianca: Confianca) -> Arquivo {
        let mut a = analisar_arquivo(Path::new(nome), "2025", "DEZ", dic);
        a.valor_extraido = valor;
        a.confianca = confianca;
        a
    }

    #[test]
    fn regressao_tres_comprovantes_de_aluguel_com_mesmo_valor_viram_uma_conta_consolidada() {
        let dic = Dicionario::exemplo();
        let arquivos = vec![
            analisar_com_valor("Boleto Aluguel DEZ25.pdf", &dic, None, Confianca::Pendente),
            analisar_com_valor("Aluguel DEZ25 pago.pdf", &dic, Some(120000), Confianca::Alta),
            analisar_com_valor("Aluguel DEZ25 pago (recibo).pdf", &dic, Some(120000), Confianca::Alta),
        ];
        let contas = agrupar(arquivos, HOJE);
        assert_eq!(contas.len(), 1);
        assert_eq!(contas[0].arquivos.len(), 3);
        assert!(contas[0].consolidado);
        assert!(contas[0].observacao.as_deref().unwrap_or("").to_lowercase().contains("consolidad"));
    }

    #[test]
    fn regressao_luz_e_light_no_mesmo_mes_formam_uma_linha_de_energia() {
        let dic = Dicionario::exemplo();
        let arquivos = vec![
            analisar_com_valor("Fatura Luz DEZ25.pdf", &dic, None, Confianca::Pendente),
            analisar_com_valor("Fatura Light DEZ25 paga.jpeg", &dic, Some(45000), Confianca::Alta),
        ];
        let contas = agrupar(arquivos, HOJE);
        let energia: Vec<_> = contas.iter().filter(|c| c.entidade_chave.as_deref() == Some("energia")).collect();
        assert_eq!(energia.len(), 1, "não pode haver duas linhas de energia");
        assert_eq!(energia[0].arquivos.len(), 2);
    }

    #[test]
    fn categoria_da_subpasta_vale_para_o_grupo_em_qualquer_ordem() {
        // Fatura solta no mês + comprovante que a caixa pôs em "Casa": mesma conta de energia.
        let dic = Dicionario::exemplo();
        let solta = analisar_com_valor("Fatura Luz DEZ25.pdf", &dic, None, Confianca::Pendente);
        let mut na_pasta = analisar_com_valor("Fatura Light DEZ25 paga.jpeg", &dic, Some(45000), Confianca::Alta);
        na_pasta.categoria_pasta = Some("Casa".into());
        let mut em_outra = na_pasta.clone();
        em_outra.categoria_pasta = Some("Moradia".into());
        for ordem in [vec![solta.clone(), na_pasta.clone()], vec![na_pasta.clone(), solta.clone()]] {
            let contas = agrupar(ordem, HOJE);
            assert_eq!(contas.len(), 1);
            assert_eq!(contas[0].categoria, "Casa", "a subpasta ganha do dicionário");
        }
        // Duas subpastas no mesmo grupo: a primeira em ordem alfabética, seja qual for a ordem.
        for ordem in [vec![em_outra.clone(), solta.clone(), na_pasta.clone()], vec![na_pasta, solta, em_outra]] {
            assert_eq!(agrupar(ordem, HOJE)[0].categoria, "Casa");
        }
    }

    #[test]
    fn regressao_pix_pessoa_1_e_pix_pessoa_2_nao_se_fundem() {
        let dic = Dicionario::exemplo();
        let arquivos = vec![
            analisar_com_valor("Comprovante Pix Pessoa 1.jpg", &dic, Some(5000), Confianca::Alta),
            analisar_com_valor("Comprovante Pix Pessoa 2.jpg", &dic, Some(8000), Confianca::Alta),
        ];
        let contas = agrupar(arquivos, HOJE);
        let pix: Vec<_> = contas.iter().filter(|c| c.entidade_nome.to_lowercase().contains("pix")).collect();
        assert_eq!(pix.len(), 2, "são dois pagamentos distintos");
        for p in pix {
            assert_eq!(p.arquivos.len(), 1);
        }
    }

    #[test]
    fn regressao_parenteticos_nao_contaminam_a_conta_de_agua() {
        let dic = Dicionario::exemplo();
        let arquivos = vec![
            analisar_com_valor(
                "Comprovante Pix Pessoa 1 (Restaurante, Farmacia).jpg",
                &dic,
                Some(3000),
                Confianca::Alta,
            ),
            analisar_com_valor("Fatura Agua DEZ25.pdf", &dic, Some(9000), Confianca::Alta),
        ];
        let contas = agrupar(arquivos, HOJE);
        let agua = contas.iter().find(|c| c.entidade_chave.as_deref() == Some("agua"));
        let agua = agua.expect("deve existir conta de Água");
        for a in &agua.arquivos {
            assert!(
                !a.nome_arquivo.to_lowercase().contains("pix"),
                "Pix vazou para a conta de Água: {}",
                a.nome_arquivo
            );
        }
    }

    #[test]
    fn fatura_anulada_vira_zero() {
        let dic = Dicionario::exemplo();
        let arquivos = vec![analisar_com_valor("Fatura Gas (Anulada).pdf", &dic, None, Confianca::Pendente)];
        let contas = agrupar(arquivos, HOJE);
        assert_eq!(contas[0].valor_final, Some(0));
        assert_eq!(contas[0].origem, Some(Origem::Anulada));
    }

    // ---- Faixas de pagamento e data de pagamento ().

    #[test]
    fn faixas_vem_do_documento_e_data_de_pagamento_do_comprovante() {
        use crate::scanner::faixas::{FaixaPagamento, TipoFaixa};
        let faixa = |tipo| FaixaPagamento { ate: Some("2026-06-26".into()), valor_centavos: 8000, tipo, regra: None };
        let mut doc = com_vencimento(Tipo::Documento, 8000, "2026-06-26");
        doc.faixas = Some(vec![faixa(TipoFaixa::Normal)]);
        let mut comp = arquivo_teste(Tipo::Comprovante, Some(8000), Confianca::Alta);
        comp.faixas = Some(vec![faixa(TipoFaixa::Desconto)]);
        comp.data_pagamento = Some("2026-04-01".into());

        let conta = consolidar_valores(conta_de(vec![comp, doc]), HOJE);
        assert_eq!(conta.faixas, Some(vec![faixa(TipoFaixa::Normal)]));
        assert_eq!(conta.data_pagamento.as_deref(), Some("2026-04-01"));
    }

    #[test]
    fn conta_so_com_documento_nao_tem_data_de_pagamento() {
        let conta = consolidar_valores(conta_de(vec![com_vencimento(Tipo::Documento, 100, "2026-01-10")]), HOJE);
        assert!(conta.data_pagamento.is_none());
        assert!(conta.faixas.is_none());
    }

    // ---- consolidarValores — confirmação por duas fontes independentes ----

    fn faixa_de(tipo: crate::scanner::faixas::TipoFaixa, valor: i64) -> FaixaPagamento {
        FaixaPagamento { ate: Some("2026-01-10".into()), valor_centavos: valor, tipo, regra: None }
    }

    #[test]
    fn fatura_e_comprovante_com_o_mesmo_valor_confirmam_mesmo_com_confianca_baixa() {
        let conta = consolidar_valores(
            conta_de(vec![
                arquivo_teste(Tipo::Documento, Some(15000), Confianca::Baixa),
                arquivo_teste(Tipo::Comprovante, Some(15000), Confianca::Baixa),
            ]),
            HOJE,
        );
        assert_eq!(conta.valor_final, Some(15000));
        assert!(conta.valor_confirmado);
        assert!(!conta.confianca_baixa);
        assert!(!conta.observacao.as_deref().unwrap_or("").contains("OCR"));
        // A confiança gravada por arquivo continua a mesma.
        assert!(conta.arquivos.iter().all(|a| a.confianca == Confianca::Baixa));
    }

    #[test]
    fn comprovante_igual_a_uma_faixa_da_fatura_confirma() {
        use crate::scanner::faixas::TipoFaixa;
        let mut doc = arquivo_teste(Tipo::Documento, None, Confianca::Nenhuma);
        doc.faixas = Some(vec![faixa_de(TipoFaixa::Desconto, 7500), faixa_de(TipoFaixa::Normal, 8000)]);
        let comp = arquivo_teste(Tipo::Comprovante, Some(7500), Confianca::Baixa);

        let conta = consolidar_valores(conta_de(vec![doc, comp]), HOJE);
        assert_eq!(conta.valor_final, Some(7500));
        assert!(conta.valor_confirmado);
        assert!(!conta.confianca_baixa);
    }

    #[test]
    fn comprovante_fora_de_todas_as_faixas_continua_com_confianca_baixa() {
        use crate::scanner::faixas::TipoFaixa;
        let mut doc = arquivo_teste(Tipo::Documento, None, Confianca::Nenhuma);
        doc.faixas = Some(vec![faixa_de(TipoFaixa::Normal, 8000)]);
        let comp = arquivo_teste(Tipo::Comprovante, Some(7800), Confianca::Baixa);

        let conta = consolidar_valores(conta_de(vec![doc, comp]), HOJE);
        assert!(!conta.valor_confirmado);
        assert!(conta.confianca_baixa);
    }

    #[test]
    fn fatura_e_comprovante_com_valores_diferentes_nao_confirmam() {
        let conta = consolidar_valores(
            conta_de(vec![
                arquivo_teste(Tipo::Documento, Some(15000), Confianca::Alta),
                arquivo_teste(Tipo::Comprovante, Some(15100), Confianca::Baixa),
            ]),
            HOJE,
        );
        assert!(!conta.valor_confirmado);
        assert!(conta.confianca_baixa);
    }

    #[test]
    fn comprovantes_duplicados_consolidados_nao_contam_como_segunda_fonte() {
        let conta = consolidar_valores(
            conta_de(vec![
                arquivo_teste(Tipo::Comprovante, Some(300), Confianca::Baixa),
                arquivo_teste(Tipo::Comprovante, Some(300), Confianca::Baixa),
            ]),
            HOJE,
        );
        assert!(conta.consolidado);
        assert!(!conta.valor_confirmado);
        assert!(conta.confianca_baixa);
    }

    #[test]
    fn dois_documentos_iguais_sem_comprovante_nao_confirmam() {
        let conta = consolidar_valores(
            conta_de(vec![
                arquivo_teste(Tipo::Documento, Some(200), Confianca::Baixa),
                arquivo_teste(Tipo::Documento, Some(200), Confianca::Baixa),
            ]),
            HOJE,
        );
        assert!(!conta.valor_confirmado);
        assert!(conta.confianca_baixa);
    }

    #[test]
    fn valor_zero_nunca_confirma() {
        use crate::scanner::faixas::TipoFaixa;
        let mut doc = arquivo_teste(Tipo::Documento, Some(0), Confianca::Baixa);
        doc.faixas = Some(vec![faixa_de(TipoFaixa::Normal, 0)]);
        let conta =
            consolidar_valores(conta_de(vec![doc, arquivo_teste(Tipo::Comprovante, Some(0), Confianca::Baixa)]), HOJE);
        assert!(!conta.valor_confirmado);
        assert!(conta.confianca_baixa);
    }

    #[test]
    fn conta_anulada_nao_e_confirmada() {
        let mut doc = arquivo_teste(Tipo::Documento, Some(0), Confianca::Alta);
        doc.anulada = true;
        let conta = consolidar_valores(conta_de(vec![doc]), HOJE);
        assert!(!conta.valor_confirmado);
    }

    #[test]
    fn agrupar_preserva_ordem_estavel_com_grupos_intercalados() {
        let arquivo_com_nome = |nome: &str, grupo: &str| {
            let mut a = arquivo_teste(Tipo::Documento, None, Confianca::Alta);
            a.nome_arquivo = nome.to_string();
            a.tokens = vec![grupo.to_string()];
            a.tokens_distintivos = vec![grupo.to_string()];
            a
        };

        let a1 = arquivo_com_nome("grupoA_1.pdf", "grupoa");
        let b1 = arquivo_com_nome("grupoB_1.pdf", "grupob");
        let c1 = arquivo_com_nome("grupoC_1.pdf", "grupoc");
        let a2 = arquivo_com_nome("grupoA_2.pdf", "grupoa");
        let b2 = arquivo_com_nome("grupoB_2.pdf", "grupob");
        let c2 = arquivo_com_nome("grupoC_2.pdf", "grupoc");
        let a3 = arquivo_com_nome("grupoA_3.pdf", "grupoa");

        let arquivos = vec![a1, b1, c1, a2, b2, c2, a3];
        let contas = agrupar(arquivos, HOJE);

        assert_eq!(contas.len(), 3);
        assert_eq!(contas[0].arquivos.len(), 3);
        assert_eq!(contas[0].arquivos[0].nome_arquivo, "grupoA_1.pdf");
        assert_eq!(contas[0].arquivos[1].nome_arquivo, "grupoA_2.pdf");
        assert_eq!(contas[0].arquivos[2].nome_arquivo, "grupoA_3.pdf");

        assert_eq!(contas[1].arquivos.len(), 2);
        assert_eq!(contas[1].arquivos[0].nome_arquivo, "grupoB_1.pdf");
        assert_eq!(contas[1].arquivos[1].nome_arquivo, "grupoB_2.pdf");

        assert_eq!(contas[2].arquivos.len(), 2);
        assert_eq!(contas[2].arquivos[0].nome_arquivo, "grupoC_1.pdf");
        assert_eq!(contas[2].arquivos[1].nome_arquivo, "grupoC_2.pdf");
    }

    #[test]
    fn caso_b_consolidacao_filtra_apenas_comprovantes_com_o_valor_consolidado() {
        let conta = consolidar_valores(
            conta_de(vec![
                arquivo_teste(Tipo::Comprovante, None, Confianca::Nenhuma),
                arquivo_teste(Tipo::Comprovante, Some(300), Confianca::Alta),
                arquivo_teste(Tipo::Comprovante, Some(300), Confianca::Alta),
            ]),
            HOJE,
        );
        assert!(conta.consolidado);
        assert_eq!(conta.valor_final, Some(300));
        assert_eq!(conta.origem, Some(Origem::Comprovante));
        assert!(!conta.confianca_baixa);
        assert!(conta.observacao.as_deref().is_some_and(|o| o.contains("2 comprovantes")));
    }

    #[test]
    fn fmt_brl_formata_positivos_zero_e_negativos() {
        assert_eq!(fmt_brl(0), "R$ 0,00");
        assert_eq!(fmt_brl(5), "R$ 0,05");
        assert_eq!(fmt_brl(123_456), "R$ 1.234,56");
        assert_eq!(fmt_brl(-5), "-R$ 0,05");
        assert_eq!(fmt_brl(-123_456), "-R$ 1.234,56");
        assert_eq!(fmt_brl(i64::MIN), "-R$ 92.233.720.368.547.758,08");
    }

    #[test]
    fn b_rust_1_dois_arquivos_nao_conta_geram_entidade_chave_distinta_mantendo_nome() {
        let dic = Dicionario::exemplo();
        let a1 = analisar_com_valor("manual de instrucoes.pdf", &dic, Some(1_000), Confianca::Alta);
        let a2 = analisar_com_valor("inspecao veicular.pdf", &dic, Some(2_000), Confianca::Alta);
        assert!(a1.nao_conta && a2.nao_conta);

        let contas = agrupar(vec![a1, a2], HOJE);
        assert_eq!(contas.len(), 2);
        assert_eq!(contas[0].entidade_nome, "Não classificado");
        assert_eq!(contas[1].entidade_nome, "Não classificado");
        assert!(contas[0].entidade_chave.is_some());
        assert!(contas[1].entidade_chave.is_some());
        assert_ne!(contas[0].entidade_chave, contas[1].entidade_chave);
    }
}
