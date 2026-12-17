//! CLI `confluo`. Sortie standard réservée aux résultats ; logs sur stderr
//! (redactés).
#![allow(clippy::print_stdout, clippy::print_stderr)]

use std::io::{IsTerminal, Read, Write};
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::sync::Arc;

use anyhow::{Context, Result, bail};
use clap::{Parser, Subcommand, ValueEnum};
use confluo_core::redact::RedactingMakeWriter;
use confluo_core::{ChatChunk, ChatRequest, Message, ModelRef, Secret};
use confluo_providers::{ProviderConfig, ProviderKind, build_provider};
use confluo_server::{RequestLog, RequestSink, ServerConfig};
use confluo_store::{
    KeyringSecretStore, RequestRecord, SERVER_TOKEN_ACCOUNT, SecretStore, Store, build_router,
    db_path, default_data_dir, provider_account,
};
use futures::StreamExt;

mod mcp;

#[derive(Parser, Debug)]
#[command(
    name = "confluo",
    version,
    about = "Confluo : toutes vos sources d'IA, une seule API locale"
)]
struct Cli {
    /// Dossier de données (sinon CONFLUO_DATA_DIR ou le dossier applicatif).
    #[arg(long, global = true)]
    data_dir: Option<std::path::PathBuf>,
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand, Debug)]
enum Command {
    /// Démarre le serveur local compatible OpenAI.
    Serve {
        #[arg(long)]
        port: Option<u16>,
        /// Adresse d'écoute (127.0.0.1 par défaut ; autre adresse = token requis).
        #[arg(long)]
        bind: Option<IpAddr>,
    },
    /// Liste les modèles de toutes les sources (`source/modèle`).
    Models,
    /// Envoie un message et affiche la réponse en streaming.
    Chat {
        /// Modèle (`source/modèle`, alias ou nom local).
        model: String,
        /// Message (lu sur l'entrée standard si absent).
        prompt: Vec<String>,
        #[arg(long)]
        system: Option<String>,
        /// Affiche aussi le raisonnement (stderr).
        #[arg(long)]
        thinking: bool,
    },
    /// Gère les providers.
    #[command(subcommand)]
    Providers(ProvidersCmd),
    /// Gère les alias (`fast`, `smart`…).
    #[command(subcommand)]
    Alias(AliasCmd),
    /// Token du serveur local.
    #[command(subcommand)]
    Token(TokenCmd),
    /// Expose Confluo comme serveur MCP stdio (pour Claude Desktop, IDE, autres agents).
    Mcp,
}

#[derive(Subcommand, Debug)]
enum ProvidersCmd {
    List,
    Add {
        #[arg(long)]
        id: String,
        #[arg(long, value_enum)]
        kind: KindArg,
        #[arg(long)]
        name: Option<String>,
        #[arg(long)]
        base_url: Option<String>,
        /// Serveur local (pour openai-compatible : LM Studio, llama.cpp…).
        #[arg(long)]
        local: bool,
        /// Lit la clé API sur l'entrée standard (jamais en argument).
        #[arg(long)]
        api_key_stdin: bool,
    },
    Remove {
        id: String,
    },
    Test {
        id: String,
    },
}

#[derive(Subcommand, Debug)]
enum AliasCmd {
    List,
    /// `confluo alias set smart anthropic/claude-sonnet-4-5 ollama/llama3.1`
    Set {
        name: String,
        targets: Vec<String>,
    },
    Rm {
        name: String,
    },
}

#[derive(Subcommand, Debug)]
enum TokenCmd {
    Status,
    /// Génère un nouveau token (affiché une seule fois).
    Regenerate,
    Delete,
}

#[derive(ValueEnum, Clone, Copy, Debug)]
enum KindArg {
    Openai,
    Anthropic,
    Ollama,
    OpenaiCompatible,
}

impl From<KindArg> for ProviderKind {
    fn from(k: KindArg) -> Self {
        match k {
            KindArg::Openai => ProviderKind::OpenAi,
            KindArg::Anthropic => ProviderKind::Anthropic,
            KindArg::Ollama => ProviderKind::Ollama,
            KindArg::OpenaiCompatible => ProviderKind::OpenAiCompatible,
        }
    }
}

fn init_logging() {
    let filter = tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| {
        tracing_subscriber::EnvFilter::new("warn,confluo=info,confluo_server=info")
    });
    let _ = tracing_subscriber::fmt()
        .with_env_filter(filter)
        .with_writer(RedactingMakeWriter::new(std::io::stderr))
        .with_target(false)
        .try_init();
}

/// Token aléatoire (2 × UUID v4 = 244 bits d'aléa).
fn new_token() -> String {
    format!(
        "cfl_{}{}",
        uuid::Uuid::new_v4().simple(),
        uuid::Uuid::new_v4().simple()
    )
}

fn read_stdin_line(what: &str) -> Result<String> {
    if std::io::stdin().is_terminal() {
        eprint!("{what} : ");
        let _ = std::io::stderr().flush();
    }
    let mut s = String::new();
    std::io::stdin()
        .read_line(&mut s)
        .context("lecture de l'entrée standard")?;
    Ok(s.trim().to_string())
}

/// Journalise les requêtes du serveur dans la base (asynchrone, sans bloquer).
struct StoreSink(Store);

impl RequestSink for StoreSink {
    fn record(&self, log: RequestLog) {
        let store = self.0.clone();
        tokio::spawn(async move {
            let rec = RequestRecord {
                id: uuid::Uuid::now_v7().to_string(),
                ts: confluo_store::db::now(),
                source: log.source,
                model: log.model,
                input_tokens: log.input_tokens,
                output_tokens: log.output_tokens,
                latency_ms: Some(log.latency_ms),
                status: log.status,
                error_redacted: log.error,
                client: log.client,
            };
            if let Err(e) = store.log_request(&rec).await {
                tracing::warn!(error = %e, "journal des requêtes indisponible");
            }
        });
    }
}

#[tokio::main]
async fn main() -> Result<()> {
    init_logging();
    let cli = Cli::parse();
    let data_dir = cli.data_dir.clone().unwrap_or_else(default_data_dir);
    let store = Store::open(&db_path(&data_dir))
        .await
        .with_context(|| format!("ouverture de la base dans {}", data_dir.display()))?;
    let secrets = KeyringSecretStore;

    match cli.command {
        Command::Serve { port, bind } => serve(store, &secrets, port, bind).await,
        Command::Models => models(&store, &secrets).await,
        Command::Chat {
            model,
            prompt,
            system,
            thinking,
        } => chat(&store, &secrets, model, prompt, system, thinking).await,
        Command::Providers(cmd) => providers(&store, &secrets, cmd).await,
        Command::Alias(cmd) => alias(&store, cmd).await,
        Command::Token(cmd) => token(&secrets, cmd).await,
        Command::Mcp => mcp::serve(store, &secrets).await,
    }
}

async fn serve(
    store: Store,
    secrets: &dyn SecretStore,
    port: Option<u16>,
    bind: Option<IpAddr>,
) -> Result<()> {
    let settings = store.get_settings().await?;
    let router = build_router(&store, secrets).await?;
    let token: Option<Secret> =
        if settings.server.require_token || bind.is_some_and(|b| !b.is_loopback()) {
            let t = secrets.get(SERVER_TOKEN_ACCOUNT).await?;
            if t.is_none() {
                bail!("token requis mais absent : lancez `confluo token regenerate`");
            }
            t
        } else {
            None
        };
    let cfg = ServerConfig {
        bind: SocketAddr::new(
            bind.unwrap_or(IpAddr::V4(Ipv4Addr::LOCALHOST)),
            port.unwrap_or(settings.server.port),
        ),
        token,
        cors_origins: settings.server.cors_origins.clone(),
        log_prompts: settings.server.log_prompts,
        ..Default::default()
    };
    let handle = confluo_server::serve(cfg, router.clone(), Arc::new(StoreSink(store))).await?;
    println!("Confluo écoute sur {}", handle.base_url());
    println!(
        "  Clients OpenAI : base_url = {}  (modèles : `confluo models`)",
        handle.base_url()
    );
    if router.local_only() {
        println!("  Mode confidentialité actif : sources locales uniquement.");
    }
    tokio::signal::ctrl_c().await.context("attente de Ctrl+C")?;
    println!("Arrêt…");
    handle.shutdown().await;
    Ok(())
}

async fn models(store: &Store, secrets: &dyn SecretStore) -> Result<()> {
    let router = build_router(store, secrets).await?;
    let models = router.list_models().await;
    if models.is_empty() {
        println!(
            "Aucun modèle disponible. Ajoutez un provider (`confluo providers add …`) ou démarrez Ollama."
        );
    }
    for m in models {
        let c = m.info.capabilities;
        let badges: Vec<&str> = [
            (c.vision, "vision"),
            (c.tools, "outils"),
            (c.reasoning, "raisonnement"),
        ]
        .into_iter()
        .filter_map(|(on, b)| on.then_some(b))
        .collect();
        let kind = if m.kind.is_local() { "local" } else { "cloud" };
        println!(
            "{:<55} {:<6} {}",
            m.reference.to_string(),
            kind,
            badges.join(", ")
        );
    }
    for (name, targets) in router.aliases() {
        let t: Vec<String> = targets.iter().map(ToString::to_string).collect();
        println!("{name:<55} alias  → {}", t.join(" → "));
    }
    Ok(())
}

async fn chat(
    store: &Store,
    secrets: &dyn SecretStore,
    model: String,
    prompt: Vec<String>,
    system: Option<String>,
    thinking: bool,
) -> Result<()> {
    let text = if prompt.is_empty() {
        let mut s = String::new();
        std::io::stdin()
            .read_to_string(&mut s)
            .context("lecture de l'entrée standard")?;
        s
    } else {
        prompt.join(" ")
    };
    if text.trim().is_empty() {
        bail!("message vide");
    }
    let router = build_router(store, secrets).await?;
    let req = ChatRequest {
        model,
        system,
        messages: vec![Message::user(text)],
        ..Default::default()
    };
    let (mref, mut stream) = router.chat_stream(req).await?;
    eprintln!("[{mref}]");
    let mut out = std::io::stdout();
    while let Some(item) = stream.next().await {
        match item? {
            ChatChunk::TextDelta { text } => {
                out.write_all(text.as_bytes())?;
                out.flush()?;
            }
            ChatChunk::ThinkingDelta { text } if thinking => eprint!("{text}"),
            ChatChunk::Usage { usage } => eprintln!(
                "\n[tokens : {} entrée, {} sortie]",
                usage.input_tokens, usage.output_tokens
            ),
            _ => {}
        }
    }
    println!();
    Ok(())
}

async fn providers(store: &Store, secrets: &dyn SecretStore, cmd: ProvidersCmd) -> Result<()> {
    match cmd {
        ProvidersCmd::List => {
            for p in store.list_providers().await? {
                let key = secrets
                    .get(&provider_account(&p.id))
                    .await
                    .ok()
                    .flatten()
                    .is_some();
                println!(
                    "{:<16} {:<18} {:<8} clé:{:<4} {}",
                    p.id,
                    format!("{:?}", p.kind),
                    if p.enabled { "actif" } else { "inactif" },
                    if key { "oui" } else { "non" },
                    p.effective_base_url().unwrap_or_default()
                );
            }
        }
        ProvidersCmd::Add {
            id,
            kind,
            name,
            base_url,
            local,
            api_key_stdin,
        } => {
            let kind: ProviderKind = kind.into();
            let cfg = ProviderConfig {
                display_name: name.unwrap_or_else(|| id.clone()),
                id,
                kind,
                base_url,
                headers: Default::default(),
                enabled: true,
                local: local || kind == ProviderKind::Ollama,
                models: Vec::new(),
            };
            cfg.validate()?;
            if api_key_stdin {
                let key = read_stdin_line("Clé API")?;
                if key.is_empty() {
                    bail!("clé vide");
                }
                secrets.set(&provider_account(&cfg.id), &key).await?;
            } else if kind.needs_api_key() {
                eprintln!("Attention : ce provider exige une clé. Relancez avec --api-key-stdin.");
            }
            store.save_provider(&cfg).await?;
            println!("Provider « {} » enregistré.", cfg.id);
        }
        ProvidersCmd::Remove { id } => {
            store.delete_provider(&id).await?;
            secrets.delete(&provider_account(&id)).await?;
            println!("Provider « {id} » supprimé (clé effacée du trousseau).");
        }
        ProvidersCmd::Test { id } => {
            let cfg = store.get_provider(&id).await?;
            let key = secrets.get(&provider_account(&id)).await?;
            let p = build_provider(&cfg, key)?;
            match p.list_models().await {
                Ok(m) => println!("OK : {} modèle(s) disponible(s) chez « {id} ».", m.len()),
                Err(e) => bail!("échec : {e}"),
            }
        }
    }
    Ok(())
}

async fn alias(store: &Store, cmd: AliasCmd) -> Result<()> {
    match cmd {
        AliasCmd::List => {
            for (name, targets) in store.list_aliases().await? {
                let t: Vec<String> = targets.iter().map(ToString::to_string).collect();
                println!("{name:<16} → {}", t.join(" → "));
            }
        }
        AliasCmd::Set { name, targets } => {
            let refs = targets
                .iter()
                .map(|t| {
                    t.parse::<ModelRef>()
                        .map_err(|e| anyhow::anyhow!("{t} : {e}"))
                })
                .collect::<Result<Vec<_>>>()?;
            store.set_alias(&name, &refs).await?;
            println!("Alias « {name} » enregistré.");
        }
        AliasCmd::Rm { name } => {
            store.delete_alias(&name).await?;
            println!("Alias « {name} » supprimé.");
        }
    }
    Ok(())
}

async fn token(secrets: &dyn SecretStore, cmd: TokenCmd) -> Result<()> {
    match cmd {
        TokenCmd::Status => {
            let has = secrets.get(SERVER_TOKEN_ACCOUNT).await?.is_some();
            println!(
                "Token du serveur : {}",
                if has { "configuré" } else { "absent" }
            );
        }
        TokenCmd::Regenerate => {
            let t = new_token();
            secrets.set(SERVER_TOKEN_ACCOUNT, &t).await?;
            println!("{t}");
            eprintln!("Token enregistré dans le trousseau. Il ne sera plus affiché.");
        }
        TokenCmd::Delete => {
            secrets.delete(SERVER_TOKEN_ACCOUNT).await?;
            println!("Token supprimé.");
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use clap::CommandFactory;

    #[test]
    fn cli_definition_is_valid() {
        Cli::command().debug_assert();
    }

    #[test]
    fn parses_commands() {
        let c = Cli::try_parse_from(["confluo", "chat", "ollama/llama3.1", "bonjour", "toi"])
            .expect("parse");
        assert!(
            matches!(c.command, Command::Chat { ref model, ref prompt, .. } if model == "ollama/llama3.1" && prompt.len() == 2)
        );
        let c = Cli::try_parse_from([
            "confluo",
            "providers",
            "add",
            "--id",
            "groq",
            "--kind",
            "openai-compatible",
            "--base-url",
            "https://api.groq.com/openai/v1",
        ])
        .expect("parse");
        assert!(matches!(
            c.command,
            Command::Providers(ProvidersCmd::Add {
                kind: KindArg::OpenaiCompatible,
                ..
            })
        ));
        assert!(Cli::try_parse_from(["confluo", "serve", "--port", "abc"]).is_err());
        assert!(new_token().len() > 60);
    }
}
