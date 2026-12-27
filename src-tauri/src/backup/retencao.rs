//! Regras de retenção de backups: 7 diários, 4 semanais e 12 mensais.
//!
//! ## Regra única
//! Mantém um arquivo se ele for:
//! 1. O mais recente do seu dia entre os 7 dias mais recentes com backup, **ou**
//! 2. O mais recente da sua semana ISO entre as 4 semanas mais recentes, **ou**
//! 3. O mais recente do seu mês entre os 12 meses mais recentes.
//!
//! Apaga o resto. Nunca apaga o arquivo mais recente nem nome que não siga
//! `planejador_backup_AAAAMMDD_HHMM.db`.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

use chrono::{Datelike, NaiveDate, NaiveDateTime};

/// Representa um arquivo de backup encontrado no disco.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ArquivoBackup {
    pub caminho: PathBuf,
    pub data_hora: Option<NaiveDateTime>,
}

impl ArquivoBackup {
    /// Constrói `ArquivoBackup` a partir de um caminho, extraindo data/hora se seguir o padrão.
    pub fn de_caminho(caminho: impl Into<PathBuf>) -> Self {
        let caminho = caminho.into();
        let data_hora = caminho.file_name().and_then(|n| n.to_str()).and_then(extrair_data_hora);
        Self { caminho, data_hora }
    }

    /// Nome do arquivo.
    #[cfg(test)]
    pub fn nome(&self) -> &str {
        self.caminho.file_name().and_then(|n| n.to_str()).unwrap_or("")
    }
}

/// Extrai a data/hora do nome se ele seguir o formato estrito `planejador_backup_AAAAMMDD_HHMM.db`.
pub(crate) fn extrair_data_hora(nome: &str) -> Option<NaiveDateTime> {
    let miolo = nome.strip_prefix("planejador_backup_")?.strip_suffix(".db")?;
    if miolo.len() != 13 {
        return None;
    }
    NaiveDateTime::parse_from_str(miolo, "%Y%m%d_%H%M").ok()
}

/// Retorna as 4 semanas ISO mais recentes a partir de `hoje` (semana de `hoje` e as 3 semanas anteriores).
fn semanas_recentes(hoje: NaiveDate) -> HashSet<(i32, u32)> {
    let mut semanas = HashSet::with_capacity(4);
    for i in 0..4 {
        let d = hoje - chrono::Duration::days(i * 7);
        let w = d.iso_week();
        semanas.insert((w.year(), w.week()));
    }
    semanas
}

/// Retorna os 12 meses civis mais recentes a partir de `hoje` (mês de `hoje` e os 11 meses anteriores).
fn meses_recentes(hoje: NaiveDate) -> HashSet<(i32, u32)> {
    let mut meses = HashSet::with_capacity(12);
    let mut ano = hoje.year();
    let mut mes = hoje.month();
    for _ in 0..12 {
        meses.insert((ano, mes));
        if mes == 1 {
            mes = 12;
            ano -= 1;
        } else {
            mes -= 1;
        }
    }
    meses
}

/// Função pura que calcula quais arquivos de backup devem ser apagados.
///
/// Regras:
/// - Arquivos com nome fora do padrão `planejador_backup_AAAAMMDD_HHMM.db` NUNCA são apagados.
/// - O arquivo mais recente de todos NUNCA é apagado.
/// - Mantém um arquivo se:
///   1. For o mais recente do seu dia entre os 7 dias mais recentes com backup; **ou**
///   2. For o mais recente da sua semana ISO entre as 4 semanas mais recentes; **ou**
///   3. For o mais recente do seu mês entre os 12 meses mais recentes.
/// - Apaga o resto.
pub fn a_apagar(arquivos: &[ArquivoBackup], hoje: NaiveDate) -> Vec<ArquivoBackup> {
    // Separa os arquivos válidos (com data_hora reconhecida).
    let validos: Vec<&ArquivoBackup> = arquivos.iter().filter(|a| a.data_hora.is_some()).collect();
    if validos.is_empty() {
        return Vec::new();
    }

    // 1. Arquivo mais recente de todos (nunca pode ser apagado).
    let max_data_hora = validos.iter().filter_map(|a| a.data_hora).max();

    // 2. Agrupamentos dos backups válidos:
    // Mais recente por dia
    let mut mais_recente_por_dia: HashMap<NaiveDate, &ArquivoBackup> = HashMap::new();
    // Mais recente por semana ISO (ano ISO, semana ISO)
    let mut mais_recente_por_semana: HashMap<(i32, u32), &ArquivoBackup> = HashMap::new();
    // Mais recente por mês civil (ano, mês)
    let mut mais_recente_por_mes: HashMap<(i32, u32), &ArquivoBackup> = HashMap::new();

    for arq in &validos {
        let dt = arq.data_hora.unwrap();
        let dia = dt.date();
        let w = dt.date().iso_week();
        let semana = (w.year(), w.week());
        let mes = (dt.date().year(), dt.date().month());

        mais_recente_por_dia
            .entry(dia)
            .and_modify(|atual| {
                if dt > atual.data_hora.unwrap() {
                    *atual = arq;
                }
            })
            .or_insert(arq);

        mais_recente_por_semana
            .entry(semana)
            .and_modify(|atual| {
                if dt > atual.data_hora.unwrap() {
                    *atual = arq;
                }
            })
            .or_insert(arq);

        mais_recente_por_mes
            .entry(mes)
            .and_modify(|atual| {
                if dt > atual.data_hora.unwrap() {
                    *atual = arq;
                }
            })
            .or_insert(arq);
    }

    // Janelas de retenção:
    // - Os 7 dias mais recentes COM BACKUP
    let mut datas_com_backup: Vec<NaiveDate> = mais_recente_por_dia.keys().copied().collect();
    datas_com_backup.sort_unstable_by(|a, b| b.cmp(a));
    let dias_elegiveis: HashSet<NaiveDate> = datas_com_backup.into_iter().take(7).collect();

    // - As 4 semanas ISO mais recentes a partir de hoje
    let semanas_elegiveis = semanas_recentes(hoje);

    // - Os 12 meses mais recentes a partir de hoje
    let meses_elegiveis = meses_recentes(hoje);

    // Identifica quais caminhos devem ser mantidos
    let mut manter: HashSet<&Path> = HashSet::new();

    // O mais recente geral
    for arq in &validos {
        if arq.data_hora == max_data_hora {
            manter.insert(&arq.caminho);
        }
    }

    // Mantém o mais recente dos 7 dias com backup
    for dia in &dias_elegiveis {
        if let Some(arq) = mais_recente_por_dia.get(dia) {
            manter.insert(&arq.caminho);
        }
    }

    // Mantém o mais recente das 4 semanas mais recentes
    for sem in &semanas_elegiveis {
        if let Some(arq) = mais_recente_por_semana.get(sem) {
            manter.insert(&arq.caminho);
        }
    }

    // Mantém o mais recente dos 12 meses mais recentes
    for mes in &meses_elegiveis {
        if let Some(arq) = mais_recente_por_mes.get(mes) {
            manter.insert(&arq.caminho);
        }
    }

    // Retorna todos os backups válidos que NÃO estão em `manter`.
    // Nomes fora do padrão (data_hora == None) NUNCA são apagados.
    arquivos.iter().filter(|arq| arq.data_hora.is_some() && !manter.contains(arq.caminho.as_path())).cloned().collect()
}

/// Aplica a política de retenção na pasta de backups considerando a data atual:
/// - Apaga os arquivos indicados por `a_apagar`.
/// - Remove arquivos `.parcial` com mais de 1 dia.
///
/// Retorna a quantidade total de arquivos apagados.
#[cfg(test)]
pub fn aplicar_retencao(pasta: &Path) -> Result<usize, String> {
    aplicar_retencao_em(pasta, chrono::Local::now().date_naive())
}

/// Aplica a política de retenção na pasta de backups considerando uma data de referência `hoje`.
pub fn aplicar_retencao_em(pasta: &Path, hoje: NaiveDate) -> Result<usize, String> {
    if !pasta.exists() || !pasta.is_dir() {
        return Ok(0);
    }

    let entradas =
        std::fs::read_dir(pasta).map_err(|e| format!("não foi possível listar backups em {pasta:?}: {e}"))?;

    let mut arquivos_backup = Vec::new();
    let mut parciais_a_remover = Vec::new();
    let agora_sys = std::time::SystemTime::now();
    let um_dia = std::time::Duration::from_secs(24 * 3600);

    for entrada in entradas.flatten() {
        let caminho = entrada.path();
        if !caminho.is_file() {
            continue;
        }

        let nome = match caminho.file_name().and_then(|n| n.to_str()) {
            Some(n) => n,
            None => continue,
        };

        if nome.ends_with(".parcial") {
            let mut tem_mais_de_um_dia = false;

            // Critério 1: metadata modificado no filesystem > 24 horas
            if let Ok(meta) = caminho.metadata() {
                if let Ok(modificado) = meta.modified() {
                    if let Ok(idade) = agora_sys.duration_since(modificado) {
                        if idade >= um_dia {
                            tem_mais_de_um_dia = true;
                        }
                    }
                }
            }

            // Critério 2: data no nome (ex.: planejador_backup_AAAAMMDD_HHMM.db.parcial)
            if !tem_mais_de_um_dia {
                if let Some(sem_parcial) = nome.strip_suffix(".parcial") {
                    if let Some(dt) = extrair_data_hora(sem_parcial) {
                        if (hoje - dt.date()).num_days() > 1 {
                            tem_mais_de_um_dia = true;
                        }
                    }
                }
            }

            if tem_mais_de_um_dia {
                parciais_a_remover.push(caminho);
            }
        } else {
            arquivos_backup.push(ArquivoBackup::de_caminho(&caminho));
        }
    }

    let para_apagar = a_apagar(&arquivos_backup, hoje);
    let mut apagados = 0;

    for bkp in para_apagar {
        if std::fs::remove_file(&bkp.caminho).is_ok() {
            apagados += 1;
        }
    }

    for parcial in parciais_a_remover {
        if std::fs::remove_file(&parcial).is_ok() {
            apagados += 1;
        }
    }

    Ok(apagados)
}

/// Extrai a data/hora do nome se ele seguir o formato `planejador_v<N>_para_v<M>_AAAAMMDD_HHMM.db`.
pub(crate) fn extrair_data_hora_pre_migracao(nome: &str) -> Option<NaiveDateTime> {
    let miolo = nome.strip_prefix("planejador_")?.strip_suffix(".db")?;
    let partes: Vec<&str> = miolo.rsplitn(3, '_').collect();
    if partes.len() >= 2 && partes[0].len() == 4 && partes[1].len() == 8 {
        let ts_str = format!("{}_{}", partes[1], partes[0]);
        NaiveDateTime::parse_from_str(&ts_str, "%Y%m%d_%H%M").ok()
    } else {
        None
    }
}

/// Aplica a retenção na pasta de backups pré-migração (`backups/pre-migracao`),
/// mantendo apenas os 5 arquivos mais recentes e removendo eventuais arquivos `.parcial`.
pub fn aplicar_retencao_pre_migracao(pasta: &Path) -> Result<usize, String> {
    if !pasta.exists() || !pasta.is_dir() {
        return Ok(0);
    }

    let entradas = std::fs::read_dir(pasta)
        .map_err(|e| format!("não foi possível listar backups pré-migração em {pasta:?}: {e}"))?;

    let mut arquivos = Vec::new();
    let mut parciais = Vec::new();

    for entrada in entradas.flatten() {
        let caminho = entrada.path();
        if !caminho.is_file() {
            continue;
        }

        let Some(nome) = caminho.file_name().and_then(|n| n.to_str()).map(|s| s.to_string()) else {
            continue;
        };

        if nome.ends_with(".parcial") {
            parciais.push(caminho);
            continue;
        }

        if nome.starts_with("planejador_v") && nome.ends_with(".db") {
            let data_hora = extrair_data_hora_pre_migracao(&nome);
            let mod_time = caminho.metadata().ok().and_then(|m| m.modified().ok());
            arquivos.push((caminho, data_hora, mod_time, nome));
        }
    }

    // Ordena do mais antigo para o mais recente
    arquivos.sort_by(|a, b| a.1.cmp(&b.1).then_with(|| a.2.cmp(&b.2)).then_with(|| a.3.cmp(&b.3)));

    let mut apagados = 0;
    if arquivos.len() > 5 {
        let quant_apagar = arquivos.len() - 5;
        for (caminho, _, _, _) in arquivos.into_iter().take(quant_apagar) {
            if std::fs::remove_file(&caminho).is_ok() {
                apagados += 1;
            }
        }
    }

    for parcial in parciais {
        if std::fs::remove_file(&parcial).is_ok() {
            apagados += 1;
        }
    }

    Ok(apagados)
}

/// Extrai data/hora de pasta ou arquivo pré-restauração a partir do nome.
pub(crate) fn extrair_data_hora_pre_restauracao_nome(nome: &str) -> Option<NaiveDateTime> {
    // `get` em vez de `[..13]`: nome com acento cruzando o byte 13 não pode derrubar o app.
    NaiveDateTime::parse_from_str(nome.get(..13)?, "%Y%m%d_%H%M").ok()
}

/// Aplica a retenção na pasta de backups pré-restauração (`backups/pre-restauracao`),
/// mantendo apenas as 3 pastas mais recentes e removendo eventuais arquivos `.parcial`.
pub fn aplicar_retencao_pre_restauracao(pasta: &Path) -> Result<usize, String> {
    if !pasta.exists() || !pasta.is_dir() {
        return Ok(0);
    }

    let entradas = std::fs::read_dir(pasta)
        .map_err(|e| format!("não foi possível listar backups pré-restauração em {pasta:?}: {e}"))?;

    let mut pastas = Vec::new();
    let mut parciais = Vec::new();

    for entrada in entradas.flatten() {
        let caminho = entrada.path();
        if caminho.is_dir() {
            let Some(nome) = caminho.file_name().and_then(|n| n.to_str()).map(|s| s.to_string()) else {
                continue;
            };
            let data_hora = extrair_data_hora_pre_restauracao_nome(&nome);
            let mod_time = caminho.metadata().ok().and_then(|m| m.modified().ok());
            pastas.push((caminho, data_hora, mod_time, nome));
        } else if caminho.is_file() {
            let Some(nome) = caminho.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            if nome.ends_with(".parcial") {
                parciais.push(caminho);
            }
        }
    }

    // Ordena do mais antigo para o mais recente
    pastas.sort_by(|a, b| a.1.cmp(&b.1).then_with(|| a.2.cmp(&b.2)).then_with(|| a.3.cmp(&b.3)));

    let mut apagados = 0;
    if pastas.len() > 3 {
        let quant_apagar = pastas.len() - 3;
        for (caminho, _, _, _) in pastas.into_iter().take(quant_apagar) {
            if std::fs::remove_dir_all(&caminho).is_ok() {
                apagados += 1;
            }
        }
    }

    for parcial in parciais {
        if std::fs::remove_file(&parcial).is_ok() {
            apagados += 1;
        }
    }

    Ok(apagados)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn um_arquivo_so_nao_e_apagado() {
        let hoje = NaiveDate::from_ymd_opt(2026, 10, 9).unwrap();
        let arquivos = vec![ArquivoBackup::de_caminho("planejador_backup_20261009_1000.db")];
        let apagados = a_apagar(&arquivos, hoje);
        assert!(apagados.is_empty(), "um arquivo único nunca pode ser apagado");
    }

    #[test]
    fn dois_no_mesmo_dia_mantem_apenas_o_mais_recente() {
        let hoje = NaiveDate::from_ymd_opt(2026, 10, 9).unwrap();
        let b1 = ArquivoBackup::de_caminho("planejador_backup_20261009_1000.db");
        let b2 = ArquivoBackup::de_caminho("planejador_backup_20261009_1630.db");
        let apagados = a_apagar(&[b1.clone(), b2.clone()], hoje);
        assert_eq!(apagados.len(), 1);
        assert_eq!(apagados[0].caminho, b1.caminho);
    }

    #[test]
    fn nome_fora_do_padrao_intacto() {
        let hoje = NaiveDate::from_ymd_opt(2026, 10, 9).unwrap();
        let b1 = ArquivoBackup::de_caminho("planejador_backup_20261009_1000.db");
        let b2 = ArquivoBackup::de_caminho("planejador_backup_20261009_1630.db");
        let fora1 = ArquivoBackup::de_caminho("outro_arquivo.txt");
        let fora2 = ArquivoBackup::de_caminho("planejador.db");
        let fora3 = ArquivoBackup::de_caminho("planejador_backup_invalido.db");

        let arquivos = vec![b1.clone(), b2.clone(), fora1, fora2, fora3];
        let apagados = a_apagar(&arquivos, hoje);

        assert_eq!(apagados.len(), 1);
        assert_eq!(apagados[0].caminho, b1.caminho);
    }

    #[test]
    fn o_mais_recente_nunca_apagado() {
        let hoje = NaiveDate::from_ymd_opt(2026, 10, 9).unwrap();
        // Arquivo antigo isolado
        let b_antigo = ArquivoBackup::de_caminho("planejador_backup_20240101_1000.db");
        let apagados = a_apagar(&[b_antigo], hoje);
        assert!(apagados.is_empty(), "o mais recente nunca pode ser apagado");
    }

    #[test]
    fn trinta_diarios_seguidos_mantem_esperados() {
        let hoje = NaiveDate::from_ymd_opt(2026, 10, 30).unwrap();
        let mut arquivos = Vec::new();
        // 30 dias: do dia 2026-10-01 ao 2026-10-30
        for i in (0..30).rev() {
            let data = hoje - chrono::Duration::days(i);
            let nome = format!("planejador_backup_{}_1200.db", data.format("%Y%m%d"));
            arquivos.push(ArquivoBackup::de_caminho(PathBuf::from(nome)));
        }

        let apagados = a_apagar(&arquivos, hoje);
        let mantidos: Vec<&ArquivoBackup> = arquivos.iter().filter(|a| !apagados.contains(a)).collect();

        // 7 diários garantidos (2026-10-24 a 2026-10-30)
        for i in 0..7 {
            let data = hoje - chrono::Duration::days(i);
            let nome = format!("planejador_backup_{}_1200.db", data.format("%Y%m%d"));
            assert!(mantidos.iter().any(|a| a.nome() == nome), "deve manter o diário do dia {}", data);
        }

        // Semanas anteriores mais recentes (semanas 41 e 42 de 2026)
        // O mais recente da semana 42 é domingo 2026-10-18
        assert!(
            mantidos.iter().any(|a| a.nome() == "planejador_backup_20261018_1200.db"),
            "deve manter o semanal da semana 42 (domingo 18/10)"
        );
        // O mais recente da semana 41 é domingo 2026-10-11
        assert!(
            mantidos.iter().any(|a| a.nome() == "planejador_backup_20261011_1200.db"),
            "deve manter o semanal da semana 41 (domingo 11/10)"
        );

        // Dias que não são nem diários nem o último de sua semana devem ser apagados
        assert!(apagados.iter().any(|a| a.nome() == "planejador_backup_20261001_1200.db"));
        assert!(apagados.iter().any(|a| a.nome() == "planejador_backup_20261005_1200.db"));
        assert!(apagados.iter().any(|a| a.nome() == "planejador_backup_20261015_1200.db"));

        // Total mantido: 7 diários + 2 semanais anteriores = 9
        assert_eq!(mantidos.len(), 9);
        assert_eq!(apagados.len(), 21);
    }

    #[test]
    fn trinta_diarios_cruzando_mes_mantem_mensal() {
        // De 16 de setembro a 15 de outubro de 2026
        let hoje = NaiveDate::from_ymd_opt(2026, 10, 15).unwrap();
        let mut arquivos = Vec::new();
        for i in (0..30).rev() {
            let data = hoje - chrono::Duration::days(i);
            let nome = format!("planejador_backup_{}_1200.db", data.format("%Y%m%d"));
            arquivos.push(ArquivoBackup::de_caminho(PathBuf::from(nome)));
        }

        let apagados = a_apagar(&arquivos, hoje);
        let mantidos: Vec<&ArquivoBackup> = arquivos.iter().filter(|a| !apagados.contains(a)).collect();

        // O mais recente do mês de setembro (2026-09-30) deve ser mantido como mensal
        assert!(
            mantidos.iter().any(|a| a.nome() == "planejador_backup_20260930_1200.db"),
            "deve manter o último dia do mês anterior como mensal"
        );
    }

    #[test]
    fn quatrocentos_dias_apaga_alem_de_doze_meses() {
        let hoje = NaiveDate::from_ymd_opt(2026, 10, 9).unwrap();
        let mut arquivos = Vec::new();
        for i in (0..400).rev() {
            let data = hoje - chrono::Duration::days(i);
            let nome = format!("planejador_backup_{}_1200.db", data.format("%Y%m%d"));
            arquivos.push(ArquivoBackup::de_caminho(PathBuf::from(nome)));
        }

        let apagados = a_apagar(&arquivos, hoje);
        let mantidos: Vec<&ArquivoBackup> = arquivos.iter().filter(|a| !apagados.contains(a)).collect();

        // Mais recente de todos mantido
        assert!(mantidos.iter().any(|a| a.nome() == "planejador_backup_20261009_1200.db"));

        // 7 diários mantidos
        for i in 0..7 {
            let data = hoje - chrono::Duration::days(i);
            let nome = format!("planejador_backup_{}_1200.db", data.format("%Y%m%d"));
            assert!(mantidos.iter().any(|a| a.nome() == nome));
        }

        // Backups com mais de 12 meses atrás (por exemplo, 13 meses = ~395 dias atrás)
        // devem ser todos apagados
        let data_antiga = hoje - chrono::Duration::days(395);
        let nome_antigo = format!("planejador_backup_{}_1200.db", data_antiga.format("%Y%m%d"));
        assert!(
            apagados.iter().any(|a| a.nome() == nome_antigo),
            "backup de mais de 12 meses deve ser apagado: {nome_antigo}"
        );

        // Quantidade mantida deve ser enxuta (~15 a 20 arquivos em 400 dias)
        assert!(mantidos.len() <= 20, "mantidos em 400 dias deve ser <= 20: {}", mantidos.len());
        assert!(mantidos.len() >= 12, "deve manter ao menos 12 arquivos: {}", mantidos.len());
        assert_eq!(apagados.len() + mantidos.len(), 400);
    }

    #[test]
    fn aplicar_retencao_no_disco_remove_parciais_antigos_e_apaga_backups() {
        let tmp = tempfile::tempdir().unwrap();
        let pasta = tmp.path();

        // 1. Dois backups no mesmo dia (um antigo deve ser apagado)
        let b1 = pasta.join("planejador_backup_20261001_0900.db");
        let b2 = pasta.join("planejador_backup_20261001_1800.db");
        std::fs::write(&b1, b"banco1").unwrap();
        std::fs::write(&b2, b"banco2").unwrap();

        // 2. Parcial antigo (com data no nome > 1 dia)
        let p_antigo = pasta.join("planejador_backup_20260901_1000.db.parcial");
        std::fs::write(&p_antigo, b"sobra antiga").unwrap();

        // 3. Parcial recente (data de hoje)
        let hoje = chrono::Local::now().format("%Y%m%d").to_string();
        let p_recente = pasta.join(format!("planejador_backup_{hoje}_1000.db.parcial"));
        std::fs::write(&p_recente, b"sobra recente").unwrap();

        // 4. Arquivo fora do padrão
        let outro = pasta.join("anotacoes.txt");
        std::fs::write(&outro, b"texto").unwrap();

        let apagados = aplicar_retencao(pasta).unwrap();

        assert_eq!(apagados, 2, "deve apagar 1 backup diário extra e 1 parcial antigo");
        assert!(!b1.exists(), "b1 (mais antigo do dia) deve ser apagado");
        assert!(b2.exists(), "b2 (mais recente do dia) deve ser mantido");
        assert!(!p_antigo.exists(), "parcial antigo deve ser removido");
        assert!(p_recente.exists(), "parcial recente deve ser mantido");
        assert!(outro.exists(), "arquivo fora do padrão deve continuar intacto");
    }

    #[test]
    fn retencao_pre_migracao_mantem_cinco_mais_recentes() {
        let tmp = tempfile::tempdir().unwrap();
        let pasta = tmp.path();

        // Cria 7 arquivos de backup pré-migração com datas crescentes
        for i in 1..=7 {
            let nome = format!("planejador_v{}_para_v{}_2026100{}_1000.db", i, i + 1, i);
            std::fs::write(pasta.join(&nome), format!("banco v{i}")).unwrap();
        }

        // Um arquivo .parcial que deve ser removido
        std::fs::write(pasta.join("planejador_v7_para_v8_20261007_1000.db.parcial"), b"parcial").unwrap();

        let apagados = aplicar_retencao_pre_migracao(pasta).unwrap();
        // 2 arquivos mais antigos (v1 e v2) + 1 parcial = 3 apagados
        assert_eq!(apagados, 3);

        // Os 2 mais antigos devem ter sido apagados
        assert!(!pasta.join("planejador_v1_para_v2_20261001_1000.db").exists());
        assert!(!pasta.join("planejador_v2_para_v3_20261002_1000.db").exists());

        // Os 5 mais recentes (v3, v4, v5, v6, v7) devem existir
        for i in 3..=7 {
            let nome = format!("planejador_v{}_para_v{}_2026100{}_1000.db", i, i + 1, i);
            assert!(pasta.join(nome).exists());
        }
    }

    #[test]
    fn retencao_pre_restauracao_mantem_tres_mais_recentes() {
        let tmp = tempfile::tempdir().unwrap();
        let pasta = tmp.path().join("pre-restauracao");
        std::fs::create_dir_all(&pasta).unwrap();

        let datas = ["20261001_1000", "20261002_1000", "20261003_1000", "20261004_1000", "20261005_1000"];

        for d in &datas {
            let sub = pasta.join(d);
            std::fs::create_dir_all(&sub).unwrap();
            std::fs::write(sub.join("planejador.db"), b"conteudo").unwrap();
        }

        let apagados = aplicar_retencao_pre_restauracao(&pasta).unwrap();
        assert_eq!(apagados, 2);

        assert!(!pasta.join("20261001_1000").exists());
        assert!(!pasta.join("20261002_1000").exists());
        assert!(pasta.join("20261003_1000").exists());
        assert!(pasta.join("20261004_1000").exists());
        assert!(pasta.join("20261005_1000").exists());
    }

    fn backups_do_dia(datas: &[&str]) -> Vec<ArquivoBackup> {
        datas.iter().map(|d| ArquivoBackup::de_caminho(format!("planejador_backup_{d}_1200.db"))).collect()
    }

    fn diarios(de: NaiveDate, ate: NaiveDate) -> Vec<String> {
        de.iter_days().take_while(|d| *d <= ate).map(|d| d.format("%Y%m%d").to_string()).collect()
    }

    #[test]
    fn semana_iso_53_junta_dezembro_e_janeiro_mas_o_mes_continua_separado() {
        let hoje = NaiveDate::from_ymd_opt(2027, 1, 18).unwrap();
        let mut datas = vec!["20261229".to_owned(), "20270101".to_owned()];
        datas.extend(diarios(NaiveDate::from_ymd_opt(2027, 1, 10).unwrap(), hoje));
        let arquivos = backups_do_dia(&datas.iter().map(String::as_str).collect::<Vec<_>>());

        let apagados = a_apagar(&arquivos, hoje);

        // 29/12/2026 e 01/01/2027 caem na semana ISO 53 de 2026: o semanal guarda 01/01 e o mensal de dezembro guarda 29/12.
        assert_eq!(nomes_ordenados(&apagados), ["planejador_backup_20270111_1200.db"]);
    }

    #[test]
    fn vinte_e_nove_de_fevereiro_so_existe_em_ano_bissexto() {
        assert!(extrair_data_hora("planejador_backup_20280229_1000.db").is_some());
        assert!(extrair_data_hora("planejador_backup_20270229_1000.db").is_none());
        let hoje = NaiveDate::from_ymd_opt(2028, 3, 1).unwrap();
        let arquivos = backups_do_dia(&["20270229", "20280229", "20280301"]);
        assert!(a_apagar(&arquivos, hoje).is_empty(), "29/02 de 2027 é nome fora do padrão e nunca sai");
    }

    #[test]
    fn decimo_segundo_mes_fica_e_decimo_terceiro_sai_mesmo_com_hoje_no_dia_31() {
        let hoje = NaiveDate::from_ymd_opt(2026, 10, 31).unwrap();
        let mut datas = vec!["20251031".to_owned(), "20251130".to_owned()];
        datas.extend(diarios(NaiveDate::from_ymd_opt(2026, 10, 25).unwrap(), hoje));
        let arquivos = backups_do_dia(&datas.iter().map(String::as_str).collect::<Vec<_>>());

        let apagados = a_apagar(&arquivos, hoje);

        assert_eq!(nomes_ordenados(&apagados), ["planejador_backup_20251031_1200.db"], "out/2025 é o 13º mês");
    }

    #[test]
    fn parcial_com_data_de_um_dia_fica_e_de_dois_dias_sai() {
        let tmp = tempfile::tempdir().unwrap();
        let um_dia = tmp.path().join("planejador_backup_20261009_1000.db.parcial");
        let dois_dias = tmp.path().join("planejador_backup_20261008_1000.db.parcial");
        std::fs::write(&um_dia, b"x").unwrap();
        std::fs::write(&dois_dias, b"x").unwrap();

        let apagados = aplicar_retencao_em(tmp.path(), NaiveDate::from_ymd_opt(2026, 10, 10).unwrap()).unwrap();

        assert_eq!(apagados, 1);
        assert!(um_dia.exists(), "1 dia de calendário ainda não é \"mais de 1 dia\"");
        assert!(!dois_dias.exists());
    }

    fn criar_pre_migracao(pasta: &Path, nomes: &[&str]) {
        for nome in nomes {
            std::fs::write(pasta.join(nome), b"banco").unwrap();
        }
    }

    #[test]
    fn pre_migracao_com_cinco_nao_apaga_e_com_seis_apaga_o_mais_antigo() {
        let tmp = tempfile::tempdir().unwrap();
        let cinco: Vec<String> =
            (1..=5).map(|i| format!("planejador_v{i}_para_v{}_2026100{i}_1000.db", i + 1)).collect();
        criar_pre_migracao(tmp.path(), &cinco.iter().map(String::as_str).collect::<Vec<_>>());
        assert_eq!(aplicar_retencao_pre_migracao(tmp.path()).unwrap(), 0);

        criar_pre_migracao(tmp.path(), &["planejador_v6_para_v7_20261006_1000.db"]);
        assert_eq!(aplicar_retencao_pre_migracao(tmp.path()).unwrap(), 1);
        assert!(!tmp.path().join(&cinco[0]).exists());
    }

    // Hoje (ver pendências): nome `planejador_v*` sem data ordena antes de qualquer data e é o primeiro a sair.
    #[test]
    fn pre_migracao_com_nome_fora_do_padrao_apaga_ele_primeiro() {
        let tmp = tempfile::tempdir().unwrap();
        let cinco: Vec<String> =
            (1..=5).map(|i| format!("planejador_v{i}_para_v{}_2026100{i}_1000.db", i + 1)).collect();
        criar_pre_migracao(tmp.path(), &cinco.iter().map(String::as_str).collect::<Vec<_>>());
        criar_pre_migracao(tmp.path(), &["planejador_v_manual.db"]);

        assert_eq!(aplicar_retencao_pre_migracao(tmp.path()).unwrap(), 1);
        assert!(!tmp.path().join("planejador_v_manual.db").exists());
        assert!(cinco.iter().all(|n| tmp.path().join(n).exists()));
    }

    #[test]
    fn pre_restauracao_com_tres_nao_apaga_e_pasta_sem_data_sai_primeiro() {
        let tmp = tempfile::tempdir().unwrap();
        for d in ["20261001_1000", "20261002_1000", "20261003_1000"] {
            std::fs::create_dir_all(tmp.path().join(d)).unwrap();
        }
        assert_eq!(aplicar_retencao_pre_restauracao(tmp.path()).unwrap(), 0);

        std::fs::create_dir_all(tmp.path().join("manual")).unwrap();
        assert_eq!(aplicar_retencao_pre_restauracao(tmp.path()).unwrap(), 1);
        assert!(!tmp.path().join("manual").exists(), "pasta sem data ordena antes de qualquer data");
        assert!(tmp.path().join("20261001_1000").exists());
    }

    /// xorshift com semente fixa: o mesmo sorteio a cada execução.
    struct Rng(u64);

    impl Rng {
        fn next_u64(&mut self) -> u64 {
            let mut x = self.0;
            x ^= x << 13;
            x ^= x >> 7;
            x ^= x << 17;
            self.0 = x;
            x
        }
        fn gen_range(&mut self, min: usize, max: usize) -> usize {
            min + (self.next_u64() % (max - min + 1) as u64) as usize
        }
        fn data(&mut self) -> NaiveDate {
            let inicio = NaiveDate::from_ymd_opt(2024, 1, 1).unwrap();
            inicio + chrono::Duration::days(self.gen_range(0, 4 * 365) as i64)
        }
    }

    /// Nomes que a retenção nunca pode apagar: fora do padrão, data impossível e sobra de queda.
    const FORA_DO_PADRAO: &[&str] = &[
        "anotacoes.txt",
        "planejador.db",
        "planejador_backup_invalido.db",
        "planejador_backup_20261301_1000.db",
        "planejador_backup_20260230_1000.db",
        "planejador_backup_20261009_1000.db.parcial",
    ];

    fn sortear_pasta(rng: &mut Rng) -> Vec<ArquivoBackup> {
        let mut nomes = std::collections::BTreeSet::new();
        for _ in 0..rng.gen_range(0, 60) {
            if rng.gen_range(0, 9) == 0 {
                nomes.insert(FORA_DO_PADRAO[rng.gen_range(0, FORA_DO_PADRAO.len() - 1)].to_owned());
            } else {
                let (hora, minuto) = (rng.gen_range(0, 23), rng.gen_range(0, 59));
                nomes.insert(format!("planejador_backup_{}_{hora:02}{minuto:02}.db", rng.data().format("%Y%m%d")));
            }
        }
        nomes.into_iter().map(ArquivoBackup::de_caminho).collect()
    }

    fn nomes_ordenados(arquivos: &[ArquivoBackup]) -> Vec<String> {
        let mut nomes: Vec<String> = arquivos.iter().map(|a| a.nome().to_owned()).collect();
        nomes.sort();
        nomes
    }

    #[test]
    fn propriedade_retencao_nunca_apaga_o_mais_recente_nem_nome_fora_do_padrao() {
        let mut rng = Rng(42);
        for _ in 0..300 {
            let arquivos = sortear_pasta(&mut rng);
            let hoje = rng.data();

            let apagados = a_apagar(&arquivos, hoje);

            let mais_recente = arquivos.iter().filter_map(|a| a.data_hora).max();
            for a in &apagados {
                assert!(a.data_hora.is_some(), "apagou nome fora do padrão: {}", a.nome());
                assert!(a.data_hora != mais_recente, "apagou o mais recente: {}", a.nome());
            }
            let validos_mantidos = arquivos.iter().filter(|a| a.data_hora.is_some() && !apagados.contains(a)).count();
            assert!(validos_mantidos <= 7 + 4 + 12, "manteve {validos_mantidos} backups com hoje = {hoje}");
        }
    }

    #[test]
    fn propriedade_retencao_e_idempotente_e_nao_depende_da_ordem() {
        let mut rng = Rng(7);
        for _ in 0..300 {
            let mut arquivos = sortear_pasta(&mut rng);
            let hoje = rng.data();
            let apagados = a_apagar(&arquivos, hoje);

            let restantes: Vec<ArquivoBackup> = arquivos.iter().filter(|a| !apagados.contains(a)).cloned().collect();
            assert!(a_apagar(&restantes, hoje).is_empty(), "segunda passada apagou mais, hoje = {hoje}");

            arquivos.reverse();
            for i in (1..arquivos.len()).rev() {
                arquivos.swap(i, rng.gen_range(0, i));
            }
            assert_eq!(nomes_ordenados(&a_apagar(&arquivos, hoje)), nomes_ordenados(&apagados));
        }
    }
}
