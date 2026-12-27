//! Formato `.planbak` v1 (camada 7). Uma chave de dados aleatória cifra o banco em blocos de 64 KiB com
//! AES-256-GCM; a chave da frase (Argon2id) só embrulha essa chave de dados. Com o banco cifrado (camada 3) o
//! conteúdo é a cópia `VACUUM INTO`, que já sai cifrada, e a chave de dados **é** a chave do banco: embrulhada pela
//! frase, ela volta para quem restaura sem precisar do Cofre do Windows (decisão de 16/10,.
//! Nenhum banco aberto toca o disco nesse caminho.
//!
//! Cabeçalho (105 bytes, inteiros little-endian):
//! `PLANBAK\0` · versão (1) · conteúdo (0 = SQLite) · m, t, p do Argon2id (u32 cada) · sal (16) ·
//! prefixo de nonce dos blocos (7) · nonce da chave embrulhada (12) · chave embrulhada (32) · etiqueta (16).
//! Os 45 primeiros bytes são o AAD da chave embrulhada: mexer em qualquer campo do cabeçalho reprova a
//! abertura. Cada bloco usa o nonce `prefixo · contador u32 BE · último (0/1)` (construção STREAM), então
//! bloco trocado de lugar, repetido ou arquivo cortado também reprovam.

use std::io::{Read, Write};

use aes_gcm::aead::{Nonce, Tag};
use aes_gcm::{AeadInOut, Aes256Gcm, KeyInit};
use argon2::{Algorithm, Argon2, Params, Version};
use zeroize::Zeroizing;

use super::banco_cifrado::ChaveBanco;
use super::erro::{Codigo, ProtecaoErro};
use crate::seguranca::Senha;

pub const MAGIA: &[u8; 8] = b"PLANBAK\0";
pub const VERSAO: u8 = 1;
const CONTEUDO_SQLITE: u8 = 0;
const CONTEUDO_SQLCIPHER: u8 = 1;
pub const TAMANHO_CABECALHO: usize = 105;
const FIM_DO_AAD: usize = 45;
pub const BLOCO: usize = 64 * 1024;
const ETIQUETA: usize = 16;
const BYTES_CHAVE: usize = 32;
pub const BYTES_SAL: usize = 16;
const BYTES_PREFIXO: usize = 7;
const BYTES_NONCE: usize = 12;

/// Custo do Argon2id. Gravado no cabeçalho para um arquivo antigo abrir mesmo se o padrão subir.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct CustoKdf {
    pub memoria_kib: u32,
    pub passagens: u32,
    pub paralelismo: u32,
}

/// 64 MiB, 3 passagens: perto de 1 s num PC comum em release, sempre numa vaga (P10 §6).
pub const CUSTO_PADRAO: CustoKdf = CustoKdf { memoria_kib: 64 * 1024, passagens: 3, paralelismo: 1 };

/// Tetos de leitura: um cabeçalho adulterado não pode pedir 4 GiB de memória nem horas de CPU.
const MEMORIA_MAXIMA_KIB: u32 = 256 * 1024;
const PASSAGENS_MAXIMAS: u32 = 16;
const PARALELISMO_MAXIMO: u32 = 4;

/// Chave derivada da frase; zerada ao sair de escopo.
pub type ChaveDaFrase = Zeroizing<[u8; BYTES_CHAVE]>;

/// Fonte de bytes aleatórios: o RNG do sistema em produção, sequência fixa no teste de formato.
pub type Sorteio<'a> = &'a mut dyn FnMut(&mut [u8]) -> Result<(), ProtecaoErro>;

pub fn sortear_do_sistema(destino: &mut [u8]) -> Result<(), ProtecaoErro> {
    getrandom::fill(destino).map_err(|_| {
        tracing::warn!(origem = "getrandom", "gerador aleatório do sistema indisponível");
        Codigo::ErroInterno.into()
    })
}

/// O que há dentro dos blocos: um banco aberto, ou a cópia cifrada de um banco cifrado, cuja chave vai embrulhada.
#[derive(Clone, Copy)]
pub enum Conteudo<'a> {
    Sqlite,
    SqlCipher(&'a ChaveBanco),
}

/// Campos do cabeçalho que a derivação precisa antes de abrir o resto.
pub struct Cabecalho {
    bytes: [u8; TAMANHO_CABECALHO],
    pub custo: CustoKdf,
}

impl Cabecalho {
    pub fn sal(&self) -> &[u8] {
        &self.bytes[22..38]
    }

    /// O conteúdo é um banco SQLCipher (a chave sai de `decifrar`).
    pub fn conteudo_cifrado(&self) -> bool {
        self.bytes[9] == CONTEUDO_SQLCIPHER
    }
}

fn corrompido() -> ProtecaoErro {
    Codigo::BackupCorrompido.into()
}

fn custo_aceito(custo: CustoKdf) -> bool {
    custo.memoria_kib <= MEMORIA_MAXIMA_KIB
        && (1..=PASSAGENS_MAXIMAS).contains(&custo.passagens)
        && (1..=PARALELISMO_MAXIMO).contains(&custo.paralelismo)
}

/// Argon2id da frase. Custo fora dos tetos ou recusado pelo Argon2 vira `BACKUP_CORROMPIDO`: só chega
/// aqui um custo vindo do código ou de um cabeçalho já conferido por `ler_cabecalho`.
pub fn derivar(frase: &Senha, sal: &[u8], custo: CustoKdf) -> Result<ChaveDaFrase, ProtecaoErro> {
    if !custo_aceito(custo) {
        return Err(corrompido());
    }
    let parametros = Params::new(custo.memoria_kib, custo.passagens, custo.paralelismo, Some(BYTES_CHAVE))
        .map_err(|_| corrompido())?;
    let mut chave = Zeroizing::new([0u8; BYTES_CHAVE]);
    Argon2::new(Algorithm::Argon2id, Version::V0x13, parametros)
        .hash_password_into(frase.bytes(), sal, chave.as_mut_slice())
        .map_err(|_| corrompido())?;
    Ok(chave)
}

/// Chave que cifra os blocos. Com banco aberto é a própria chave embrulhada; com banco cifrado a embrulhada é a chave
/// do banco, que não é reaproveitada no AES-GCM: os blocos usam um hash dela com rótulo de domínio.
fn chave_dos_blocos(embrulhada: &[u8; BYTES_CHAVE], conteudo_cifrado: bool) -> Zeroizing<[u8; BYTES_CHAVE]> {
    use sha2::{Digest, Sha256};
    if !conteudo_cifrado {
        return Zeroizing::new(*embrulhada);
    }
    let mut hash = Sha256::new();
    hash.update(b"planejador.planbak.v1.blocos");
    hash.update(embrulhada);
    let mut chave = Zeroizing::new([0u8; BYTES_CHAVE]);
    chave.copy_from_slice(hash.finalize().as_slice());
    chave
}

fn u32_em(bytes: &[u8], inicio: usize) -> u32 {
    let mut campo = [0u8; 4];
    campo.copy_from_slice(&bytes[inicio..inicio + 4]);
    u32::from_le_bytes(campo)
}

/// Enche `buffer` até o fim ou até a entrada acabar; devolve quantos bytes leu.
fn encher(entrada: &mut dyn Read, buffer: &mut [u8]) -> Result<usize, ProtecaoErro> {
    let mut lidos = 0;
    while lidos < buffer.len() {
        match entrada.read(&mut buffer[lidos..]) {
            Ok(0) => break,
            Ok(n) => lidos += n,
            Err(erro) if erro.kind() == std::io::ErrorKind::Interrupted => {}
            Err(erro) => return Err(erro.into()),
        }
    }
    Ok(lidos)
}

/// Lê e confere só o que não depende da frase: magia, versão, conteúdo e os tetos do custo.
pub fn ler_cabecalho(entrada: &mut dyn Read) -> Result<Cabecalho, ProtecaoErro> {
    let mut bytes = [0u8; TAMANHO_CABECALHO];
    if encher(entrada, &mut bytes)? < TAMANHO_CABECALHO
        || &bytes[..8] != MAGIA
        || bytes[8] != VERSAO
        || !matches!(bytes[9], CONTEUDO_SQLITE | CONTEUDO_SQLCIPHER)
    {
        return Err(corrompido());
    }
    let custo =
        CustoKdf { memoria_kib: u32_em(&bytes, 10), passagens: u32_em(&bytes, 14), paralelismo: u32_em(&bytes, 18) };
    if !custo_aceito(custo) {
        return Err(corrompido());
    }
    Ok(Cabecalho { bytes, custo })
}

fn cifra(chave: &[u8]) -> Result<Aes256Gcm, ProtecaoErro> {
    Aes256Gcm::new_from_slice(chave).map_err(|_| Codigo::ErroInterno.into())
}

/// Nonce do bloco: prefixo do arquivo, contador e a marca de último (STREAM-BE32).
fn nonce_do_bloco(prefixo: &[u8], contador: u32, ultimo: bool) -> Nonce<Aes256Gcm> {
    let mut nonce = [0u8; BYTES_NONCE];
    nonce[..BYTES_PREFIXO].copy_from_slice(prefixo);
    nonce[BYTES_PREFIXO..11].copy_from_slice(&contador.to_be_bytes());
    nonce[11] = u8::from(ultimo);
    nonce.into()
}

fn etiqueta_de(bytes: &[u8]) -> Tag<Aes256Gcm> {
    let mut etiqueta = [0u8; ETIQUETA];
    etiqueta.copy_from_slice(bytes);
    etiqueta.into()
}

/// Cifra `entrada` inteira em `saida`. `sal` é o mesmo usado em `derivar`.
pub fn cifrar(
    entrada: &mut dyn Read,
    saida: &mut dyn Write,
    chave_da_frase: &ChaveDaFrase,
    sal: &[u8; BYTES_SAL],
    custo: CustoKdf,
    conteudo: Conteudo<'_>,
    sorteio: Sorteio<'_>,
) -> Result<(), ProtecaoErro> {
    let mut chave_de_dados = Zeroizing::new([0u8; BYTES_CHAVE]);
    let tipo = match conteudo {
        Conteudo::Sqlite => {
            sorteio(chave_de_dados.as_mut_slice())?;
            CONTEUDO_SQLITE
        }
        Conteudo::SqlCipher(chave) => {
            chave_de_dados.copy_from_slice(chave.bytes());
            CONTEUDO_SQLCIPHER
        }
    };
    let mut cabecalho = [0u8; TAMANHO_CABECALHO];
    cabecalho[..8].copy_from_slice(MAGIA);
    cabecalho[8] = VERSAO;
    cabecalho[9] = tipo;
    cabecalho[10..14].copy_from_slice(&custo.memoria_kib.to_le_bytes());
    cabecalho[14..18].copy_from_slice(&custo.passagens.to_le_bytes());
    cabecalho[18..22].copy_from_slice(&custo.paralelismo.to_le_bytes());
    cabecalho[22..38].copy_from_slice(sal);
    sorteio(&mut cabecalho[38..FIM_DO_AAD])?;
    sorteio(&mut cabecalho[FIM_DO_AAD..57])?;

    let (aad, resto) = cabecalho.split_at_mut(FIM_DO_AAD);
    let (nonce_da_chave, resto) = resto.split_at_mut(BYTES_NONCE);
    let (embrulhada, etiqueta) = resto.split_at_mut(BYTES_CHAVE);
    embrulhada.copy_from_slice(chave_de_dados.as_slice());
    let nonce: [u8; BYTES_NONCE] = nonce_da_chave.try_into().map_err(|_| Codigo::ErroInterno)?;
    let marca = cifra(chave_da_frase.as_slice())?
        .encrypt_inout_detached(&nonce.into(), aad, embrulhada.into())
        .map_err(|_| Codigo::ErroInterno)?;
    etiqueta.copy_from_slice(marca.as_slice());
    saida.write_all(&cabecalho)?;

    let prefixo = &cabecalho[38..FIM_DO_AAD];
    let dados = cifra(chave_dos_blocos(&chave_de_dados, tipo == CONTEUDO_SQLCIPHER).as_slice())?;
    let mut atual = Zeroizing::new(vec![0u8; BLOCO]);
    let mut proximo = Zeroizing::new(vec![0u8; BLOCO]);
    let mut lidos = encher(entrada, &mut atual)?;
    let mut contador: u32 = 0;
    loop {
        // Só um bloco cheio pode ter sucessor; a leitura adiantada decide qual bloco leva a marca de último.
        let seguintes = if lidos == BLOCO { encher(entrada, &mut proximo)? } else { 0 };
        let ultimo = seguintes == 0;
        let marca = dados
            .encrypt_inout_detached(&nonce_do_bloco(prefixo, contador, ultimo), &[], (&mut atual[..lidos]).into())
            .map_err(|_| Codigo::ErroInterno)?;
        saida.write_all(&atual[..lidos])?;
        saida.write_all(marca.as_slice())?;
        if ultimo {
            return Ok(());
        }
        std::mem::swap(&mut atual, &mut proximo);
        lidos = seguintes;
        contador = contador.checked_add(1).ok_or(Codigo::ArgumentoInvalido)?;
    }
}

/// Decifra o resto do arquivo (depois de `ler_cabecalho`). Frase errada e arquivo adulterado dão o mesmo
/// `BACKUP_CORROMPIDO`; o que já foi escrito em `saida` deve ser descartado por quem chamou. Num `.planbak` de banco
/// cifrado devolve a chave do banco, que abre o que saiu em `saida`.
pub fn decifrar(
    cabecalho: &Cabecalho,
    entrada: &mut dyn Read,
    saida: &mut dyn Write,
    chave_da_frase: &ChaveDaFrase,
) -> Result<Option<ChaveBanco>, ProtecaoErro> {
    let bytes = &cabecalho.bytes;
    let mut chave_de_dados = Zeroizing::new([0u8; BYTES_CHAVE]);
    chave_de_dados.copy_from_slice(&bytes[57..89]);
    let nonce: [u8; BYTES_NONCE] = bytes[FIM_DO_AAD..57].try_into().map_err(|_| corrompido())?;
    cifra(chave_da_frase.as_slice())?
        .decrypt_inout_detached(
            &nonce.into(),
            &bytes[..FIM_DO_AAD],
            chave_de_dados.as_mut_slice().into(),
            &etiqueta_de(&bytes[89..]),
        )
        .map_err(|_| corrompido())?;

    let prefixo = &bytes[38..FIM_DO_AAD];
    let dados = cifra(chave_dos_blocos(&chave_de_dados, cabecalho.conteudo_cifrado()).as_slice())?;
    // Bloco cifrado = texto + etiqueta. O tamanho vem da constante, nunca do arquivo.
    let mut atual = Zeroizing::new(vec![0u8; BLOCO + ETIQUETA]);
    let mut proximo = Zeroizing::new(vec![0u8; BLOCO + ETIQUETA]);
    let mut lidos = encher(entrada, &mut atual)?;
    let mut contador: u32 = 0;
    loop {
        if lidos < ETIQUETA {
            return Err(corrompido());
        }
        let seguintes = if lidos == BLOCO + ETIQUETA { encher(entrada, &mut proximo)? } else { 0 };
        let ultimo = seguintes == 0;
        let (texto, marca) = atual[..lidos].split_at_mut(lidos - ETIQUETA);
        dados
            .decrypt_inout_detached(&nonce_do_bloco(prefixo, contador, ultimo), &[], texto.into(), &etiqueta_de(marca))
            .map_err(|_| corrompido())?;
        saida.write_all(texto)?;
        if ultimo {
            return Ok(cabecalho.conteudo_cifrado().then(|| ChaveBanco::de_bytes(*chave_de_dados)));
        }
        std::mem::swap(&mut atual, &mut proximo);
        lidos = seguintes;
        contador = contador.checked_add(1).ok_or_else(corrompido)?;
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use sha2::{Digest, Sha256};

    use super::*;

    /// Mínimo do Argon2id: o formato é o mesmo, só a derivação fica rápida.
    pub(crate) const CUSTO_DE_TESTE: CustoKdf = CustoKdf { memoria_kib: 8, passagens: 1, paralelismo: 1 };

    /// Sequência determinística (contador), para o teste de formato e para variar sal/nonce entre chamadas.
    pub(crate) fn sorteio_fixo(semente: u8) -> impl FnMut(&mut [u8]) -> Result<(), ProtecaoErro> {
        let mut proximo = semente;
        move |destino: &mut [u8]| {
            for byte in destino.iter_mut() {
                *byte = proximo;
                proximo = proximo.wrapping_mul(31).wrapping_add(7);
            }
            Ok(())
        }
    }

    pub(crate) fn cifrar_tudo(conteudo: &[u8], frase: &str, sorteio: Sorteio<'_>) -> Vec<u8> {
        let mut sal = [0u8; BYTES_SAL];
        sorteio(&mut sal).unwrap();
        let chave = derivar(&Senha::de(frase), &sal, CUSTO_DE_TESTE).unwrap();
        let mut saida = Vec::new();
        cifrar(&mut &conteudo[..], &mut saida, &chave, &sal, CUSTO_DE_TESTE, Conteudo::Sqlite, sorteio).unwrap();
        saida
    }

    pub(crate) fn decifrar_tudo(arquivo: &[u8], frase: &str) -> Result<Vec<u8>, &'static str> {
        let mut leitor = arquivo;
        let cabecalho = ler_cabecalho(&mut leitor).map_err(|e| e.codigo)?;
        let chave = derivar(&Senha::de(frase), cabecalho.sal(), cabecalho.custo).map_err(|e| e.codigo)?;
        let mut saida = Vec::new();
        decifrar(&cabecalho, &mut leitor, &mut saida, &chave).map_err(|e| e.codigo)?;
        Ok(saida)
    }

    const FRASE: &str = "frase de teste ficticia";

    fn conteudo(tamanho: usize) -> Vec<u8> {
        (0..tamanho).map(|i| (i % 251) as u8).collect()
    }

    // T-B4 (com tamanhos de bloco: 0, 1, um bloco exato, um bloco e um byte e 3 blocos e meio).
    #[test]
    fn ida_e_volta_vale_para_tamanhos_de_borda() {
        let frases = ["frase de teste ficticia", "ação crédito são joão", "😀 espaço  duplo 😀😀😀", "            "];
        let tamanhos =
            [0, 1, 15, 16, 17, 4095, 4096, 4097, BLOCO - 1, BLOCO, BLOCO + 1, 3 * BLOCO + BLOCO / 2, 1 << 20];
        for (i, tamanho) in tamanhos.into_iter().enumerate() {
            let frase = frases[i % frases.len()];
            let original = conteudo(tamanho);
            let arquivo = cifrar_tudo(&original, frase, &mut sorteio_fixo(i as u8));
            let esperado = TAMANHO_CABECALHO + tamanho + ETIQUETA * tamanho.div_ceil(BLOCO).max(1);
            assert_eq!(arquivo.len(), esperado, "tamanho {tamanho}");
            assert_eq!(decifrar_tudo(&arquivo, frase).unwrap(), original, "tamanho {tamanho}");
        }
    }

    // T-B5
    #[test]
    fn duas_exportacoes_do_mesmo_conteudo_geram_arquivos_diferentes() {
        let original = conteudo(5000);
        let primeiro = cifrar_tudo(&original, FRASE, &mut sortear_do_sistema);
        let segundo = cifrar_tudo(&original, FRASE, &mut sortear_do_sistema);

        assert_ne!(primeiro[22..38], segundo[22..38], "sal novo");
        assert_ne!(primeiro[38..57], segundo[38..57], "nonces novos");
        assert_ne!(primeiro[TAMANHO_CABECALHO..], segundo[TAMANHO_CABECALHO..]);
        assert_eq!(decifrar_tudo(&segundo, FRASE).unwrap(), original);
    }

    // T-B6
    #[test]
    fn frase_errada_devolve_backup_corrompido() {
        let arquivo = cifrar_tudo(&conteudo(100), FRASE, &mut sorteio_fixo(1));

        assert_eq!(decifrar_tudo(&arquivo, "frase de teste ficticiA"), Err("BACKUP_CORROMPIDO"));
    }

    // T-B7
    #[test]
    fn arquivo_truncado_em_qualquer_tamanho_devolve_erro_sem_panico() {
        // Dois blocos: o corte na fronteira exata do primeiro também tem de reprovar (flag de último bloco).
        let arquivo = cifrar_tudo(&conteudo(BLOCO + 300), FRASE, &mut sorteio_fixo(2));
        let fronteira = TAMANHO_CABECALHO + BLOCO + ETIQUETA;
        let cortes = (0..TAMANHO_CABECALHO + 40).chain(fronteira - 40..arquivo.len());
        for corte in cortes {
            assert_eq!(decifrar_tudo(&arquivo[..corte], FRASE), Err("BACKUP_CORROMPIDO"), "corte em {corte}");
        }
    }

    // T-B8
    #[test]
    fn um_bit_trocado_em_qualquer_posicao_nunca_decifra() {
        let original = conteudo(300);
        let arquivo = cifrar_tudo(&original, FRASE, &mut sorteio_fixo(3));
        for posicao in 0..arquivo.len() {
            let mut adulterado = arquivo.clone();
            adulterado[posicao] ^= 0x01;
            let resultado = decifrar_tudo(&adulterado, FRASE);
            assert!(resultado.is_err(), "posição {posicao} decifrou");
        }
    }

    #[test]
    fn bytes_a_mais_no_fim_reprovam() {
        let mut arquivo = cifrar_tudo(&conteudo(300), FRASE, &mut sorteio_fixo(4));
        arquivo.extend_from_slice(&[0u8; 20]);

        assert_eq!(decifrar_tudo(&arquivo, FRASE), Err("BACKUP_CORROMPIDO"));
    }

    // T-B9
    #[test]
    fn cabecalho_invalido_vazio_magia_errada_versao_desconhecida_e_custo_absurdo() {
        let valido = cifrar_tudo(&conteudo(10), FRASE, &mut sorteio_fixo(5));
        let mut magia = valido.clone();
        magia[0] = b'X';
        let mut versao = valido.clone();
        versao[8] = 2;
        let mut conteudo_desconhecido = valido.clone();
        conteudo_desconhecido[9] = 7;
        let mut memoria = valido.clone();
        memoria[10..14].copy_from_slice(&u32::MAX.to_le_bytes());
        let mut passagens = valido.clone();
        passagens[14..18].copy_from_slice(&u32::MAX.to_le_bytes());
        let mut paralelismo = valido.clone();
        paralelismo[18..22].copy_from_slice(&0u32.to_le_bytes());

        for (rotulo, arquivo) in [
            ("vazio", Vec::new()),
            ("magia", magia),
            ("versão", versao),
            ("conteúdo", conteudo_desconhecido),
            ("memória", memoria),
            ("passagens", passagens),
            ("paralelismo", paralelismo),
        ] {
            let erro = ler_cabecalho(&mut &arquivo[..]).err().map(|e| e.codigo);
            assert_eq!(erro, Some("BACKUP_CORROMPIDO"), "{rotulo}");
        }
    }

    // T-B10 sem arquivo: `*.planbak` é barrado pelo .gitignore e pela trava de vazamento. Com o sorteio fixo a
    // saída é determinística; o hash trava o formato (mudar KDF, custo, ordem do cabeçalho ou bloco sem subir
    // a versão quebra aqui) e a decifra prova que o arquivo continua abrindo.
    #[test]
    fn golden_planbak_v1_continua_decifrando_com_a_frase_conhecida() {
        let original = conteudo(BLOCO + 1000);
        let arquivo = cifrar_tudo(&original, FRASE, &mut sorteio_fixo(42));
        let hash: String = Sha256::digest(&arquivo).iter().map(|b| format!("{b:02x}")).collect();

        assert_eq!(&arquivo[..10], b"PLANBAK\0\x01\x00");
        assert_eq!(hash, GOLDEN_V1_SHA256, "formato v1 mudou: suba VERSAO em vez de alterar o v1");
        assert_eq!(decifrar_tudo(&arquivo, FRASE).unwrap(), original);
    }

    const GOLDEN_V1_SHA256: &str = "de016d9bd403f064fbb71bcc2e0be5413075210eeeeab5f149b51df519b3d23d";

    // T-B15 (parte do formato; o log e o debug estão em backup_cifrado.rs)
    #[test]
    fn frase_nao_aparece_no_arquivo() {
        let frase = "frase de teste ficticia que nao pode vazar";
        let arquivo = cifrar_tudo(&conteudo(2000), frase, &mut sorteio_fixo(6));

        assert!(!arquivo.windows(frase.len()).any(|janela| janela == frase.as_bytes()));
    }

    #[test]
    fn custo_padrao_e_lido_de_volta_do_cabecalho() {
        let mut sal = [0u8; BYTES_SAL];
        sorteio_fixo(9)(&mut sal).unwrap();
        // Chave fixa (não a derivada): o teste confere só o cabeçalho, sem pagar 64 MiB de Argon2id.
        let chave = Zeroizing::new([7u8; BYTES_CHAVE]);
        let mut arquivo = Vec::new();
        cifrar(&mut &b"abc"[..], &mut arquivo, &chave, &sal, CUSTO_PADRAO, Conteudo::Sqlite, &mut sorteio_fixo(10))
            .unwrap();

        let cabecalho = ler_cabecalho(&mut &arquivo[..]).unwrap();
        assert_eq!(cabecalho.custo, CUSTO_PADRAO);
        assert_eq!(cabecalho.sal(), sal);
    }

    #[test]
    fn conteudo_sqlcipher_embrulha_a_chave_do_banco_e_so_a_frase_certa_a_devolve() {
        let chave_do_banco = ChaveBanco::de_bytes([0x5A; 32]);
        let mut sal = [0u8; BYTES_SAL];
        let mut sorteio = sorteio_fixo(9);
        sorteio(&mut sal).unwrap();
        let da_frase = derivar(&Senha::de(FRASE), &sal, CUSTO_DE_TESTE).unwrap();
        let original = conteudo(BLOCO + 77);
        let mut arquivo = Vec::new();
        cifrar(
            &mut &original[..],
            &mut arquivo,
            &da_frase,
            &sal,
            CUSTO_DE_TESTE,
            Conteudo::SqlCipher(&chave_do_banco),
            &mut sorteio,
        )
        .unwrap();
        assert_eq!(arquivo[9], 1);

        let mut leitor = &arquivo[..];
        let cabecalho = ler_cabecalho(&mut leitor).unwrap();
        assert!(cabecalho.conteudo_cifrado());
        let mut saida = Vec::new();
        let devolvida = decifrar(&cabecalho, &mut leitor, &mut saida, &da_frase).unwrap();
        assert_eq!(saida, original);
        assert_eq!(devolvida.as_ref().map(ChaveBanco::bytes), Some(chave_do_banco.bytes()));

        // Frase errada: nada de chave. Conteúdo aberto: nenhuma chave de banco.
        let errada = derivar(&Senha::de("frase errada ficticia"), &sal, CUSTO_DE_TESTE).unwrap();
        let mut leitor = &arquivo[..];
        let cabecalho = ler_cabecalho(&mut leitor).unwrap();
        assert_eq!(
            decifrar(&cabecalho, &mut leitor, &mut Vec::new(), &errada).err().map(|e| e.codigo),
            Some("BACKUP_CORROMPIDO")
        );
        let aberto = cifrar_tudo(&original, FRASE, &mut sorteio_fixo(3));
        let mut leitor = &aberto[..];
        let cabecalho = ler_cabecalho(&mut leitor).unwrap();
        let da_frase = derivar(&Senha::de(FRASE), cabecalho.sal(), cabecalho.custo).unwrap();
        assert!(decifrar(&cabecalho, &mut leitor, &mut Vec::new(), &da_frase).unwrap().is_none());
    }

    #[test]
    fn trocar_o_tipo_de_conteudo_no_cabecalho_reprova_a_abertura() {
        let mut arquivo = cifrar_tudo(&conteudo(300), FRASE, &mut sorteio_fixo(4));
        arquivo[9] = 1; // faria o leitor tratar o conteúdo aberto como banco cifrado
        assert_eq!(decifrar_tudo(&arquivo, FRASE), Err("BACKUP_CORROMPIDO"));
    }
}
