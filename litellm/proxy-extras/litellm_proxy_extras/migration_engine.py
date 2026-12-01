"""Runs LiteLLM's Rust migration engine on psycopg connections. The engine owns every statement, the migration
history and the migration lock. This module only opens connections and runs what it is handed."""

from __future__ import annotations

import threading
from collections.abc import Iterator, Mapping
from contextlib import contextmanager
from pathlib import Path
from types import MappingProxyType
from typing import TYPE_CHECKING, Final, Literal

from pydantic import TypeAdapter

if TYPE_CHECKING:
    import psycopg

MigrationFailureKind = Literal[
    "connection",
    "missing_database",
    "timeout",
    "writer_route",
    "existing_schema",
    "unrecognized_checksum",
    "unfinished",
    "migration_failed",
    "history",
]
_FAILURE: Final = TypeAdapter(tuple[MigrationFailureKind, str, str | None, str | None, str | None, str | None])


class MigrationEngineError(RuntimeError):
    def __init__(
        self,
        kind: MigrationFailureKind,
        message: str,
        migration: str | None,
        sqlstate: str | None,
        started_at: str | None,
        logs: str | None,
    ) -> None:
        super().__init__(message)
        self.kind: Final = kind
        self.migration: Final = migration
        self.sqlstate: Final = sqlstate
        self.started_at: Final = started_at
        self.logs: Final = logs


class _ServerError(Exception):
    """A failure PostgreSQL reported outside psycopg's own error mapping, with the SQLSTATE the engine reads."""

    def __init__(self, sqlstate: str | None, message: str) -> None:
        super().__init__(message)
        self.sqlstate: Final = sqlstate


class _Session:
    """One autocommit connection. The lock lets `close` wait for a statement the engine abandoned at its deadline."""

    def __init__(self, connection: psycopg.Connection[tuple[str | None, ...]]) -> None:
        self._connection: Final = connection
        self._lock: Final = threading.Lock()

    def query(self, sql: str, params: list[str | None]) -> list[tuple[str | None, ...]]:
        with self._lock:
            cursor: Final = self._connection.execute(sql, params)
            return cursor.fetchall() if cursor.description is not None else []

    def batch(self, sql: str) -> None:
        with self._lock:
            self._connection.execute(sql)

    def prepare(self, sql: str) -> None:
        from psycopg import pq

        with self._lock:
            result: Final = self._connection.pgconn.prepare(b"", sql.encode())
            if result.status == pq.ExecStatus.COMMAND_OK:
                return
            sqlstate: Final = result.error_field(pq.DiagnosticField.SQLSTATE)
            message: Final = result.error_field(pq.DiagnosticField.MESSAGE_PRIMARY) or result.error_message
            raise _ServerError(sqlstate.decode() if sqlstate else None, message.decode(errors="replace"))

    def close(self) -> None:
        with self._lock:
            self._connection.close()

    def endpoint(self) -> Mapping[str, str]:
        """The server this session reached, as connection settings that pin another session to it."""
        info: Final = self._connection.info
        reached: Final = ((key, value) for key, value in (("host", info.host), ("hostaddr", info.hostaddr)) if value)
        return MappingProxyType({**dict(reached), "port": str(info.port)})


def _startup_option(value: str) -> str:
    return "".join(f"\\{char}" if char.isspace() or char == "\\" else char for char in value)


class PsycopgConnector:
    """Opens the coordinator from `url`, and the writer on the server the coordinator reached."""

    def __init__(self, url: str) -> None:
        self._url: Final = url
        self._endpoint: Mapping[str, str] = MappingProxyType({})

    def _connect(self, **settings: str) -> _Session:
        import psycopg

        return _Session(
            psycopg.connect(
                self._url,
                autocommit=True,
                prepare_threshold=None,
                cursor_factory=psycopg.RawCursor,
                client_encoding="utf8",
                **settings,
            )
        )

    def coordinator(self) -> _Session:
        session: Final = self._connect()
        self._endpoint = session.endpoint()
        return session

    def writer(self, application_name: str, search_path: str) -> _Session:
        import psycopg

        pinned: Final = {**self._endpoint, "application_name": application_name}
        try:
            return self._connect(**pinned, options=f"-c search_path={_startup_option(search_path)}")
        except psycopg.OperationalError as error:
            if "unsupported startup parameter" not in str(error).lower():
                raise
            return self._connect(**pinned)


@contextmanager
def _engine_failures() -> Iterator[None]:
    from litellm.rust_bridge import _native

    try:
        yield
    except _native.RustMigrationError as error:
        raise MigrationEngineError(*_FAILURE.validate_python(error.args)) from error


def deploy(url: str, schema: str, migrations: Path, *, timeout: float, lock_timeout: float) -> int:
    from litellm.rust_bridge import _native

    with _engine_failures():
        return _native.migration_deploy(PsycopgConnector(url), schema, str(migrations), timeout, lock_timeout)


def resolve(
    url: str,
    schema: str,
    migrations: Path,
    name: str,
    *,
    applied: bool,
    attempt: str | None = None,
    lock_timeout: float,
) -> None:
    from litellm.rust_bridge import _native

    with _engine_failures():
        _native.migration_resolve(PsycopgConnector(url), schema, str(migrations), name, applied, attempt, lock_timeout)


def recover(
    url: str,
    schema: str,
    migrations: Path,
    name: str,
    started_at: str | None,
    *,
    legacy: bool,
    lock_timeout: float,
) -> bool:
    from litellm.rust_bridge import _native

    with _engine_failures():
        return _native.migration_recover(
            PsycopgConnector(url), schema, str(migrations), name, started_at, legacy, lock_timeout
        )
