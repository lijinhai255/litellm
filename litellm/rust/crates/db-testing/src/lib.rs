mod error;
mod migrate;
mod postgres;

pub use error::Error;
pub use migrate::{PgConnector, PgSession};
pub use postgres::{EmptyPostgres, MigratedPostgres};

pub const PRISMA_MIGRATIONS_DIR: &str = concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../../proxy-extras/litellm_proxy_extras/migrations"
);
