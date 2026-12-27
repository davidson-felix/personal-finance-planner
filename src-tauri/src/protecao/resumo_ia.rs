//! Camada 8 (Resumo para IA): `resumo-ia.json` com o patrimônio e a divisão por classe, nada por
//! posição. O payload é o `ResumoIADto`; antes de gravar, `conferir_chaves` compara o JSON com a lista
//! fechada do P6 §4 e recusa qualquer campo a mais (`RESUMO_CAMPOS_PROIBIDOS`). Ligar grava o arquivo, desligar
//! apaga; o log guarda só os códigos `resumo_gravado` e `resumo_apagado`.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use chrono::{DateTime, Utc};
use serde_json::Value;
use sqlx::SqlitePool;

use super::contrato::{ResumoIADto, ResumoIAItemClasseDto, ResumoIAResultadoDto};
use super::erro::{Codigo, ProtecaoErro};
use super::pastas::{self, Ambiente, Sistema};
use super::MUDANCA_DE_CAMADA;
use crate::concorrencia::bloqueante_com_vaga;
use crate::portfolio::{listar_logic_em, metas::classe_por_tipo};

pub(crate) const NOME_ARQUIVO: &str = "resumo-ia.json";
/// Teto do domínio (P12 T-R7): 10 bilhões de reais. Soma maior que isso é erro, não número.
pub(crate) const TETO_CENTAVOS: i64 = 1_000_000_000_000;
const BP_TOTAL: i64 = 10_000;

const CHAVES_RAIZ: [&str; 5] = ["geradoEm", "patrimonioTotalCentavosBrl", "porClasse", "porDestino", "metasProgresso"];
const CHAVES_CLASSE: [&str; 3] = ["classe", "totalCentavosBrl", "percentualBp"];
const CHAVES_DESTINO: [&str; 2] = ["destino", "totalCentavosBrl"];
const CHAVES_META: [&str; 5] =
    ["metaId", "metaNome", "valorAtualCentavos", "valorAlvoCentavos", "percentualConcluidoBp"];

const SQL_LIGAR: &str = "UPDATE protecao_config SET resumo_ia_caminho = ?, resumo_ia_ativo = 1, \
     atualizado_em = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = 1";
const SQL_DESLIGAR: &str = "UPDATE protecao_config SET resumo_ia_ativo = 0, resumo_ia_caminho = NULL, \
     atualizado_em = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = 1";
const SQL_LER_CAMINHO: &str = "SELECT resumo_ia_caminho FROM protecao_config WHERE id = 1";
const SQL_GRAVADO: &str = "INSERT INTO protecao_log (camada, acao, detalhes, registrado_em) \
     VALUES ('resumoIA', 'configurar', 'resumo_gravado', ?)";
const SQL_APAGADO: &str = "INSERT INTO protecao_log (camada, acao, detalhes, registrado_em) \
     VALUES ('resumoIA', 'configurar', 'resumo_apagado', ?)";

fn carimbo(agora: DateTime<Utc>) -> String {
    agora.format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string()
}

/// Erro de texto da carteira ou da vaga: o texto pode carregar caminho, então só o tipo vai ao log.
fn interno(origem: &'static str) -> impl Fn(String) -> ProtecaoErro {
    move |_| {
        tracing::warn!(origem, "falha interna no resumo para IA");
        Codigo::ErroInterno.into()
    }
}

/// Parte de cada classe em pontos-base: piso da divisão e o resto vai, um ponto por classe, para as maiores
/// frações; empate fica com a última da lista. A soma fecha em 10000.
fn ratear_bp(valores: &[i64], total: i64) -> Vec<i64> {
    if total <= 0 {
        return vec![0; valores.len()];
    }
    let mut partes: Vec<(i64, i128)> = valores
        .iter()
        .map(|v| {
            let bruto = i128::from(*v) * i128::from(BP_TOTAL);
            ((bruto / i128::from(total)) as i64, bruto % i128::from(total))
        })
        .collect();
    let sobra = BP_TOTAL - partes.iter().map(|(bp, _)| bp).sum::<i64>();
    let mut ordem: Vec<usize> = (0..partes.len()).collect();
    ordem.sort_by(|a, b| partes[*b].1.cmp(&partes[*a].1).then(b.cmp(a)));
    for indice in ordem.into_iter().take(sobra.max(0) as usize) {
        partes[indice].0 += 1;
    }
    partes.into_iter().map(|(bp, _)| bp).collect()
}

/// Soma por classe (posição sem classe ou sem cotação fica de fora, como na tela de alocação), com `checked_add`.
/// Classe sem valor não entra. Devolve o total e as classes da maior para a menor, empate por nome.
pub(crate) fn agregar_por_classe(
    posicoes: &[(String, Option<i64>)],
) -> Result<(i64, Vec<ResumoIAItemClasseDto>), ProtecaoErro> {
    let mut somas: Vec<(&'static str, i64)> = Vec::new();
    let mut total: i64 = 0;
    for (tipo, valor) in posicoes {
        let (Some(classe), Some(valor)) = (classe_por_tipo(tipo), valor.filter(|v| *v > 0)) else { continue };
        let fora_do_teto = || ProtecaoErro::from(Codigo::ErroInterno);
        total = total.checked_add(valor).filter(|t| *t <= TETO_CENTAVOS).ok_or_else(fora_do_teto)?;
        match somas.iter_mut().find(|(nome, _)| *nome == classe) {
            Some((_, soma)) => *soma += valor,
            None => somas.push((classe, valor)),
        }
    }
    somas.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(b.0)));
    let bps = ratear_bp(&somas.iter().map(|(_, v)| *v).collect::<Vec<_>>(), total);
    let classes = somas
        .into_iter()
        .zip(bps)
        .map(|((classe, total_centavos_brl), percentual_bp)| ResumoIAItemClasseDto {
            classe: classe.to_string(),
            total_centavos_brl,
            percentual_bp,
        })
        .collect();
    Ok((total, classes))
}

/// Monta o payload a partir das posições já lidas: patrimônio e classes saem do mesmo vetor, então fecham.
pub(crate) fn montar(
    posicoes: &[(String, Option<i64>)],
    agora: DateTime<Utc>,
) -> Result<ResumoIADto, ProtecaoErro> {
    let (patrimonio_total_centavos_brl, por_classe) = agregar_por_classe(posicoes)?;
    Ok(ResumoIADto {
        gerado_em: carimbo(agora),
        patrimonio_total_centavos_brl,
        por_classe,
        por_destino: Vec::new(),
        metas_progresso: Vec::new(),
    })
}

/// Lê a carteira numa transação só (um retrato do banco) e monta o resumo. A prévia usa a mesma função.
pub(crate) async fn gerar(pool: &SqlitePool, agora: DateTime<Utc>) -> Result<ResumoIADto, ProtecaoErro> {
    let mut leitura = pool.begin().await?;
    let carteira = listar_logic_em(&mut leitura).await.map_err(interno("carteira"))?;
    drop(leitura);
    let posicoes: Vec<(String, Option<i64>)> =
        carteira.into_iter().map(|p| (p.tipo, p.valor_atual_centavos_brl)).collect();
    montar(&posicoes, agora)
}

fn so_estas_chaves(valor: &Value, permitidas: &[&str]) -> bool {
    valor.as_object().is_some_and(|objeto| objeto.keys().all(|k| permitidas.contains(&k.as_str())))
}

fn itens_com_chaves(valor: Option<&Value>, permitidas: &[&str]) -> bool {
    valor.and_then(Value::as_array).is_some_and(|lista| lista.iter().all(|item| so_estas_chaves(item, permitidas)))
}

/// Trava do P6 §4: o JSON só pode ter as chaves da lista fechada, em qualquer nível.
pub(crate) fn conferir_chaves(json: &Value) -> Result<(), ProtecaoErro> {
    let permitido = so_estas_chaves(json, &CHAVES_RAIZ)
        && itens_com_chaves(json.get("porClasse"), &CHAVES_CLASSE)
        && itens_com_chaves(json.get("porDestino"), &CHAVES_DESTINO)
        && itens_com_chaves(json.get("metasProgresso"), &CHAVES_META);
    if permitido {
        Ok(())
    } else {
        Err(Codigo::ResumoCamposProibidos.into())
    }
}

fn serializar(resumo: &ResumoIADto) -> Result<Vec<u8>, ProtecaoErro> {
    let json = serde_json::to_value(resumo).map_err(|_| ProtecaoErro::from(Codigo::ErroInterno))?;
    conferir_chaves(&json)?;
    serde_json::to_vec_pretty(&json).map_err(|_| Codigo::ErroInterno.into())
}

/// Prévia: o payload que `gravar` escreveria agora, depois da mesma conferência de chaves.
pub(crate) async fn previa(pool: &SqlitePool, agora: DateTime<Utc>) -> Result<ResumoIADto, ProtecaoErro> {
    let resumo = gerar(pool, agora).await?;
    serializar(&resumo)?;
    Ok(resumo)
}

/// Liga a camada: gera, recusa pasta de nuvem, grava de forma atômica e só então marca o flag. Se a gravação
/// do flag falha, o arquivo recém-escrito é apagado. Chamar de novo atualiza o arquivo.
pub(crate) async fn gravar(
    pool: &SqlitePool,
    pasta: &Path,
    ambiente: Arc<dyn Ambiente>,
    sistema: Arc<dyn Sistema>,
    agora: DateTime<Utc>,
) -> Result<ResumoIAResultadoDto, ProtecaoErro> {
    let conteudo = serializar(&gerar(pool, agora).await?)?;
    let destino = pasta.join(NOME_ARQUIVO);
    let texto_do_destino = destino.to_string_lossy().into_owned();

    let rota = texto_do_destino.clone();
    let em_nuvem =
        bloqueante_com_vaga(move || !pastas::varrer(ambiente.as_ref(), sistema.as_ref(), &[rota]).is_empty())
            .await
            .map_err(interno("vaga"))?;
    if em_nuvem {
        return Err(Codigo::PastaSincronizadaAlerta.into());
    }

    let _camada = MUDANCA_DE_CAMADA.lock().await;
    let ja_ligado = caminho_gravado(pool).await?.is_some();
    let (alvo, bytes) = (destino.clone(), conteudo);
    let tamanho_bytes = bloqueante_com_vaga(move || -> Result<u64, ProtecaoErro> {
        crate::gravacao::gravar_atomico(&alvo, &bytes)?;
        Ok(bytes.len() as u64)
    })
    .await
    .map_err(interno("vaga"))??;

    if let Err(erro) = registrar_ligado(pool, &texto_do_destino, agora).await {
        // Só apaga o que esta chamada criou: numa atualização o arquivo é o mesmo que a camada ligada já aponta.
        if !ja_ligado {
            let alvo = destino;
            let _ = bloqueante_com_vaga(move || std::fs::remove_file(alvo)).await;
        }
        return Err(erro);
    }
    Ok(ResumoIAResultadoDto { sucesso: true, caminho_arquivo: texto_do_destino, tamanho_bytes })
}

async fn registrar_ligado(pool: &SqlitePool, caminho: &str, agora: DateTime<Utc>) -> Result<(), ProtecaoErro> {
    let mut transacao = pool.begin().await?;
    sqlx::query(SQL_LIGAR).bind(caminho).execute(&mut *transacao).await?;
    sqlx::query(SQL_GRAVADO).bind(carimbo(agora)).execute(&mut *transacao).await?;
    transacao.commit().await?;
    Ok(())
}

/// Só apaga o que o app mesmo grava: o nome do arquivo guardado no banco tem de ser o do resumo.
fn arquivo_do_resumo(caminho: &str) -> Option<PathBuf> {
    let caminho = PathBuf::from(caminho);
    (caminho.file_name().is_some_and(|nome| nome == NOME_ARQUIVO)).then_some(caminho)
}

/// Desliga a camada e apaga o arquivo. Arquivo já ausente não é erro; camada já desligada não faz nada. Se o
/// flag não grava depois de apagar, o arquivo não volta: o lado que falha é o do dado que sai do disco.
pub(crate) async fn desligar(pool: &SqlitePool, agora: DateTime<Utc>) -> Result<(), ProtecaoErro> {
    let _camada = MUDANCA_DE_CAMADA.lock().await;
    let guardado: Option<String> = sqlx::query_scalar(SQL_LER_CAMINHO).fetch_one(pool).await?;
    let Some(guardado) = guardado else { return Ok(()) };
    if let Some(arquivo) = arquivo_do_resumo(&guardado) {
        let apagado = bloqueante_com_vaga(move || match std::fs::remove_file(arquivo) {
            Err(erro) if erro.kind() != std::io::ErrorKind::NotFound => Err(erro),
            _ => Ok(()),
        })
        .await
        .map_err(interno("vaga"))?;
        apagado?;
    }
    let mut transacao = pool.begin().await?;
    sqlx::query(SQL_DESLIGAR).execute(&mut *transacao).await?;
    sqlx::query(SQL_APAGADO).bind(carimbo(agora)).execute(&mut *transacao).await?;
    transacao.commit().await?;
    Ok(())
}

/// Caminho do último resumo gravado (`None` com a camada desligada); só a tela o vê.
pub(crate) async fn caminho_gravado(pool: &SqlitePool) -> Result<Option<String>, ProtecaoErro> {
    Ok(sqlx::query_scalar(SQL_LER_CAMINHO).fetch_one(pool).await?)
}

#[cfg(test)]
#[path = "tests_resumo.rs"]
mod tests;
