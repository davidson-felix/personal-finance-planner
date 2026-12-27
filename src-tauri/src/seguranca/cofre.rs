//! Cofre do PIN de bloqueio — PBKDF2-HMAC-SHA256 derivado e comparado aqui,
//! nunca no renderer. Mesmo algoritmo e parâmetros que o WebCrypto usava até
//! a v2.3.0 (600 000 iterações, salt de 16 bytes, hash de 32 bytes, senha em
//! UTF-8), então os hashes já gravados continuam válidos sem migração.
//!
//! Puro e síncrono: quem chama roda em `spawn_blocking` (600 000 iterações
//! custam ~0,2 s em release).

use std::fmt;

use serde::Deserialize;
use sha2::Sha256;
use subtle::ConstantTimeEq;
use zeroize::Zeroize;

use crate::protecao::erro::{Codigo, ProtecaoErro};

/// Recomendação OWASP (2023) para PBKDF2-HMAC-SHA256.
pub const ITERACOES: u32 = 600_000;
const BYTES_SALT: usize = 16;
const BYTES_HASH: usize = 32;
const TAMANHO_MINIMO_SENHA: usize = 4;
/// Teto só contra payload absurdo — ninguém digita 128 caracteres de PIN.
const TAMANHO_MAXIMO_SENHA: usize = 128;
const TAMANHO_MINIMO_FRASE: usize = 12;
const TAMANHO_MAXIMO_FRASE: usize = 256;

/// Senha em texto puro vinda do renderer. `Debug` mascarado (nunca vaza num
/// `tracing`/`{:?}` acidental) e zerada da memória ao sair de escopo.
#[derive(Deserialize)]
#[serde(transparent)]
pub struct Senha(String);

impl Senha {
    #[cfg(test)]
    pub fn de(texto: &str) -> Self {
        Senha(texto.to_owned())
    }

    /// Para o que o Rust mesmo gera ou normaliza (a chave de recuperação); o renderer chega por `Deserialize`.
    pub(crate) fn de_texto(texto: &str) -> Self {
        Senha(texto.to_owned())
    }

    pub(crate) fn bytes(&self) -> &[u8] {
        self.0.as_bytes()
    }

    pub fn validar_formato(&self) -> Result<(), String> {
        let tamanho = self.0.chars().count();
        if tamanho < TAMANHO_MINIMO_SENHA {
            return Err(format!("A senha precisa ter pelo menos {TAMANHO_MINIMO_SENHA} caracteres."));
        }
        if tamanho > TAMANHO_MAXIMO_SENHA {
            return Err(format!("A senha pode ter no máximo {TAMANHO_MAXIMO_SENHA} caracteres."));
        }
        Ok(())
    }

    /// Frase-senha do backup cifrado: 12 a 256 caracteres. Diferente do PIN (4–128), e checada antes de
    /// qualquer KDF ou I/O, para uma frase gigante nunca chegar à derivação.
    pub fn validar_frase(&self) -> Result<(), ProtecaoErro> {
        let tamanho = self.0.chars().count();
        if tamanho < TAMANHO_MINIMO_FRASE {
            return Err(Codigo::FraseSenhaCurta.into());
        }
        if tamanho > TAMANHO_MAXIMO_FRASE {
            return Err(Codigo::ArgumentoInvalido.into());
        }
        Ok(())
    }
}

impl fmt::Debug for Senha {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Senha(***)")
    }
}

impl Drop for Senha {
    fn drop(&mut self) {
        self.0.zeroize();
    }
}

/// O que vai para a tabela `seguranca` — só salt e hash, nunca a senha.
pub struct Registro {
    pub salt_hex: String,
    pub hash_hex: String,
    pub iteracoes: u32,
}

/// Salt novo do RNG do sistema operacional + hash com `iteracoes`.
pub fn gerar(senha: &Senha, iteracoes: u32) -> Result<Registro, String> {
    let mut salt = [0u8; BYTES_SALT];
    getrandom::fill(&mut salt).map_err(|e| format!("gerador aleatório do sistema indisponível: {e}"))?;
    let mut hash = derivar(senha.bytes(), &salt, iteracoes);
    let registro = Registro { salt_hex: para_hex(&salt), hash_hex: para_hex(&hash), iteracoes };
    hash.zeroize();
    Ok(registro)
}

/// Confere `senha` contra o registro gravado em tempo constante. Registro
/// corrompido (hex inválido, tamanho errado, iterações fora de faixa) nunca
/// aceita — devolve `false`, não erro, para não virar oráculo.
pub fn confere(senha: &Senha, salt_hex: &str, hash_hex: &str, iteracoes: i64) -> bool {
    let (Some(salt), Some(esperado)) = (de_hex(salt_hex), de_hex(hash_hex)) else {
        return false;
    };
    let Ok(iteracoes) = u32::try_from(iteracoes) else {
        return false;
    };
    if iteracoes == 0 || salt.is_empty() || esperado.len() != BYTES_HASH {
        return false;
    }
    let mut obtido = derivar(senha.bytes(), &salt, iteracoes);
    let igual: bool = obtido[..].ct_eq(&esperado[..]).into();
    obtido.zeroize();
    igual
}

fn derivar(senha: &[u8], salt: &[u8], iteracoes: u32) -> [u8; BYTES_HASH] {
    pbkdf2::pbkdf2_hmac_array::<Sha256, BYTES_HASH>(senha, salt, iteracoes)
}

fn para_hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn de_hex(texto: &str) -> Option<Vec<u8>> {
    if !texto.len().is_multiple_of(2) || !texto.is_ascii() {
        return None;
    }
    (0..texto.len()).step_by(2).map(|i| u8::from_str_radix(&texto[i..i + 2], 16).ok()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Iterações baixas nos testes: 600 000 em build de debug levam segundos.
    const ITERACOES_TESTE: u32 = 1_000;

    #[test]
    fn derivacao_bate_com_o_vetor_da_rfc_7914() {
        let hash = derivar(b"passwd", b"salt", 1);

        assert_eq!(para_hex(&hash), "55ac046e56e3089fec1691c22544b605f94185216dde0465e68b9d57c20dacbc");
    }

    #[test]
    fn confere_hash_gerado_pelo_pbkdf2_padrao_do_webcrypto_com_senha_acentuada() {
        // Gerado fora do Rust (crypto.pbkdf2Sync do Node, mesma primitiva do
        // WebCrypto): prova que hashes gravados até a v2.3.0 continuam valendo.
        let salt = "000102030405060708090a0b0c0d0e0f";
        let hash = "6342ebfb8ebb23d9976aa68fb713494bde6312bd3050015ab20bd75f3c806db1";

        assert!(confere(&Senha::de("senhá1"), salt, hash, 1_000));
        assert!(!confere(&Senha::de("senha1"), salt, hash, 1_000));
    }

    #[test]
    fn gerar_e_conferir_fecham_o_ciclo_e_rejeitam_senha_errada() {
        let registro = gerar(&Senha::de("1234"), ITERACOES_TESTE).unwrap();

        assert!(confere(&Senha::de("1234"), &registro.salt_hex, &registro.hash_hex, ITERACOES_TESTE as i64));
        assert!(!confere(&Senha::de("1235"), &registro.salt_hex, &registro.hash_hex, ITERACOES_TESTE as i64));
    }

    #[test]
    fn gerar_usa_salt_novo_de_16_bytes_a_cada_chamada() {
        let a = gerar(&Senha::de("1234"), ITERACOES_TESTE).unwrap();
        let b = gerar(&Senha::de("1234"), ITERACOES_TESTE).unwrap();

        assert_eq!(a.salt_hex.len(), BYTES_SALT * 2);
        assert_ne!(a.salt_hex, b.salt_hex);
        assert_ne!(a.hash_hex, b.hash_hex);
    }

    #[test]
    fn registro_corrompido_nunca_aceita() {
        let r = gerar(&Senha::de("1234"), ITERACOES_TESTE).unwrap();
        let senha = Senha::de("1234");

        assert!(!confere(&senha, "zz", &r.hash_hex, ITERACOES_TESTE as i64));
        assert!(!confere(&senha, &r.salt_hex, "abc", ITERACOES_TESTE as i64));
        assert!(!confere(&senha, &r.salt_hex, &r.hash_hex[..32], ITERACOES_TESTE as i64));
        assert!(!confere(&senha, "", &r.hash_hex, ITERACOES_TESTE as i64));
        assert!(!confere(&senha, &r.salt_hex, &r.hash_hex, 0));
        assert!(!confere(&senha, &r.salt_hex, &r.hash_hex, -1));
    }

    #[test]
    fn debug_da_senha_nunca_mostra_o_conteudo() {
        let texto = format!("{:?}", Senha::de("segredo-1234"));

        assert!(!texto.contains("segredo"));
        assert_eq!(texto, "Senha(***)");
    }

    #[test]
    fn validar_formato_exige_entre_4_e_128_caracteres_contando_acentos_como_um() {
        assert!(Senha::de("123").validar_formato().is_err());
        assert!(Senha::de("çãõé").validar_formato().is_ok());
        assert!(Senha::de(&"a".repeat(128)).validar_formato().is_ok());
        assert!(Senha::de(&"a".repeat(129)).validar_formato().is_err());
    }

    #[test]
    fn frase_longa_demais_recusada_antes_do_kdf() {
        let codigo = |frase: &str| Senha::de(frase).validar_frase().map_err(|e| e.codigo);

        assert_eq!(codigo(&"a".repeat(11)), Err("FRASE_SENHA_CURTA"));
        assert_eq!(codigo(&"😀".repeat(12)), Ok(()), "emoji conta como um caractere");
        assert_eq!(codigo(&"a".repeat(256)), Ok(()));
        assert_eq!(codigo(&"a".repeat(257)), Err("ARGUMENTO_INVALIDO"));
        assert_eq!(codigo(&"a".repeat(1_000_000)), Err("ARGUMENTO_INVALIDO"));
    }

    #[test]
    fn propriedade_gerar_e_conferir_com_semente_fixa() {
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
                let range = (max - min + 1) as u64;
                min + (self.next_u64() % range) as usize
            }
        }

        let mut rng = Rng(42);
        let mut alfabeto: Vec<char> = (0x20u8..=0x7eu8).map(|b| b as char).collect();
        alfabeto.extend(['ç', 'ã', 'é', '€', '😀']);

        for _ in 0..200 {
            let tam = rng.gen_range(4, 128);
            let mut chars: Vec<char> = (0..tam).map(|_| alfabeto[rng.gen_range(0, alfabeto.len() - 1)]).collect();
            let senha_str: String = chars.iter().collect();
            let senha = Senha::de(&senha_str);

            let reg = gerar(&senha, ITERACOES_TESTE).expect("gerar deve funcionar");
            assert!(
                confere(&senha, &reg.salt_hex, &reg.hash_hex, ITERACOES_TESTE as i64),
                "senha original deve conferir"
            );

            let pos = rng.gen_range(0, chars.len() - 1);
            let orig = chars[pos];
            let mut novo = alfabeto[rng.gen_range(0, alfabeto.len() - 1)];
            if novo == orig {
                novo = if orig == '😀' { 'ç' } else { '😀' };
            }
            chars[pos] = novo;
            let trocada_str: String = chars.into_iter().collect();
            let trocada = Senha::de(&trocada_str);
            assert!(
                !confere(&trocada, &reg.salt_hex, &reg.hash_hex, ITERACOES_TESTE as i64),
                "senha com caractere trocado não deve conferir"
            );
        }
    }

    #[test]
    fn propriedade_de_hex_e_para_hex_com_semente_fixa() {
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
                let range = (max - min + 1) as u64;
                min + (self.next_u64() % range) as usize
            }
        }

        let mut rng = Rng(1337);
        for _ in 0..1000 {
            let len = rng.gen_range(0, 64);
            let bytes: Vec<u8> = (0..len).map(|_| rng.next_u64() as u8).collect();
            let hex = para_hex(&bytes);
            assert_eq!(de_hex(&hex), Some(bytes));
        }

        assert_eq!(de_hex("abc"), None);
        assert_eq!(de_hex("zz"), None);
        assert_eq!(de_hex("é1"), None);
    }

    #[test]
    fn validar_formato_bordas_espacos_e_emojis() {
        assert!(Senha::de("    ").validar_formato().is_ok());

        let err_min = Senha::de("😀😀").validar_formato().unwrap_err();
        assert!(err_min.contains("pelo menos 4"));

        let senha_128 = "😀".repeat(128);
        assert!(Senha::de(&senha_128).validar_formato().is_ok());

        let senha_129 = "😀".repeat(129);
        let err_max = Senha::de(&senha_129).validar_formato().unwrap_err();
        assert!(err_max.contains("no máximo 128"));
    }
}
