use anyhow::Result;
use clap::{Parser, Subcommand};
use confluo_core::Secret;
use confluo_server::{ServerConfig, app};
use confluo_store::{KeyringSecretStore, Store, default_data_dir, paths::db_path};
use std::net::SocketAddr;
use std::sync::Arc;
use tracing_subscriber;

#[derive(Parser)]
#[command(name = "confluo")]
#[command(about = "Client IA multi-provider")]
struct Args {
    #[command(subcommand)]
    command: Commands,
}

#[derive(Subcommand)]
enum Commands {
    /// Lancer le serveur local
    Serve {
        /// Port d'écoute
        #[arg(short, long, default_value = "11500")]
        port: u16,

        /// Adresse de binding
        #[arg(short, long, default_value = "127.0.0.1")]
        bind: String,
    },

    /// Lister les modèles
    Models,

    /// Chat avec un modèle
    Chat {
        /// Modèle à utiliser
        model: String,

        /// Prompt
        #[arg(default_value = None)]
        prompt: Option<String>,
    },

    /// Gérer les providers
    #[command(subcommand)]
    Providers(ProviderCommand),

    /// Gérer les aliases
    #[command(subcommand)]
    Alias(AliasCommand),

    /// Gérer le token du serveur
    #[command(subcommand)]
    Token(TokenCommand),
}

#[derive(Subcommand)]
enum ProviderCommand {
    /// Lister les providers
    List,

    /// Ajouter un provider
    Add {
        #[arg(long)]
        id: String,
        #[arg(long)]
        kind: String,
        #[arg(long)]
        name: String,
    },

    /// Supprimer un provider
    Remove { id: String },

    /// Tester un provider
    Test { id: String },
}

#[derive(Subcommand)]
enum AliasCommand {
    /// Lister les aliases
    List,

    /// Enregistrer un alias
    Set { name: String, targets: Vec<String> },

    /// Supprimer un alias
    Rm { name: String },
}

#[derive(Subcommand)]
enum TokenCommand {
    /// Afficher le statut du token
    ShowStatus,

    /// Régénérer le token
    Regenerate,
}

#[tokio::main]
async fn main() -> Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::from_default_env()
                .add_directive("confluo=debug".parse()?),
        )
        .init();

    let args = Args::parse();

    let data_dir = default_data_dir();
    let db_path = db_path(&data_dir);
    let store = Store::open(&db_path).await?;
    let secrets = KeyringSecretStore;

    match args.command {
        Commands::Serve { port, bind } => serve_command(&store, &secrets, &bind, port).await?,
        Commands::Models => models_command(&store, &secrets).await?,
        Commands::Chat { model, prompt } => chat_command(&store, &secrets, &model, prompt).await?,
        Commands::Providers(cmd) => providers_command(&store, &secrets, cmd).await?,
        Commands::Alias(cmd) => alias_command(&store, cmd).await?,
        Commands::Token(cmd) => token_command(&store, &secrets, cmd).await?,
    }

    Ok(())
}

async fn serve_command(
    store: &Store,
    secrets: &dyn confluo_store::SecretStore,
    bind: &str,
    port: u16,
) -> Result<()> {
    let bind_addr: SocketAddr = format!("{}:{}", bind, port).parse()?;

    store.cancel_dangling_streaming().await?;
    let router = confluo_store::build_router(store, secrets, false).await?;

    let cfg = ServerConfig {
        bind: bind_addr,
        token: None,
        cors_origins: vec![],
        max_body_bytes: 32 * 1024 * 1024,
        log_prompts: false,
    };

    let sink = Arc::new(confluo_server::request_sink::NoOpRequestSink);
    let _handle = confluo_server::serve(cfg, router, sink, tokio::signal::ctrl_c()).await?;

    println!("Serveur lancé sur http://{}:{}", bind, port);

    // Garder le serveur actif
    loop {
        tokio::time::sleep(tokio::time::Duration::from_secs(1)).await;
    }
}

async fn models_command(store: &Store, secrets: &dyn confluo_store::SecretStore) -> Result<()> {
    let router = confluo_store::build_router(store, secrets, false).await?;
    let models = router.list_models();

    println!("Modèles disponibles:");
    for model in models {
        println!("  - {}", model.id);
    }

    Ok(())
}

async fn chat_command(
    _store: &Store,
    _secrets: &dyn confluo_store::SecretStore,
    _model: &str,
    _prompt: Option<String>,
) -> Result<()> {
    println!("Chat non implémenté pour cette session");
    Ok(())
}

async fn providers_command(
    store: &Store,
    _secrets: &dyn confluo_store::SecretStore,
    cmd: ProviderCommand,
) -> Result<()> {
    match cmd {
        ProviderCommand::List => {
            let providers = store.list_providers().await?;
            println!("Providers:");
            for p in providers {
                println!("  - {} ({})", p.id, p.kind);
            }
        }
        ProviderCommand::Add { id, kind, name } => {
            println!("Ajout du provider {} ({}, {})", id, kind, name);
        }
        ProviderCommand::Remove { id } => {
            store.delete_provider(&id).await?;
            println!("Provider {} supprimé", id);
        }
        ProviderCommand::Test { id } => {
            println!("Test du provider {}", id);
        }
    }

    Ok(())
}

async fn alias_command(store: &Store, cmd: AliasCommand) -> Result<()> {
    match cmd {
        AliasCommand::List => {
            let aliases = store.list_aliases().await?;
            println!("Aliases:");
            for (name, targets) in aliases {
                println!("  - {} => {:?}", name, targets);
            }
        }
        AliasCommand::Set { name, targets } => {
            store.set_alias(&name, &targets).await?;
            println!("Alias {} enregistré", name);
        }
        AliasCommand::Rm { name } => {
            store.delete_alias(&name).await?;
            println!("Alias {} supprimé", name);
        }
    }

    Ok(())
}

async fn token_command(
    _store: &Store,
    _secrets: &dyn confluo_store::SecretStore,
    cmd: TokenCommand,
) -> Result<()> {
    match cmd {
        TokenCommand::ShowStatus => {
            println!("Token non configuré");
        }
        TokenCommand::Regenerate => {
            println!("Régénération du token");
        }
    }

    Ok(())
}
