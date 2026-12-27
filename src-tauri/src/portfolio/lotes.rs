//! Posição de um ativo a partir das movimentações do livro da B3: lotes
//! abertos (o mais antigo sai primeiro, como a Receita exige no Tesouro),
//! custo e preço médio. Puro: sem banco e sem rede.

use std::collections::VecDeque;

use chrono::NaiveDate;

const MICRO: i128 = 1_000_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Evento {
    Compra,
    Resgate,
    Vencimento,
    Amortizacao,
    Juros,
    Abertura,
    Desconhecido,
}

impl Evento {
    pub fn como_texto(self) -> &'static str {
        match self {
            Evento::Compra => "compra",
            Evento::Resgate => "resgate",
            Evento::Vencimento => "vencimento",
            Evento::Amortizacao => "amortizacao",
            Evento::Juros => "juros",
            Evento::Abertura => "abertura",
            Evento::Desconhecido => "desconhecido",
        }
    }

    pub fn de_texto(texto: &str) -> Option<Evento> {
        [
            Evento::Compra,
            Evento::Resgate,
            Evento::Vencimento,
            Evento::Amortizacao,
            Evento::Juros,
            Evento::Abertura,
            Evento::Desconhecido,
        ]
        .into_iter()
        .find(|e| e.como_texto() == texto)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Movimento {
    pub id: i64,
    pub data: NaiveDate,
    pub evento: Evento,
    pub quantidade_micros: i64,
    pub valor_centavos: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Lote {
    pub data: NaiveDate,
    pub quantidade_micros: i64,
    pub custo_centavos: i64,
    pub movimentacao_id: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EstadoPosicao {
    Completo,
    Incompleto { falta_micros: i64, desde: NaiveDate },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Posicao {
    pub quantidade_micros: i64,
    pub custo_centavos: i64,
    pub preco_medio_centavos: i64,
    pub lotes: Vec<Lote>,
    pub estado: EstadoPosicao,
}

/// `valor * parte / todo` em i128, truncado.
fn proporcional(valor: i64, parte: i64, todo: i64) -> i64 {
    if todo == 0 {
        0
    } else {
        (valor as i128 * parte as i128 / todo as i128) as i64
    }
}

/// Tira `quantidade` dos lotes, do mais antigo para o mais novo. Devolve o que faltou.
fn consumir(lotes: &mut VecDeque<Lote>, quantidade: i64) -> i64 {
    let mut falta = quantidade;
    while falta > 0 {
        let Some(lote) = lotes.front_mut() else { break };
        if lote.quantidade_micros <= falta {
            falta -= lote.quantidade_micros;
            lotes.pop_front();
        } else {
            let custo_baixado = proporcional(lote.custo_centavos, falta, lote.quantidade_micros);
            lote.custo_centavos -= custo_baixado;
            lote.quantidade_micros -= falta;
            falta = 0;
        }
    }
    falta
}

/// Amortização devolve parte do principal: o custo de cada lote cai na
/// proporção da quantidade dele; o último lote leva o resto da divisão.
fn amortizar(lotes: &mut VecDeque<Lote>, valor: i64) {
    let total: i64 = lotes.iter().map(|l| l.quantidade_micros).sum();
    let mut restante = valor;
    let ultimo = lotes.len().saturating_sub(1);
    for (i, lote) in lotes.iter_mut().enumerate() {
        let parte = if i == ultimo { restante } else { proporcional(valor, lote.quantidade_micros, total) };
        let baixa = parte.min(lote.custo_centavos);
        lote.custo_centavos -= baixa;
        restante -= parte;
    }
}

pub fn calcular(movimentos: &[Movimento]) -> Posicao {
    let ja_ordenado = movimentos.windows(2).all(|w| (w[0].data, w[0].id) <= (w[1].data, w[1].id));
    let ordenados_buf;
    let ordenados: &[Movimento] = if ja_ordenado {
        movimentos
    } else {
        let mut v = movimentos.to_vec();
        v.sort_by_key(|m| (m.data, m.id));
        ordenados_buf = v;
        &ordenados_buf
    };

    // A abertura mais recente substitui tudo o que veio antes dela.
    let inicio = ordenados.iter().rposition(|m| m.evento == Evento::Abertura).unwrap_or(0);
    let mut lotes: VecDeque<Lote> = VecDeque::new();
    let mut incompleto: Option<(i64, NaiveDate)> = None;

    for m in &ordenados[inicio..] {
        match m.evento {
            Evento::Compra | Evento::Abertura => lotes.push_back(Lote {
                data: m.data,
                quantidade_micros: m.quantidade_micros,
                custo_centavos: m.valor_centavos,
                movimentacao_id: m.id,
            }),
            Evento::Resgate => {
                let falta = consumir(&mut lotes, m.quantidade_micros);
                if falta > 0 {
                    let (soma, desde) = incompleto.unwrap_or((0, m.data));
                    incompleto = Some((soma + falta, desde));
                }
            }
            Evento::Vencimento => lotes.clear(),
            Evento::Amortizacao => amortizar(&mut lotes, m.valor_centavos),
            Evento::Juros | Evento::Desconhecido => {}
        }
    }

    let quantidade_micros: i64 = lotes.iter().map(|l| l.quantidade_micros).sum();
    let custo_centavos: i64 = lotes.iter().map(|l| l.custo_centavos).sum();
    let preco_medio_centavos =
        if quantidade_micros > 0 { (custo_centavos as i128 * MICRO / quantidade_micros as i128) as i64 } else { 0 };
    let estado = match incompleto {
        Some((falta_micros, desde)) => EstadoPosicao::Incompleto { falta_micros, desde },
        None => EstadoPosicao::Completo,
    };
    Posicao { quantidade_micros, custo_centavos, preco_medio_centavos, lotes: Vec::from(lotes), estado }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn d(a: i32, m: u32, dia: u32) -> NaiveDate {
        NaiveDate::from_ymd_opt(a, m, dia).unwrap()
    }
    fn mov(id: i64, data: NaiveDate, evento: Evento, q: i64, v: i64) -> Movimento {
        Movimento { id, data, evento, quantidade_micros: q, valor_centavos: v }
    }
    /// As 4 compras reais do IPCA+ 2050 (planilha da B3 de 10/10/2026).
    fn ipca_2050() -> Vec<Movimento> {
        vec![
            mov(1, d(2026, 7, 13), Evento::Compra, 220_000, 19_685),
            mov(2, d(2026, 8, 4), Evento::Compra, 220_000, 19_046),
            mov(3, d(2026, 9, 4), Evento::Compra, 220_000, 19_572),
            mov(4, d(2026, 10, 6), Evento::Compra, 250_000, 27_785),
        ]
    }

    #[test]
    fn as_4_compras_do_ipca_dao_0_91_a_946_02() {
        let p = calcular(&ipca_2050());
        assert_eq!(p.quantidade_micros, 910_000);
        assert_eq!(p.custo_centavos, 86_088);
        assert_eq!(p.preco_medio_centavos, 94_602);
        assert_eq!(p.lotes.len(), 4);
        assert_eq!(p.estado, EstadoPosicao::Completo);
    }

    #[test]
    fn ordem_de_entrada_nao_importa() {
        let mut fora = ipca_2050();
        fora.reverse();
        assert_eq!(calcular(&fora), calcular(&ipca_2050()));
    }

    #[test]
    fn saida_consome_o_lote_mais_antigo_primeiro() {
        let mut m = ipca_2050();
        m.push(mov(5, d(2026, 10, 8), Evento::Resgate, 300_000, 30_000));
        let p = calcular(&m);
        assert_eq!(p.quantidade_micros, 610_000);
        assert_eq!(p.lotes.len(), 3, "o lote de julho saiu inteiro");
        assert_eq!(p.lotes[0].data, d(2026, 8, 4));
        assert_eq!(p.lotes[0].quantidade_micros, 140_000, "agosto perdeu 0,08");
        assert_eq!(p.lotes[0].custo_centavos, 19_046 - 19_046 * 80_000 / 220_000);
    }

    #[test]
    fn amortizacao_reduz_o_custo_sem_mexer_na_quantidade() {
        let m = vec![
            mov(1, d(2021, 1, 4), Evento::Compra, 5_000_000, 500_000),
            mov(2, d(2021, 3, 26), Evento::Amortizacao, 5_000_000, 33_333),
            mov(3, d(2021, 3, 26), Evento::Juros, 5_000_000, 2_607),
        ];
        let p = calcular(&m);
        assert_eq!(p.quantidade_micros, 5_000_000);
        assert_eq!(p.custo_centavos, 500_000 - 33_333);
    }

    #[test]
    fn vencimento_zera_a_posicao() {
        let mut m = ipca_2050();
        m.push(mov(5, d(2050, 8, 15), Evento::Vencimento, 910_000, 400_000));
        let p = calcular(&m);
        assert_eq!(p.quantidade_micros, 0);
        assert!(p.lotes.is_empty());
        assert_eq!(p.estado, EstadoPosicao::Completo);
    }

    #[test]
    fn saida_sem_entrada_fica_incompleta_sem_quantidade_negativa() {
        let m = vec![mov(1, d(2025, 6, 10), Evento::Resgate, 24_694_000_000, 24_734)];
        let p = calcular(&m);
        assert_eq!(p.quantidade_micros, 0);
        assert_eq!(p.estado, EstadoPosicao::Incompleto { falta_micros: 24_694_000_000, desde: d(2025, 6, 10) });
    }

    #[test]
    fn a_abertura_mais_recente_vence_e_apaga_o_que_veio_antes() {
        let m = vec![
            mov(1, d(2025, 6, 10), Evento::Resgate, 100, 1),
            mov(2, d(2025, 1, 1), Evento::Abertura, 1_000_000, 10_000),
            mov(3, d(2025, 2, 1), Evento::Abertura, 2_000_000, 30_000),
            mov(4, d(2025, 7, 1), Evento::Compra, 1_000_000, 20_000),
        ];
        let p = calcular(&m);
        assert_eq!(p.quantidade_micros, 2_000_000 - 100 + 1_000_000);
        assert_eq!(p.estado, EstadoPosicao::Completo);
        assert_eq!(p.lotes[0].data, d(2025, 2, 1));
    }

    #[test]
    fn juros_e_desconhecido_nao_mexem_em_nada() {
        let mut m = ipca_2050();
        m.push(mov(5, d(2026, 10, 9), Evento::Juros, 910_000, 5_000));
        m.push(mov(6, d(2026, 10, 9), Evento::Desconhecido, 1, 1));
        assert_eq!(calcular(&m).quantidade_micros, 910_000);
    }

    #[test]
    fn evento_ida_e_volta_pelo_texto() {
        for e in [
            Evento::Compra,
            Evento::Resgate,
            Evento::Vencimento,
            Evento::Amortizacao,
            Evento::Juros,
            Evento::Abertura,
            Evento::Desconhecido,
        ] {
            assert_eq!(Evento::de_texto(e.como_texto()), Some(e));
        }
    }

    #[test]
    fn cdb_aplicacao_gera_lote_com_quantidade_proporcional_ao_custo() {
        let m = vec![mov(1, d(2026, 10, 5), Evento::Compra, 12_434_070_000_000, 12_434_070)];
        let p = calcular(&m);
        assert_eq!(p.lotes.len(), 1);
        assert_eq!(p.custo_centavos, 12_434_070);
        assert_eq!(p.quantidade_micros, 12_434_070_000_000);
        assert_eq!(p.quantidade_micros / 1_000_000, p.custo_centavos);
        assert_eq!(p.lotes[0].custo_centavos, 12_434_070);
        assert_eq!(p.lotes[0].quantidade_micros / 1_000_000, p.lotes[0].custo_centavos);
        assert_eq!(p.estado, EstadoPosicao::Completo);
    }

    #[test]
    fn cdb_resgate_parcial_baixa_custo_proporcional_e_rendimento_nao_entra_no_custo() {
        let m = vec![
            mov(1, d(2025, 5, 10), Evento::Compra, 12_434_070_000_000, 12_434_070),
            mov(2, d(2025, 6, 10), Evento::Resgate, 4_998_000_000, 5_006),
        ];
        let p = calcular(&m);
        assert_eq!(p.lotes.len(), 1);
        let custo_esperado = 12_434_070 - 4_998;
        let quantidade_esperada = 12_434_070_000_000 - 4_998_000_000;
        assert_eq!(p.custo_centavos, custo_esperado);
        assert_eq!(p.quantidade_micros, quantidade_esperada);
        assert_ne!(p.custo_centavos, 12_434_070 - 5_006, "rendimento não baixa custo");
        assert_eq!(p.lotes[0].custo_centavos, custo_esperado);
        assert_eq!(p.lotes[0].quantidade_micros, quantidade_esperada);
        assert_eq!(p.lotes[0].quantidade_micros / 1_000_000, p.lotes[0].custo_centavos);
        assert_eq!(p.estado, EstadoPosicao::Completo);
    }

    #[test]
    fn cdb_duas_aplicacoes_e_resgate_que_consome_primeira_e_parte_da_segunda() {
        let m = vec![
            mov(1, d(2026, 1, 10), Evento::Compra, 10_000_000_000, 10_000),
            mov(2, d(2026, 2, 10), Evento::Compra, 20_000_000_000, 20_000),
            mov(3, d(2026, 3, 10), Evento::Resgate, 15_000_000_000, 15_500),
        ];
        let p = calcular(&m);
        assert_eq!(p.lotes.len(), 1, "primeira aplicação foi consumida por completo");
        assert_eq!(p.lotes[0].movimentacao_id, 2);
        assert_eq!(p.lotes[0].data, d(2026, 2, 10));
        assert_eq!(p.lotes[0].quantidade_micros, 15_000_000_000);
        assert_eq!(p.lotes[0].custo_centavos, 15_000);
        assert_eq!(p.quantidade_micros, 15_000_000_000);
        assert_eq!(p.custo_centavos, 15_000);
        assert_eq!(p.estado, EstadoPosicao::Completo);
    }

    #[test]
    fn cdb_resgate_maior_que_aplicado_fica_incompleto_com_quantidade_zero() {
        let m = vec![
            mov(1, d(2026, 1, 10), Evento::Compra, 10_000_000_000, 10_000),
            mov(2, d(2026, 2, 10), Evento::Resgate, 15_000_000_000, 15_500),
        ];
        let p = calcular(&m);
        assert_eq!(p.quantidade_micros, 0);
        assert_eq!(p.custo_centavos, 0);
        assert_eq!(p.preco_medio_centavos, 0);
        assert!(p.lotes.is_empty());
        assert_eq!(p.estado, EstadoPosicao::Incompleto { falta_micros: 5_000_000_000, desde: d(2026, 2, 10) });
    }

    #[test]
    fn cdb_mesma_data_desempata_pelo_id() {
        let data = d(2026, 5, 10);
        let c1 = mov(1, data, Evento::Compra, 10_000_000_000, 10_000);
        let r2 = mov(2, data, Evento::Resgate, 10_000_000_000, 10_000);
        let p = calcular(&[r2, c1]);
        assert_eq!(p.quantidade_micros, 0);
        assert_eq!(p.estado, EstadoPosicao::Completo);

        let c_id1 = mov(1, data, Evento::Compra, 10_000_000_000, 10_000);
        let c_id2 = mov(2, data, Evento::Compra, 20_000_000_000, 20_000);
        let p2 = calcular(&[c_id2, c_id1]);
        assert_eq!(p2.lotes.len(), 2);
        assert_eq!(p2.lotes[0].movimentacao_id, 1);
        assert_eq!(p2.lotes[1].movimentacao_id, 2);
    }

    #[test]
    fn cdb_vencimento_apos_incompleto_mantem_incompleto() {
        let m = vec![
            mov(1, d(2026, 1, 10), Evento::Resgate, 5_000_000_000, 5_000),
            mov(2, d(2026, 2, 10), Evento::Vencimento, 0, 0),
        ];
        let p = calcular(&m);
        assert_eq!(p.quantidade_micros, 0);
        assert!(p.lotes.is_empty());
        assert_eq!(p.estado, EstadoPosicao::Incompleto { falta_micros: 5_000_000_000, desde: d(2026, 1, 10) });
    }

    #[test]
    fn propriedades_lotes_cdb_custo_quantidade_ordem_e_preco_medio() {
        use crate::calculadoras::sorteio::Sorteio;

        let mut s = Sorteio::novo(42);
        for i_rodada in 0..300 {
            let n_movimentos = s.entre(1, 8);
            let mut movimentos = Vec::with_capacity(n_movimentos as usize);
            let mut total_compras_custo: i64 = 0;
            let mut total_compras_micros: i64 = 0;
            let mut total_resgates_micros: i64 = 0;

            for id in 1..=n_movimentos {
                let mes = s.entre(1, 12) as u32;
                let dia = s.entre(1, 28) as u32;
                let data = d(2026, mes, dia);
                let eh_compra = s.entre(0, 1) == 0;
                let cotas = s.entre(1, 1_000_000);
                let quantidade_micros = cotas * 1_000_000;

                if eh_compra {
                    let valor_centavos = cotas;
                    total_compras_custo += valor_centavos;
                    total_compras_micros += quantidade_micros;
                    movimentos.push(mov(id, data, Evento::Compra, quantidade_micros, valor_centavos));
                } else {
                    let rendimento = s.entre(0, 1_000);
                    let valor_centavos = cotas + rendimento;
                    total_resgates_micros += quantidade_micros;
                    movimentos.push(mov(id, data, Evento::Resgate, quantidade_micros, valor_centavos));
                }
            }

            let p = calcular(&movimentos);

            // Σ custo_centavos dos lotes ≤ Σ compras
            assert!(
                p.custo_centavos <= total_compras_custo,
                "rodada {i_rodada}: custo {} > compras {}",
                p.custo_centavos,
                total_compras_custo
            );

            // Σ quantidade_micros = Σ compras − Σ resgates quando Completo
            if let EstadoPosicao::Completo = p.estado {
                let esperado_micros = total_compras_micros - total_resgates_micros;
                assert_eq!(
                    p.quantidade_micros, esperado_micros,
                    "rodada {i_rodada}: quantidade {} != compras {} - resgates {}",
                    p.quantidade_micros, total_compras_micros, total_resgates_micros
                );
            }

            // embaralhar a entrada não muda o resultado
            let mut embaralhado = movimentos.clone();
            for i in (1..embaralhado.len()).rev() {
                let j = s.entre(0, i as i64) as usize;
                embaralhado.swap(i, j);
            }
            assert_eq!(calcular(&embaralhado), p, "rodada {i_rodada}: resultado mudou ao embaralhar");

            // preco_medio × quantidade / 10⁶ difere do custo em no máximo 1 centavo
            let aprox = (p.preco_medio_centavos as i128 * p.quantidade_micros as i128 / 1_000_000) as i64;
            let dif = (aprox - p.custo_centavos).abs();
            assert!(dif <= 1, "rodada {i_rodada}: dif {dif} > 1 (aprox={aprox}, custo={})", p.custo_centavos);
        }
    }

    #[test]
    fn resgate_multiplo_com_vec_deque_consome_todos_os_lotes_mais_antigos() {
        let mut movs: Vec<Movimento> = (1..=50)
            .map(|i| mov(i, d(2026, 1, 1) + chrono::Duration::days(i), Evento::Compra, 1_000_000, i * 100))
            .collect();
        movs.push(mov(51, d(2026, 6, 1), Evento::Resgate, 48_500_000, 100_000));
        let p = calcular(&movs);
        assert_eq!(p.estado, EstadoPosicao::Completo);
        assert_eq!(p.quantidade_micros, 1_500_000);
        assert_eq!(p.lotes.len(), 2);
        assert_eq!(p.lotes[0].movimentacao_id, 49);
        assert_eq!(p.lotes[0].quantidade_micros, 500_000);
        assert_eq!(p.lotes[0].custo_centavos, 2_450);
        assert_eq!(p.lotes[1].movimentacao_id, 50);
        assert_eq!(p.lotes[1].quantidade_micros, 1_000_000);
        assert_eq!(p.lotes[1].custo_centavos, 5_000);
    }
}
