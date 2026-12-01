//! Runs the PostgreSQL migration engine for the proxy. Python hands over a connector whose sessions run statements
//! on its own database connections, and the engine drives them on a runtime that lives only for the call, so the
//! proxy can still fork its workers after migrating at startup.

use std::{future::Future, path::PathBuf, sync::Arc, time::Duration};

use litellm_db_migrate::{
    Connector, DbError, Error, PrismaFolder, Resolution, Row, Session, Target, WriterRoute,
};
use litellm_error::Report;
use litellm_host_python::{PythonContext, attach_blocking, release_gil, run_isolated};
use pyo3::{
    create_exception,
    exceptions::{PyOSError, PyRuntimeError, PyValueError},
    prelude::*,
};

create_exception!(
    _native,
    RustMigrationError,
    PyRuntimeError,
    "A migration did not complete. Args are (kind, message, migration, sqlstate, started_at, logs), the last four None \
     unless the kind carries them."
);

/// The failure classes Python handles differently.
#[derive(Clone, Copy, Debug, PartialEq, Eq, strum::IntoStaticStr)]
enum Kind {
    #[strum(serialize = "connection")]
    Connection,
    #[strum(serialize = "missing_database")]
    MissingDatabase,
    #[strum(serialize = "timeout")]
    Timeout,
    #[strum(serialize = "writer_route")]
    WriterRoute,
    #[strum(serialize = "existing_schema")]
    ExistingSchema,
    #[strum(serialize = "unrecognized_checksum")]
    UnrecognizedChecksum,
    #[strum(serialize = "unfinished")]
    Unfinished,
    #[strum(serialize = "migration_failed")]
    MigrationFailed,
    #[strum(serialize = "history")]
    History,
}

/// Facts Python reads from a failure: the migration, its SQLSTATE, and the start time and logs of an unfinished attempt.
type Facts = (
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
);

/// The one mapping of an engine failure to the exception Python sees.
fn migration_failure(error: Error) -> PyErr {
    let message = Report::new(&error).to_string();
    let none = || (None, None, None, None);
    let (kind, facts): (Kind, Facts) = match error {
        Error::InvalidName { .. } | Error::UnknownMigration { .. } => {
            return PyValueError::new_err(message);
        }
        Error::Read { .. } | Error::MissingScript { .. } | Error::NotUtf8 { .. } => {
            return PyOSError::new_err(message);
        }
        Error::Connection(_) => (Kind::Connection, none()),
        Error::MissingDatabase(_) => (Kind::MissingDatabase, none()),
        Error::Timeout | Error::LockTimeout { .. } => (Kind::Timeout, none()),
        Error::TargetMismatch | Error::UnpinnedSchema { .. } => (Kind::WriterRoute, none()),
        Error::ExistingSchema { .. } => (Kind::ExistingSchema, none()),
        Error::UnrecognizedChecksum { name, .. } => {
            (Kind::UnrecognizedChecksum, (Some(name), None, None, None))
        }
        Error::Unfinished {
            name,
            started_at,
            logs,
        } => (
            Kind::Unfinished,
            (Some(name), None, Some(started_at), Some(logs)),
        ),
        Error::MigrationFailed { name, source } => (
            Kind::MigrationFailed,
            (
                Some(name),
                source.sqlstate.map(|state| state.to_string()),
                None,
                None,
            ),
        ),
        Error::MissingIndex { .. } | Error::Ledger(_) | Error::Query(_) => (Kind::History, none()),
    };
    let kind: &'static str = kind.into();
    let (migration, sqlstate, started_at, logs) = facts;
    RustMigrationError::new_err((kind, message, migration, sqlstate, started_at, logs))
}

/// Why a migration call was refused before it started.
#[derive(Debug, thiserror::Error)]
enum Refused {
    #[error("migration timeouts must be finite and not negative")]
    Duration(#[source] std::time::TryFromFloatSecsError),
    #[error("migrations cannot run from inside a Tokio runtime")]
    InsideTokio,
    #[error("could not start the migration runtime")]
    Runtime(#[source] std::io::Error),
}

impl From<Refused> for PyErr {
    fn from(refused: Refused) -> Self {
        let message = Report::new(&refused).to_string();
        match refused {
            Refused::Duration(_) => PyValueError::new_err(message),
            Refused::InsideTokio | Refused::Runtime(_) => PyRuntimeError::new_err(message),
        }
    }
}

fn seconds(value: f64) -> Result<Duration, Refused> {
    Duration::try_from_secs_f64(value).map_err(Refused::Duration)
}

/// A Python exception raised by a session, as the engine reads it: psycopg errors carry `sqlstate`.
fn db_error(py: Python<'_>, error: &PyErr) -> DbError {
    let value = error.value(py);
    let sqlstate = value
        .getattr("sqlstate")
        .and_then(|state| state.extract::<Option<String>>())
        .ok()
        .flatten()
        .and_then(|code| code.parse().ok());
    DbError {
        sqlstate,
        message: value.str().map(|text| text.to_string()).unwrap_or_default(),
    }
}

/// Runs one blocking Python call on the runtime's blocking pool, so the engine's deadline can abandon it.
async fn call<T, F>(context: &PythonContext, f: F) -> Result<T, DbError>
where
    T: Send + 'static,
    F: for<'py> FnOnce(Python<'py>) -> PyResult<T> + Send + Sync + 'static,
{
    attach_blocking(context.clone(), move |py| {
        f(py).map_err(|error| db_error(py, &error))
    })
    .await
    .map_err(|error| Python::attach(|py| db_error(py, &error)))?
}

/// The Python connector, with `coordinator()` and `writer(application_name, search_path)`.
struct PyConnector {
    connector: Arc<Py<PyAny>>,
    context: PythonContext,
}

impl PyConnector {
    async fn open<F>(&self, open: F) -> Result<PySession, DbError>
    where
        F: for<'py> FnOnce(&Bound<'py, PyAny>) -> PyResult<Bound<'py, PyAny>>
            + Send
            + Sync
            + 'static,
    {
        let connector = Arc::clone(&self.connector);
        let session = call(&self.context, move |py| {
            open(connector.bind(py)).map(Bound::unbind)
        })
        .await?;
        Ok(PySession {
            session: Arc::new(session),
            context: self.context.clone(),
        })
    }
}

impl Connector for PyConnector {
    type Session = PySession;

    async fn coordinator(&self) -> Result<PySession, DbError> {
        self.open(|connector| connector.call_method0("coordinator"))
            .await
    }

    async fn writer(&self, route: &WriterRoute) -> Result<PySession, DbError> {
        let route = (route.application_name.clone(), route.search_path.clone());
        self.open(move |connector| connector.call_method1("writer", route))
            .await
    }
}

/// A Python session with `query(sql, params)`, `batch(sql)`, `prepare(sql)` and `close()`.
struct PySession {
    session: Arc<Py<PyAny>>,
    context: PythonContext,
}

impl Session for PySession {
    async fn query(&mut self, sql: &str, params: &[Option<&str>]) -> Result<Vec<Row>, DbError> {
        let session = Arc::clone(&self.session);
        let args = (
            sql.to_owned(),
            params
                .iter()
                .map(|param| param.map(str::to_owned))
                .collect::<Vec<_>>(),
        );
        call(&self.context, move |py| {
            session.bind(py).call_method1("query", args)?.extract()
        })
        .await
    }

    async fn batch(&mut self, sql: &str) -> Result<(), DbError> {
        self.run("batch", sql).await
    }

    async fn prepare(&mut self, sql: &str) -> Result<(), DbError> {
        self.run("prepare", sql).await
    }
}

impl PySession {
    async fn run(&self, method: &'static str, sql: &str) -> Result<(), DbError> {
        let session = Arc::clone(&self.session);
        let sql = sql.to_owned();
        call(&self.context, move |py| {
            session.bind(py).call_method1(method, (sql,)).map(drop)
        })
        .await
    }
}

/// Closing ends the session's open transaction, so a failed deploy releases the migration lock at once. The Python
/// session waits for a statement still running on it, which the engine has already asked PostgreSQL to cancel.
impl Drop for PySession {
    fn drop(&mut self) {
        Python::attach(|py| {
            if let Err(error) = self.session.bind(py).call_method0("close") {
                error.write_unraisable(py, Some(self.session.bind(py)));
            }
        });
    }
}

fn run<T, F>(py: Python<'_>, operation: F) -> PyResult<T>
where
    T: Send,
    F: Future<Output = Result<T, Error>> + Send,
{
    if tokio::runtime::Handle::try_current().is_ok() {
        return Err(Refused::InsideTokio.into());
    }
    release_gil(py, move || run_isolated(operation))
        .map_err(Refused::Runtime)?
        .map_err(migration_failure)
}

fn py_connector(py: Python<'_>, connector: Py<PyAny>) -> PyResult<PyConnector> {
    Ok(PyConnector {
        connector: Arc::new(connector),
        context: PythonContext::capture(py)?,
    })
}

/// Applies the migrations in `migrations_dir` that history does not record as finished, returning how many ran.
#[pyfunction]
pub(crate) fn migration_deploy(
    py: Python<'_>,
    connector: Py<PyAny>,
    schema: String,
    migrations_dir: PathBuf,
    timeout: f64,
    lock_timeout: f64,
) -> PyResult<usize> {
    let (timeout, lock_timeout) = (seconds(timeout)?, seconds(lock_timeout)?);
    let connector = py_connector(py, connector)?;
    run(py, async move {
        let target = Target {
            schema: &schema,
            lock_timeout,
        };
        litellm_db_migrate::deploy(&connector, &PrismaFolder(&migrations_dir), &target, timeout)
            .await
    })
}

/// Records an operator's resolution of an unfinished migration.
#[pyfunction]
#[pyo3(signature = (connector, schema, migrations_dir, name, applied, attempt, lock_timeout))]
#[expect(
    clippy::too_many_arguments,
    reason = "one Python keyword argument each"
)]
pub(crate) fn migration_resolve(
    py: Python<'_>,
    connector: Py<PyAny>,
    schema: String,
    migrations_dir: PathBuf,
    name: String,
    applied: bool,
    attempt: Option<String>,
    lock_timeout: f64,
) -> PyResult<()> {
    let lock_timeout = seconds(lock_timeout)?;
    let connector = py_connector(py, connector)?;
    let resolution = if applied {
        Resolution::Applied
    } else {
        Resolution::RolledBack
    };
    run(py, async move {
        let target = Target {
            schema: &schema,
            lock_timeout,
        };
        litellm_db_migrate::resolve(
            &connector,
            &PrismaFolder(&migrations_dir),
            &target,
            &name,
            resolution,
            attempt.as_deref(),
        )
        .await
    })
}

/// Whether the attempt of `name` that started at `started_at` completed or is now safe to retry.
#[pyfunction]
#[pyo3(signature = (connector, schema, migrations_dir, name, started_at, legacy, lock_timeout))]
#[expect(
    clippy::too_many_arguments,
    reason = "one Python keyword argument each"
)]
pub(crate) fn migration_recover(
    py: Python<'_>,
    connector: Py<PyAny>,
    schema: String,
    migrations_dir: PathBuf,
    name: String,
    started_at: Option<String>,
    legacy: bool,
    lock_timeout: f64,
) -> PyResult<bool> {
    let lock_timeout = seconds(lock_timeout)?;
    let connector = py_connector(py, connector)?;
    run(py, async move {
        let target = Target {
            schema: &schema,
            lock_timeout,
        };
        litellm_db_migrate::recover(
            &connector,
            &PrismaFolder(&migrations_dir),
            &target,
            &name,
            started_at.as_deref(),
            legacy,
        )
        .await
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use litellm_db_migrate::SqlState;
    use rstest::rstest;

    type Args = (
        String,
        String,
        Option<String>,
        Option<String>,
        Option<String>,
        Option<String>,
    );

    fn args(error: Error) -> Args {
        Python::initialize();
        Python::attach(|py| {
            let failure = migration_failure(error);
            assert!(failure.is_instance_of::<RustMigrationError>(py));
            failure
                .value(py)
                .getattr("args")
                .unwrap()
                .extract()
                .unwrap()
        })
    }

    #[rstest]
    fn a_failed_migration_carries_its_name_and_sqlstate() {
        let error = Error::MigrationFailed {
            name: "020_bad".into(),
            source: DbError {
                sqlstate: Some(SqlState::Other("42P01".into())),
                message: "relation \"missing\" does not exist".into(),
            },
        };
        let (kind, message, migration, sqlstate, started_at, logs) = args(error);
        assert_eq!(
            (kind.as_str(), migration, sqlstate, started_at, logs),
            (
                "migration_failed",
                Some("020_bad".into()),
                Some("42P01".into()),
                None,
                None
            )
        );
        assert_eq!(
            message,
            "migration 020_bad failed: relation \"missing\" does not exist"
        );
    }

    #[rstest]
    fn an_unfinished_attempt_carries_its_start_and_logs() {
        let error = Error::Unfinished {
            name: "020_b".into(),
            started_at: "2026-01-01 00:00:00.000000+00:00".into(),
            logs: "PostgreSQL rolled back the migration transaction.".into(),
        };
        let (kind, _, migration, sqlstate, started_at, logs) = args(error);
        assert_eq!(
            (kind.as_str(), migration, sqlstate, started_at, logs),
            (
                "unfinished",
                Some("020_b".into()),
                None,
                Some("2026-01-01 00:00:00.000000+00:00".into()),
                Some("PostgreSQL rolled back the migration transaction.".into())
            )
        );
    }

    #[rstest]
    #[case::connection(Error::Connection(DbError { sqlstate: None, message: "refused".into() }), "connection")]
    #[case::missing_database(Error::MissingDatabase(DbError { sqlstate: Some(SqlState::InvalidCatalogName), message: "no".into() }), "missing_database")]
    #[case::lock(Error::LockTimeout { waited: Duration::from_secs(1) }, "timeout")]
    #[case::unpinned(Error::UnpinnedSchema { schema: "tenant".into() }, "writer_route")]
    #[case::existing(Error::ExistingSchema { schema: "public".into() }, "existing_schema")]
    #[case::checksum(Error::UnrecognizedChecksum { name: "010_a".into(), recorded: "a".into(), actual: "b".into() }, "unrecognized_checksum")]
    fn classifies_each_failure_python_handles(#[case] error: Error, #[case] kind: &str) {
        assert_eq!(args(error).0, kind);
    }

    #[rstest]
    fn an_unknown_migration_is_the_callers_fault() {
        Python::initialize();
        Python::attach(|py| {
            let failure = migration_failure(Error::UnknownMigration {
                name: "030_absent".into(),
            });
            assert!(failure.is_instance_of::<PyValueError>(py));
        });
    }
}
