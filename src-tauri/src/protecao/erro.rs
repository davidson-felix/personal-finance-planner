//! Erro tipado da Proteção: todo comando do módulo devolve `{ codigo, mensagem }` (P6 §5, P10 item 1).
//! A mensagem é pronta para a tela e nunca carrega texto cru de `sqlx`/`io`, que podia levar caminho.

use serde::Serialize;

/// Os 13 códigos do P6 §5 mais os 3 do-R8.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Codigo {
    PinObrigatorio,
    PinIncorreto,
    PinNaoConfigurado,
    FraseSenhaCurta,
    SemBackupRecente,
    BackupCorrompido,
    ChaveCofreFalhou,
    MigracaoBancoFalhou,
    IntegridadeFalhou,
    PastaSincronizadaAlerta,
    ResumoCamposProibidos,
    CapturaDisplayFalhou,
    UriEsquemaInvalido,
    ErroInterno,
    OperacaoEmAndamento,
    ArgumentoInvalido,
}

impl Codigo {
    #[cfg(test)]
    pub const TODOS: [Codigo; 16] = [
        Codigo::PinObrigatorio,
        Codigo::PinIncorreto,
        Codigo::PinNaoConfigurado,
        Codigo::FraseSenhaCurta,
        Codigo::SemBackupRecente,
        Codigo::BackupCorrompido,
        Codigo::ChaveCofreFalhou,
        Codigo::MigracaoBancoFalhou,
        Codigo::IntegridadeFalhou,
        Codigo::PastaSincronizadaAlerta,
        Codigo::ResumoCamposProibidos,
        Codigo::CapturaDisplayFalhou,
        Codigo::UriEsquemaInvalido,
        Codigo::ErroInterno,
        Codigo::OperacaoEmAndamento,
        Codigo::ArgumentoInvalido,
    ];

    /// O texto que o front compara (`erro.codigo === "PIN_INCORRETO"`).
    pub fn texto(self) -> &'static str {
        match self {
            Codigo::PinObrigatorio => "PIN_OBRIGATORIO",
            Codigo::PinIncorreto => "PIN_INCORRETO",
            Codigo::PinNaoConfigurado => "PIN_NAO_CONFIGURADO",
            Codigo::FraseSenhaCurta => "FRASE_SENHA_CURTA",
            Codigo::SemBackupRecente => "SEM_BACKUP_RECENTE",
            Codigo::BackupCorrompido => "BACKUP_CORROMPIDO",
            Codigo::ChaveCofreFalhou => "CHAVE_COFRE_FALHOU",
            Codigo::MigracaoBancoFalhou => "MIGRACAO_BANCO_FALHOU",
            Codigo::IntegridadeFalhou => "INTEGRIDADE_FALHOU",
            Codigo::PastaSincronizadaAlerta => "PASTA_SINCRONIZADA_ALERTA",
            Codigo::ResumoCamposProibidos => "RESUMO_CAMPOS_PROIBIDOS",
            Codigo::CapturaDisplayFalhou => "CAPTURA_DISPLAY_FALHOU",
            Codigo::UriEsquemaInvalido => "URI_ESQUEMA_INVALIDO",
            Codigo::ErroInterno => "ERRO_INTERNO",
            Codigo::OperacaoEmAndamento => "OPERACAO_EM_ANDAMENTO",
            Codigo::ArgumentoInvalido => "ARGUMENTO_INVALIDO",
        }
    }

    fn mensagem(self) -> &'static str {
        match self {
            Codigo::PinObrigatorio => "Digite o PIN para desligar esta proteção.",
            Codigo::PinIncorreto => "PIN incorreto. Digite de novo.",
            Codigo::PinNaoConfigurado => "Defina um PIN em Bloqueio para mudar a proteção.",
            Codigo::FraseSenhaCurta => "A frase precisa ter 12 caracteres ou mais. Guarde-a no Bitwarden.",
            Codigo::SemBackupRecente => "Teste um backup cifrado antes. O teste vale por 7 dias.",
            Codigo::BackupCorrompido => "Não foi possível abrir o backup. A frase está errada ou o arquivo está danificado.",
            Codigo::ChaveCofreFalhou => "O Windows não liberou a chave do banco. Abra o Gerenciador de Credenciais e tente de novo.",
            Codigo::MigracaoBancoFalhou => "O banco não foi alterado. Libere espaço no disco e tente de novo.",
            Codigo::IntegridadeFalhou => "O banco tem erros. Restaure o último backup válido em Backup antes de cifrar.",
            Codigo::PastaSincronizadaAlerta => "O banco ou os backups estão numa pasta sincronizada. Mova a pasta para fora da nuvem.",
            Codigo::ResumoCamposProibidos => "O resumo só pode ter totais. Nada foi gravado; relate o problema em Sobre.",
            Codigo::CapturaDisplayFalhou => "O Windows recusou o bloqueio de captura. A camada continua desligada.",
            Codigo::UriEsquemaInvalido => "Não foi possível abrir a configuração do Windows. Abra Configurações > Privacidade e segurança > Criptografia de dispositivo.",
            Codigo::ErroInterno => "Algo falhou e nada foi alterado. Tente de novo; se repetir, relate em Sobre.",
            Codigo::OperacaoEmAndamento => "Já está em andamento. Aguarde terminar.",
            Codigo::ArgumentoInvalido => "Esse valor não é aceito. Revise o campo e tente de novo.",
        }
    }
}

/// Serializa como `{ codigo, mensagem }`, o formato que `invokeProtecao` espera.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ProtecaoErro {
    pub codigo: &'static str,
    pub mensagem: String,
}

impl ProtecaoErro {
    pub fn novo(codigo: Codigo) -> Self {
        Self { codigo: codigo.texto(), mensagem: codigo.mensagem().to_owned() }
    }
}

impl From<Codigo> for ProtecaoErro {
    fn from(codigo: Codigo) -> Self {
        Self::novo(codigo)
    }
}

// O detalhe vai para o log só como tipo da falha: o texto do `sqlx`/`io` pode trazer caminho do usuário.
impl From<sqlx::Error> for ProtecaoErro {
    fn from(_: sqlx::Error) -> Self {
        tracing::warn!(origem = "sqlx", "falha interna na Proteção");
        Self::novo(Codigo::ErroInterno)
    }
}

impl From<std::io::Error> for ProtecaoErro {
    fn from(erro: std::io::Error) -> Self {
        tracing::warn!(origem = "io", tipo = ?erro.kind(), "falha interna na Proteção");
        Self::novo(Codigo::ErroInterno)
    }
}

impl From<tokio::task::JoinError> for ProtecaoErro {
    fn from(erro: tokio::task::JoinError) -> Self {
        tracing::warn!(origem = "join", panico = erro.is_panic(), "falha interna na Proteção");
        Self::novo(Codigo::ErroInterno)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::contrato_teste::assert_contrato;

    #[test]
    fn mensagem_nao_leva_valor_cpf_nem_caminho() {
        for codigo in Codigo::TODOS {
            let texto = codigo.mensagem();
            let digitos_seguidos = texto.chars().fold((0, 0), |(atual, maior), c| {
                let atual = if c.is_ascii_digit() { atual + 1 } else { 0 };
                (atual, maior.max(atual))
            });
            assert!(!texto.contains("R$") && !texto.contains('\\'), "{}: valor ou caminho", codigo.texto());
            assert!(!texto.contains(":/") && !texto.contains(":\\"), "{}: caminho", codigo.texto());
            assert!(digitos_seguidos.1 < 6, "{}: sequência de dígitos parece CPF ou valor", codigo.texto());
        }
    }

    #[test]
    fn sao_16_codigos_unicos_em_maiusculas_com_mensagem_pronta() {
        let mut textos: Vec<&str> = Codigo::TODOS.iter().map(|c| c.texto()).collect();
        textos.sort_unstable();
        textos.dedup();
        assert_eq!(textos.len(), 16);
        for codigo in Codigo::TODOS {
            assert!(codigo.texto().chars().all(|c| c.is_ascii_uppercase() || c == '_'), "{}", codigo.texto());
            assert!(codigo.mensagem().ends_with('.'), "{}: mensagem pronta para a tela", codigo.texto());
        }
    }

    #[test]
    fn contrato_json_do_erro() {
        assert_contrato(&ProtecaoErro::novo(Codigo::PinIncorreto), &["codigo", "mensagem"]);
    }

    #[test]
    fn erro_interno_nao_vaza_texto_do_sqlx() {
        let sqlx = ProtecaoErro::from(sqlx::Error::Protocol(r"falhou em C:\Users\Teste\planejador.db".into()));
        let io = ProtecaoErro::from(std::io::Error::other(r"sem acesso a C:\Users\Teste\Backups"));

        for erro in [sqlx, io] {
            assert_eq!(erro.codigo, "ERRO_INTERNO");
            assert_eq!(erro, ProtecaoErro::novo(Codigo::ErroInterno));
            assert!(!erro.mensagem.contains("Teste"), "a mensagem não pode levar caminho: {}", erro.mensagem);
        }
    }

    #[tokio::test]
    async fn falha_de_tarefa_vira_erro_interno() {
        let junta = tokio::task::spawn_blocking(|| -> u8 { panic!("falha de teste na tarefa") }).await;
        let erro = ProtecaoErro::from(junta.unwrap_err());
        assert_eq!(erro.codigo, "ERRO_INTERNO");
    }
}
