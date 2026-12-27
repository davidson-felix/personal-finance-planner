//! Integridade da migração 0034 (`proventos_historico`, P7 §1.1/§1.2/§2):
//! no máximo uma linha ativa por mês/ano, e nenhuma coluna além de
//! `desfeito_em` pode mudar numa linha já confirmada.

use sqlx::SqlitePool;

async fn pool_migrado() -> SqlitePool {
    let pool = sqlx::sqlite::SqlitePoolOptions::new()
        .connect("sqlite::memory:")
        .await
        .expect("pool sqlite em memória deve abrir");
    sqlx::migrate!("./migrations").run(&pool).await.expect("migration deve rodar sem erro");
    pool
}

const SQL_INSERT_HOLERITE: &str = "INSERT INTO proventos_historico \
    (ano, mes, valor_liquido_centavos, origem, caminho_documento, hash_sha256) \
    VALUES (?, ?, ?, 'holerite', 'exemplo.pdf', ?)";

fn hash_ficticio() -> String {
    "a".repeat(64)
}

#[tokio::test]
async fn duas_linhas_ativas_no_mesmo_mes_viola_indice_unico() {
    let pool = pool_migrado().await;
    sqlx::query(SQL_INSERT_HOLERITE)
        .bind("2026")
        .bind("01")
        .bind(500_000_i64)
        .bind(hash_ficticio())
        .execute(&pool)
        .await
        .expect("primeira linha confirma");

    let segunda = sqlx::query(SQL_INSERT_HOLERITE)
        .bind("2026")
        .bind("01")
        .bind(510_000_i64)
        .bind(hash_ficticio())
        .execute(&pool)
        .await;

    assert!(segunda.is_err(), "duas linhas ativas no mesmo mês/ano deviam violar o índice único");
}

#[tokio::test]
async fn desfazer_libera_o_mes_para_confirmar_de_novo() {
    let pool = pool_migrado().await;
    sqlx::query(SQL_INSERT_HOLERITE)
        .bind("2026")
        .bind("02")
        .bind(500_000_i64)
        .bind(hash_ficticio())
        .execute(&pool)
        .await
        .expect("primeira linha confirma");

    sqlx::query("UPDATE proventos_historico SET desfeito_em = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE ano = '2026' AND mes = '02'")
        .execute(&pool)
        .await
        .expect("desfazer a linha ativa");

    let segunda = sqlx::query(SQL_INSERT_HOLERITE)
        .bind("2026")
        .bind("02")
        .bind(510_000_i64)
        .bind(hash_ficticio())
        .execute(&pool)
        .await;

    assert!(segunda.is_ok(), "depois de desfazer, o mesmo mês/ano deve aceitar confirmação nova");
}

#[tokio::test]
async fn update_de_valor_numa_linha_ativa_e_recusado_pelo_trigger() {
    let pool = pool_migrado().await;
    sqlx::query(SQL_INSERT_HOLERITE)
        .bind("2026")
        .bind("03")
        .bind(500_000_i64)
        .bind(hash_ficticio())
        .execute(&pool)
        .await
        .expect("primeira linha confirma");

    let tentativa =
        sqlx::query("UPDATE proventos_historico SET valor_liquido_centavos = 999999 WHERE ano = '2026' AND mes = '03'")
            .execute(&pool)
            .await;

    assert!(tentativa.is_err(), "mudar o valor de uma linha confirmada deve ser recusado pelo trigger");
}

#[tokio::test]
async fn update_so_de_desfeito_em_funciona() {
    let pool = pool_migrado().await;
    sqlx::query(SQL_INSERT_HOLERITE)
        .bind("2026")
        .bind("04")
        .bind(500_000_i64)
        .bind(hash_ficticio())
        .execute(&pool)
        .await
        .expect("primeira linha confirma");

    let desfazer = sqlx::query("UPDATE proventos_historico SET desfeito_em = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE ano = '2026' AND mes = '04'")
        .execute(&pool)
        .await;

    assert!(desfazer.is_ok(), "mudar só desfeito_em deve ser aceito pelo trigger");
}

#[tokio::test]
async fn origem_manual_exige_caminho_e_hash_nulos() {
    let pool = pool_migrado().await;

    let com_caminho = sqlx::query(
        "INSERT INTO proventos_historico (ano, mes, valor_liquido_centavos, origem, caminho_documento) \
         VALUES ('2026', '05', 500000, 'manual', 'exemplo.pdf')",
    )
    .execute(&pool)
    .await;
    assert!(com_caminho.is_err(), "origem manual com caminho_documento preenchido deve ser recusada");

    let sem_caminho = sqlx::query(
        "INSERT INTO proventos_historico (ano, mes, valor_liquido_centavos, origem) VALUES ('2026', '05', 500000, 'manual')",
    )
    .execute(&pool)
    .await;
    assert!(sem_caminho.is_ok(), "origem manual sem caminho_documento nem hash deve ser aceita");
}

// ── Migração 0035: líquido e mês do holerite no cache do extrator ─────────────

const SQL_INSERIR_LEITURA: &str = "INSERT INTO valores_extraidos \
    (chave_relativa, tamanho_bytes, schema_extrator, confianca, arquivo, liquido_centavos, mes_referencia, ano_referencia) \
    VALUES ('proventos/contracheques de pagamento/h.pdf', 10, 10, 'alta', 'h.pdf', ?, ?, ?)";

#[tokio::test]
async fn leitura_antiga_continua_valida_com_holerite_nulo() {
    let pool = pool_migrado().await;
    sqlx::query(
        "INSERT INTO valores_extraidos (chave_relativa, tamanho_bytes, schema_extrator, confianca, arquivo) \
         VALUES ('caixa de entrada/a.jpg', 10, 9, 'alta', 'a.jpg')",
    )
    .execute(&pool)
    .await
    .expect("leitura de comprovante não informa os campos do holerite");

    let (liquido, mes, ano): (Option<i64>, Option<String>, Option<String>) = sqlx::query_as(
        "SELECT liquido_centavos, mes_referencia, ano_referencia FROM valores_extraidos \
         WHERE chave_relativa = 'caixa de entrada/a.jpg'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!((liquido, mes, ano), (None, None, None));
}

#[tokio::test]
async fn leitura_de_holerite_guarda_liquido_mes_e_ano() {
    let pool = pool_migrado().await;
    sqlx::query(SQL_INSERIR_LEITURA)
        .bind(700_000_i64)
        .bind("05")
        .bind("2026")
        .execute(&pool)
        .await
        .expect("holerite com os três campos é aceito");

    let (liquido, mes, ano): (Option<i64>, Option<String>, Option<String>) = sqlx::query_as(
        "SELECT liquido_centavos, mes_referencia, ano_referencia FROM valores_extraidos \
         WHERE chave_relativa = 'proventos/contracheques de pagamento/h.pdf'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!((liquido, mes.as_deref(), ano.as_deref()), (Some(700_000), Some("05"), Some("2026")));
}

#[tokio::test]
async fn leitura_de_holerite_recusa_liquido_que_nao_e_inteiro_positivo() {
    let pool = pool_migrado().await;
    for ruim in ["6749.50", "abc", "0", "-5"] {
        let r = sqlx::query(SQL_INSERIR_LEITURA).bind(ruim).bind("05").bind("2026").execute(&pool).await;
        assert!(r.is_err(), "líquido {ruim:?} devia ser recusado");
    }
    let float = sqlx::query(SQL_INSERIR_LEITURA).bind(6749.5_f64).bind("05").bind("2026").execute(&pool).await;
    assert!(float.is_err(), "líquido em ponto flutuante devia ser recusado");
}

#[tokio::test]
async fn leitura_de_holerite_recusa_mes_e_ano_fora_do_formato() {
    let pool = pool_migrado().await;
    for (mes, ano) in [("13", "2026"), ("00", "2026"), ("5", "2026"), ("05", "26"), ("05", "20x6")] {
        let r = sqlx::query(SQL_INSERIR_LEITURA).bind(700_000_i64).bind(mes).bind(ano).execute(&pool).await;
        assert!(r.is_err(), "mês {mes:?} / ano {ano:?} devia ser recusado");
    }
}

// ── Migração 0036: receitas extras (freelance, venda na OLX etc.) ─────────────

const SQL_INSERIR_EXTRA: &str =
    "INSERT INTO receitas_extras (data_recebimento, valor_centavos, descricao, tipo) VALUES (?, ?, ?, ?)";

#[tokio::test]
async fn receita_extra_valida_e_gravada_e_nasce_ativa() {
    let pool = pool_migrado().await;
    sqlx::query(SQL_INSERIR_EXTRA)
        .bind("2026-10-15")
        .bind(35_000_i64)
        .bind("Freela de logotipo")
        .bind("freelance")
        .execute(&pool)
        .await
        .expect("receita extra válida é aceita");

    let (data, valor, tipo, desfeito): (String, i64, String, Option<String>) = sqlx::query_as(
        "SELECT data_recebimento, valor_centavos, tipo, desfeito_em FROM receitas_extras WHERE descricao = 'Freela de logotipo'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!((data.as_str(), valor, tipo.as_str(), desfeito), ("2026-10-15", 35_000, "freelance", None));
}

#[tokio::test]
async fn receita_extra_recusa_valor_que_nao_e_inteiro_positivo() {
    let pool = pool_migrado().await;
    for ruim in [0_i64, -1, 1_000_000_000_001] {
        let r = sqlx::query(SQL_INSERIR_EXTRA)
            .bind("2026-10-15")
            .bind(ruim)
            .bind("Venda")
            .bind("venda")
            .execute(&pool)
            .await;
        assert!(r.is_err(), "valor {ruim} devia ser recusado");
    }
    let float = sqlx::query(SQL_INSERIR_EXTRA)
        .bind("2026-10-15")
        .bind(350.5_f64)
        .bind("Venda")
        .bind("venda")
        .execute(&pool)
        .await;
    assert!(float.is_err(), "valor em ponto flutuante devia ser recusado");
}

#[tokio::test]
async fn receita_extra_recusa_data_que_nao_existe_no_calendario() {
    let pool = pool_migrado().await;
    for ruim in ["2026-02-30", "2026-13-01", "26-10-15", "2026-1-5", "15/10/2026", "abc", ""] {
        let r =
            sqlx::query(SQL_INSERIR_EXTRA).bind(ruim).bind(1_000_i64).bind("Venda").bind("venda").execute(&pool).await;
        assert!(r.is_err(), "data {ruim:?} devia ser recusada");
    }
}

#[tokio::test]
async fn receita_extra_recusa_descricao_vazia_ou_longa_e_tipo_fora_da_lista() {
    let pool = pool_migrado().await;
    for descricao in ["", "   ", &"x".repeat(81)] {
        let r = sqlx::query(SQL_INSERIR_EXTRA)
            .bind("2026-10-15")
            .bind(1_000_i64)
            .bind(descricao)
            .bind("outro")
            .execute(&pool)
            .await;
        assert!(r.is_err(), "descrição {descricao:?} devia ser recusada");
    }
    let tipo_ruim = sqlx::query(SQL_INSERIR_EXTRA)
        .bind("2026-10-15")
        .bind(1_000_i64)
        .bind("Algo")
        .bind("salario")
        .execute(&pool)
        .await;
    assert!(tipo_ruim.is_err(), "tipo fora de freelance, venda e outro devia ser recusado");

    let limite = sqlx::query(SQL_INSERIR_EXTRA)
        .bind("2026-10-15")
        .bind(1_000_i64)
        .bind("x".repeat(80))
        .bind("outro")
        .execute(&pool)
        .await;
    assert!(limite.is_ok(), "descrição de exatamente 80 caracteres é aceita");
}

#[tokio::test]
async fn receita_extra_so_aceita_mudar_desfeito_em_e_uma_vez() {
    let pool = pool_migrado().await;
    sqlx::query(SQL_INSERIR_EXTRA)
        .bind("2026-10-15")
        .bind(35_000_i64)
        .bind("Venda de monitor")
        .bind("venda")
        .execute(&pool)
        .await
        .unwrap();

    let valor = sqlx::query("UPDATE receitas_extras SET valor_centavos = 99999 WHERE descricao = 'Venda de monitor'")
        .execute(&pool)
        .await;
    assert!(valor.is_err(), "mudar o valor de uma extra gravada deve ser recusado pelo trigger");

    let desfazer = sqlx::query(
        "UPDATE receitas_extras SET desfeito_em = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE descricao = 'Venda de monitor'",
    )
    .execute(&pool)
    .await;
    assert!(desfazer.is_ok(), "desfazer (só desfeito_em) deve ser aceito");

    let ressuscitar = sqlx::query("UPDATE receitas_extras SET desfeito_em = NULL WHERE descricao = 'Venda de monitor'")
        .execute(&pool)
        .await;
    assert!(ressuscitar.is_err(), "extra desfeita não volta: lançar de novo é uma linha nova");
}

// ── Migração 0037: meses do informe anual no cache do extrator ────────────────

const SQL_INSERIR_INFORME: &str = "INSERT INTO valores_extraidos \
    (chave_relativa, tamanho_bytes, schema_extrator, confianca, arquivo, meses_informe) \
    VALUES ('proventos/comprovantes de rendimento anual/i.pdf', 10, 11, 'alta', 'i.pdf', ?)";

#[tokio::test]
async fn leitura_antiga_continua_valida_sem_meses_do_informe() {
    let pool = pool_migrado().await;
    sqlx::query(
        "INSERT INTO valores_extraidos (chave_relativa, tamanho_bytes, schema_extrator, confianca, arquivo) \
         VALUES ('caixa de entrada/a.jpg', 10, 9, 'alta', 'a.jpg')",
    )
    .execute(&pool)
    .await
    .expect("leitura de comprovante não informa os meses do informe");

    let meses: Option<String> = sqlx::query_scalar(
        "SELECT meses_informe FROM valores_extraidos WHERE chave_relativa = 'caixa de entrada/a.jpg'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(meses, None);
}

#[tokio::test]
async fn informe_guarda_os_meses_lidos_em_json() {
    let pool = pool_migrado().await;
    let json = r#"[{"mesReferencia":"01","anoReferencia":"2026","liquidoCentavos":610000}]"#;
    sqlx::query(SQL_INSERIR_INFORME).bind(json).execute(&pool).await.expect("JSON válido é aceito");
    sqlx::query("DELETE FROM valores_extraidos").execute(&pool).await.unwrap();
    sqlx::query(SQL_INSERIR_INFORME)
        .bind("[]")
        .execute(&pool)
        .await
        .expect("lista vazia (informe sem mês legível) é aceita");
}

#[tokio::test]
async fn informe_recusa_meses_que_nao_sao_json() {
    let pool = pool_migrado().await;
    for ruim in ["", "janeiro", "[{", "{'a': 1}"] {
        let r = sqlx::query(SQL_INSERIR_INFORME).bind(ruim).execute(&pool).await;
        assert!(r.is_err(), "texto {ruim:?} devia ser recusado");
    }
}

// ── Migração 0038: sentido do comprovante no cache do extrator ─────────────────

#[tokio::test]
async fn sentido_aceita_recebido_enviado_e_nulo() {
    let pool = pool_migrado().await;
    for (i, s) in [Some("recebido"), Some("enviado"), None].into_iter().enumerate() {
        sqlx::query(
            "INSERT INTO valores_extraidos (chave_relativa, tamanho_bytes, schema_extrator, confianca, arquivo, sentido) \
             VALUES (?, 10, 12, 'alta', 'a.pdf', ?)",
        )
        .bind(format!("caixa de entrada/{i}.pdf"))
        .bind(s)
        .execute(&pool)
        .await
        .expect("sentido valido e aceito");
    }
}

#[tokio::test]
async fn sentido_recusa_valor_fora_da_lista() {
    let pool = pool_migrado().await;
    for ruim in ["", "RECEBIDO", "pago", "recebida"] {
        let r = sqlx::query(
            "INSERT INTO valores_extraidos (chave_relativa, tamanho_bytes, schema_extrator, confianca, arquivo, sentido) \
             VALUES ('caixa de entrada/x.pdf', 10, 12, 'alta', 'x.pdf', ?)",
        )
        .bind(ruim)
        .execute(&pool)
        .await;
        assert!(r.is_err(), "sentido {ruim:?} devia ser recusado");
    }
}

#[tokio::test]
async fn leitura_antiga_continua_valida_sem_sentido() {
    let pool = pool_migrado().await;
    sqlx::query(
        "INSERT INTO valores_extraidos (chave_relativa, tamanho_bytes, schema_extrator, confianca, arquivo) \
         VALUES ('caixa de entrada/a.jpg', 10, 11, 'alta', 'a.jpg')",
    )
    .execute(&pool)
    .await
    .unwrap();
    let s: Option<String> =
        sqlx::query_scalar("SELECT sentido FROM valores_extraidos WHERE chave_relativa = 'caixa de entrada/a.jpg'")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(s, None);
}

// ── Migração 0044: contracheques vão para o mês de pagamento efetivo (+1 mês) ───

async fn pool_pre_0044() -> SqlitePool {
    let pool = pool_migrado().await;
    crate::db::reverter_migracao_0046(&pool).await;
    crate::db::reverter_migracao_0045(&pool).await;
    crate::db::reverter_migracao_0044(&pool).await;
    pool
}

async fn inserir_contracheque_e_cache_pre_0044(
    pool: &SqlitePool,
    ano: &str,
    mes: &str,
    liquido: i64,
    caminho: &str,
    chave_relativa: &str,
    confirmado_em: &str,
) {
    let arquivo = caminho.rsplit(['/', '\\']).next().unwrap_or(caminho);
    sqlx::query(
        "INSERT INTO proventos_historico (ano, mes, valor_liquido_centavos, origem, caminho_documento, hash_sha256, confirmado_em) \
         VALUES (?, ?, ?, 'holerite', ?, ?, ?)",
    )
    .bind(ano)
    .bind(mes)
    .bind(liquido)
    .bind(caminho)
    .bind(hash_ficticio())
    .bind(confirmado_em)
    .execute(pool)
    .await
    .unwrap();

    let bruto = liquido + 200_000;
    let decomp = format!(r#"{{"brutoCentavos":{bruto},"descontosCentavos":200000,"impostoCentavos":200000}}"#);
    sqlx::query(
        "INSERT INTO valores_extraidos (chave_relativa, tamanho_bytes, schema_extrator, confianca, arquivo, liquido_centavos, mes_referencia, ano_referencia, decomposicao_json) \
         VALUES (?, 1024, 17, 'alta', ?, ?, ?, ?, ?)",
    )
    .bind(chave_relativa)
    .bind(arquivo)
    .bind(liquido)
    .bind(mes)
    .bind(ano)
    .bind(decomp)
    .execute(pool)
    .await
    .unwrap();
}

#[tokio::test]
async fn migracao_0044_desloca_cadeia_incluindo_virada_de_ano_e_alinha_contracheque_e_renda() {
    let pool = pool_pre_0044().await;
    inserir_contracheque_e_cache_pre_0044(
        &pool,
        "2024",
        "12",
        700_000,
        r"C:\Docs\2024\Contracheques de Pagamento\cc1234567-122024.pdf",
        "2024/contracheques de pagamento/cc1234567-122024.pdf",
        "2026-10-31T10:00:00Z",
    )
    .await;
    inserir_contracheque_e_cache_pre_0044(
        &pool,
        "2025",
        "12",
        750_000,
        r"C:\Docs\2025\Contracheques de Pagamento\cc1234567-122025.pdf",
        "2025/contracheques de pagamento/cc1234567-122025.pdf",
        "2026-10-31T10:00:01Z",
    )
    .await;
    inserir_contracheque_e_cache_pre_0044(
        &pool,
        "2026",
        "10",
        810_000,
        r"C:\Docs\2026\Contracheques de Pagamento\cc1234567-102026.pdf",
        "2026/contracheques de pagamento/cc1234567-102026.pdf",
        "2026-10-31T10:00:02Z",
    )
    .await;
    inserir_contracheque_e_cache_pre_0044(
        &pool,
        "2026",
        "11",
        920_000,
        r"C:\Docs\2026\Contracheques de Pagamento\cc1234567-112026.pdf",
        "2026/contracheques de pagamento/cc1234567-112026.pdf",
        "2026-11-20T16:47:19Z",
    )
    .await;

    sqlx::migrate!("./migrations").run(&pool).await.expect("migração 0044 deve executar");

    // Linhas originais marcadas como desfeitas
    let desfeitas: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM proventos_historico WHERE desfeito_em IS NOT NULL AND (ano || '-' || mes) IN ('2024-12', '2025-12', '2026-10', '2026-11')",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(desfeitas, 4);

    // Linhas novas ativas no mês seguinte preservando confirmado_em, hash_sha256 e valor_liquido_centavos
    let ativas: Vec<(String, String, i64, Option<String>, String)> = sqlx::query_as(
        "SELECT ano, mes, valor_liquido_centavos, hash_sha256, confirmado_em FROM proventos_historico WHERE desfeito_em IS NULL ORDER BY ano, mes",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    let h = Some(hash_ficticio());
    assert_eq!(
        ativas,
        vec![
            ("2025".into(), "01".into(), 700_000, h.clone(), "2026-10-31T10:00:00Z".into()),
            ("2026".into(), "01".into(), 750_000, h.clone(), "2026-10-31T10:00:01Z".into()),
            ("2026".into(), "11".into(), 810_000, h.clone(), "2026-10-31T10:00:02Z".into()),
            ("2026".into(), "12".into(), 920_000, h, "2026-11-20T16:47:19Z".into()),
        ]
    );

    // SubAbaContracheque (contracheque_do_ano_no_banco) casa cache deslocado sem meses_fora
    let contracheque_2026 = crate::renda::contracheque::contracheque_do_ano_no_banco(&pool, "2026").await.unwrap();
    assert!(contracheque_2026.meses_fora.is_empty(), "nenhum mês deve ficar fora em 2026");
    let meses_b: Vec<(&str, i64)> = contracheque_2026.meses.iter().map(|m| (m.mes.as_str(), m.liquido_centavos)).collect();
    assert_eq!(meses_b, vec![("01", 750_000), ("11", 810_000), ("12", 920_000)]);

    // renda_do_ano_no_banco devolve BaseRenda::Contracheque em 11 (102026) e 12 (112026)
    let renda_2026 = crate::renda::renda_do_ano_no_banco(&pool, "2026", "2026", "11").await.unwrap();
    assert_eq!(renda_2026[10].base, crate::renda::tipos::BaseRenda::Contracheque);
    assert_eq!(renda_2026[10].total_centavos, Some(810_000));
    assert_eq!(renda_2026[11].base, crate::renda::tipos::BaseRenda::Contracheque);
    assert_eq!(renda_2026[11].total_centavos, Some(920_000));
}

#[tokio::test]
async fn migracao_0044_nao_desloca_duas_vezes_nem_toca_outros() {
    let pool = pool_pre_0044().await;
    inserir_contracheque_e_cache_pre_0044(
        &pool,
        "2026",
        "12",
        920_000,
        r"C:\Docs\2026\Contracheques de Pagamento\cc1234567-112026.pdf",
        "2026/contracheques de pagamento/cc1234567-112026.pdf",
        "2026-11-20T16:47:19Z",
    )
    .await;
    inserir_contracheque_e_cache_pre_0044(
        &pool,
        "2026",
        "05",
        700_000,
        r"C:\Docs\Proventos\Contracheques de Pagamento\holerite_2026_05.pdf",
        "proventos/contracheques de pagamento/holerite_2026_05.pdf",
        "2026-05-10T10:00:00Z",
    )
    .await;
    sqlx::query("INSERT INTO proventos_historico (ano, mes, valor_liquido_centavos, origem) VALUES ('2026', '06', 500000, 'manual')")
        .execute(&pool)
        .await
        .unwrap();

    sqlx::migrate!("./migrations").run(&pool).await.expect("migração 0044 deve executar");

    let ativas: Vec<(String, String, i64)> = sqlx::query_as(
        "SELECT ano, mes, valor_liquido_centavos FROM proventos_historico WHERE desfeito_em IS NULL ORDER BY ano, mes",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(
        ativas,
        vec![
            ("2026".into(), "05".into(), 700_000),
            ("2026".into(), "06".into(), 500_000),
            ("2026".into(), "12".into(), 920_000),
        ]
    );
    let ref_bp: (String, String) = sqlx::query_as(
        "SELECT ano_referencia, mes_referencia FROM valores_extraidos WHERE chave_relativa = '2026/contracheques de pagamento/cc1234567-112026.pdf'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(ref_bp, ("2026".into(), "12".into()));
}

#[tokio::test]
async fn migracao_0044_protege_cadeia_contra_colisao_com_mes_manual() {
    let pool = pool_pre_0044().await;
    inserir_contracheque_e_cache_pre_0044(
        &pool,
        "2026",
        "10",
        810_000,
        r"C:\Docs\2026\Contracheques de Pagamento\cc1234567-102026.pdf",
        "2026/contracheques de pagamento/cc1234567-102026.pdf",
        "2026-10-31T10:00:02Z",
    )
    .await;
    inserir_contracheque_e_cache_pre_0044(
        &pool,
        "2026",
        "11",
        920_000,
        r"C:\Docs\2026\Contracheques de Pagamento\cc1234567-112026.pdf",
        "2026/contracheques de pagamento/cc1234567-112026.pdf",
        "2026-11-20T16:47:19Z",
    )
    .await;
    sqlx::query("INSERT INTO proventos_historico (ano, mes, valor_liquido_centavos, origem) VALUES ('2026', '12', 400000, 'manual')")
        .execute(&pool)
        .await
        .unwrap();

    sqlx::migrate!("./migrations").run(&pool).await.expect("migração 0044 não deve violar índice único");

    let ativas: Vec<(String, String, i64)> = sqlx::query_as(
        "SELECT ano, mes, valor_liquido_centavos FROM proventos_historico WHERE desfeito_em IS NULL ORDER BY ano, mes",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(
        ativas,
        vec![
            ("2026".into(), "10".into(), 810_000),
            ("2026".into(), "11".into(), 920_000),
            ("2026".into(), "12".into(), 400_000),
        ]
    );
    // O cache valores_extraidos reflete o mês real de pagamento (11 e 12), enquanto proventos_historico fica protegido até desfazer o manual.
    let cache_refs: Vec<(String, String)> =
        sqlx::query_as("SELECT ano_referencia, mes_referencia FROM valores_extraidos ORDER BY chave_relativa")
            .fetch_all(&pool)
            .await
            .unwrap();
    assert_eq!(cache_refs, vec![("2026".into(), "11".into()), ("2026".into(), "12".into())]);
}
