//! Runs the migration engine over SQLx connections, so test databases get the same schema and history a deploy
//! writes.

use litellm_db_migrate::{Connector, DbError, Row, Session, WriterRoute};
use litellm_error::Report;
use sqlx::{
    AssertSqlSafe, Connection, Executor, PgConnection, Row as _, SqlSafeStr,
    postgres::PgConnectOptions,
};

/// Connects to one PostgreSQL URL.
#[derive(Clone, Debug)]
pub struct PgConnector {
    options: PgConnectOptions,
}

impl PgConnector {
    pub fn new(url: &str) -> Result<Self, sqlx::Error> {
        Ok(Self {
            options: url.parse()?,
        })
    }
}

impl Connector for PgConnector {
    type Session = PgSession;

    async fn coordinator(&self) -> Result<PgSession, DbError> {
        connect(&self.options).await
    }

    async fn writer(&self, route: &WriterRoute) -> Result<PgSession, DbError> {
        let options = self
            .options
            .clone()
            .application_name(&route.application_name)
            .options([("search_path", route.search_path.as_str())]);
        connect(&options).await
    }
}

async fn connect(options: &PgConnectOptions) -> Result<PgSession, DbError> {
    PgConnection::connect_with(options)
        .await
        .map(PgSession)
        .map_err(db_error)
}

/// One SQLx connection running the engine's statements.
#[derive(Debug)]
pub struct PgSession(PgConnection);

impl Session for PgSession {
    async fn query(&mut self, sql: &str, params: &[Option<&str>]) -> Result<Vec<Row>, DbError> {
        #[expect(
            clippy::disallowed_methods,
            reason = "the migration engine owns this SQL and binds every value"
        )]
        let query = sqlx::query(AssertSqlSafe(sql));
        let rows = params
            .iter()
            .fold(query, |query, param| query.bind(*param))
            .fetch_all(&mut self.0)
            .await
            .map_err(db_error)?;
        rows.iter()
            .map(|row| (0..row.len()).map(|column| row.try_get(column)).collect())
            .collect::<Result<_, _>>()
            .map_err(db_error)
    }

    async fn batch(&mut self, sql: &str) -> Result<(), DbError> {
        #[expect(
            clippy::disallowed_methods,
            reason = "migration files and the engine's statements run as written"
        )]
        let batch = sqlx::raw_sql(AssertSqlSafe(sql));
        batch.execute(&mut self.0).await.map(drop).map_err(db_error)
    }

    async fn prepare(&mut self, sql: &str) -> Result<(), DbError> {
        (&mut self.0)
            .prepare(AssertSqlSafe(sql).into_sql_str())
            .await
            .map(drop)
            .map_err(db_error)
    }
}

fn db_error(error: sqlx::Error) -> DbError {
    match error.as_database_error() {
        Some(database) => DbError {
            sqlstate: database.code().and_then(|code| code.parse().ok()),
            message: database.message().to_owned(),
        },
        None => DbError {
            sqlstate: None,
            message: Report::new(&error).to_string(),
        },
    }
}
