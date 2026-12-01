import os
import subprocess
import sys
import time
from pathlib import Path
from typing import Final

import psycopg
import pytest
from litellm_proxy_extras.migration_engine import MigrationEngineError, deploy

from tests.integration._support.database import read_rows

TIMEOUT: Final = 60.0


def write(directory: Path, name: str, sql: str) -> None:
    (directory / name).mkdir(parents=True, exist_ok=True)
    (directory / name / "migration.sql").write_text(sql)


def test_applies_migrations_once_and_records_the_prisma_history(tmp_path: Path) -> None:
    write(tmp_path, "020_b", "CREATE TABLE b (a_id int REFERENCES a (id));")
    write(tmp_path, "010_a", "CREATE TABLE a (id int PRIMARY KEY);")
    url: Final = os.environ["DATABASE_URL"]

    applied: Final = (
        deploy(url, "public", tmp_path, timeout=TIMEOUT, lock_timeout=TIMEOUT),
        deploy(url, "public", tmp_path, timeout=TIMEOUT, lock_timeout=TIMEOUT),
    )

    assert applied == (2, 0)
    assert read_rows(
        "SELECT migration_name, applied_steps_count, finished_at IS NOT NULL AS finished "
        "FROM _prisma_migrations ORDER BY started_at",
        (),
    ) == [
        {"migration_name": "010_a", "applied_steps_count": 1, "finished": True},
        {"migration_name": "020_b", "applied_steps_count": 1, "finished": True},
    ]


def test_a_failed_migration_reports_its_name_and_sqlstate(tmp_path: Path) -> None:
    write(tmp_path, "010_bad", "INSERT INTO missing VALUES (1);")

    with pytest.raises(MigrationEngineError) as failure:
        deploy(os.environ["DATABASE_URL"], "public", tmp_path, timeout=TIMEOUT, lock_timeout=TIMEOUT)

    assert (failure.value.kind, failure.value.migration, failure.value.sqlstate) == (
        "migration_failed",
        "010_bad",
        "42P01",
    )


def test_builds_a_concurrent_index_in_a_named_schema(tmp_path: Path) -> None:
    write(tmp_path, "010_t", "CREATE TABLE t (c int);")
    write(tmp_path, "020_t_c_idx", "CREATE INDEX CONCURRENTLY t_c_idx ON t (c);")

    applied: Final = deploy(os.environ["DATABASE_URL"], "tenant", tmp_path, timeout=TIMEOUT, lock_timeout=TIMEOUT)

    assert applied == 2
    assert read_rows(
        "SELECT n.nspname AS schema, i.indisvalid AS valid FROM pg_index i "
        "JOIN pg_class c ON c.oid = i.indexrelid JOIN pg_namespace n ON n.oid = c.relnamespace "
        "WHERE c.relname = 't_c_idx'",
        (),
    ) == [{"schema": "tenant", "valid": True}]


def test_the_deadline_cancels_a_statement_that_never_finishes(tmp_path: Path) -> None:
    url: Final = os.environ["DATABASE_URL"]
    write(tmp_path, "010_t", "CREATE TABLE t (c int);")
    deploy(url, "public", tmp_path, timeout=TIMEOUT, lock_timeout=TIMEOUT)
    write(tmp_path, "020_t_c_idx", "CREATE INDEX CONCURRENTLY t_c_idx ON t (c);")

    with psycopg.connect(url) as holder:
        holder.execute("LOCK TABLE t IN SHARE UPDATE EXCLUSIVE MODE")
        started: Final = time.monotonic()
        with pytest.raises(MigrationEngineError) as failure:
            deploy(url, "public", tmp_path, timeout=3, lock_timeout=TIMEOUT)
        elapsed: Final = time.monotonic() - started

    assert failure.value.kind == "timeout"
    assert elapsed < 20
    assert (
        read_rows(
            "SELECT pid FROM pg_stat_activity WHERE state = 'active' AND query LIKE %s",
            ("/*litellm-migration:%",),
        )
        == []
    )


def test_migrating_leaves_the_process_free_to_fork_its_workers(tmp_path: Path) -> None:
    write(tmp_path, "010_a", "CREATE TABLE a (id int);")
    script: Final = (
        "import sys\n"
        "from pathlib import Path\n"
        "from litellm.rust_bridge import _native\n"
        "from litellm_proxy_extras.migration_engine import deploy\n"
        "_native.reserve_process_for_forking()\n"
        "applied = deploy(sys.argv[1], 'public', Path(sys.argv[2]), timeout=60, lock_timeout=60)\n"
        "print(applied, _native.process_state_started())\n"
    )

    child: Final = subprocess.run(
        [sys.executable, "-c", script, os.environ["DATABASE_URL"], str(tmp_path)],
        capture_output=True,
        text=True,
        check=False,
    )

    assert (child.returncode, child.stdout.strip()) == (0, "1 False"), child.stderr
