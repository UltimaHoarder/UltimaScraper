"""Privacy and DarkFans get the runtime role's default grants (c3f8a1d6b4e9)."""

import importlib.util
from pathlib import Path

import pytest
import ultima_scraper_db_archive
from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy import text

postgres_fixtures = pytest.importorskip("test_mps_manifest")
postgres_engine = postgres_fixtures.postgres_engine

MIGRATION = (
    Path(ultima_scraper_db_archive.__file__).parent
    / "migrations/alembic/versions/c3f8a1d6b4e9_grant_runtime_on_new_site_schemas.py"
)
SCHEMAS = ("onlyfans", "privacy", "darkfans")


def _migration():
    spec = importlib.util.spec_from_file_location("grant_runtime_" + MIGRATION.stem, MIGRATION)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _run(connection, step: str) -> None:
    with Operations.context(MigrationContext.configure(connection)):
        getattr(_migration(), step)()


def _can(connection, name: str, privilege: str, kind: str = "table") -> bool:
    return bool(
        connection.execute(
            text(f"SELECT has_{kind}_privilege('usr_runtime', :name, :privilege)"),
            {"name": name, "privilege": privilege},
        ).scalar()
    )


@pytest.fixture
def sites(postgres_engine):
    """onlyfans as the live archive has it; privacy and darkfans without defaults."""
    with postgres_engine.begin() as connection:
        connection.execute(text("""
            DO $$ BEGIN
              IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'usr_runtime') THEN
                CREATE ROLE usr_runtime LOGIN;
              END IF;
            END $$
        """))
        for schema in SCHEMAS:
            connection.execute(text(f"CREATE SCHEMA IF NOT EXISTS {schema}"))
            connection.execute(text(f"DROP TABLE IF EXISTS {schema}.statistics_series, {schema}.statistics, {schema}.later_table"))
            connection.execute(text(f"CREATE TABLE {schema}.statistics (id bigserial PRIMARY KEY)"))
            if schema == "onlyfans":
                connection.execute(text("""
                    GRANT SELECT, INSERT, UPDATE, DELETE ON onlyfans.statistics TO usr_runtime;
                    GRANT USAGE, SELECT ON SEQUENCE onlyfans.statistics_id_seq TO usr_runtime;
                    ALTER DEFAULT PRIVILEGES IN SCHEMA onlyfans GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO usr_runtime;
                    ALTER DEFAULT PRIVILEGES IN SCHEMA onlyfans GRANT USAGE, SELECT ON SEQUENCES TO usr_runtime;
                """))
            else:
                # b5e1c9d3a7f2 copied loyalfans's grants on existing tables.
                connection.execute(text(f"""
                    GRANT SELECT, INSERT, UPDATE, DELETE ON {schema}.statistics TO usr_runtime;
                    GRANT USAGE, SELECT ON SEQUENCE {schema}.statistics_id_seq TO usr_runtime;
                """))
            connection.execute(text(f"CREATE TABLE {schema}.statistics_series (id bigserial PRIMARY KEY)"))
    yield postgres_engine
    with postgres_engine.begin() as connection:
        for schema in SCHEMAS:
            connection.execute(text(f"ALTER DEFAULT PRIVILEGES IN SCHEMA {schema} REVOKE ALL ON TABLES FROM usr_runtime"))
            connection.execute(text(f"ALTER DEFAULT PRIVILEGES IN SCHEMA {schema} REVOKE ALL ON SEQUENCES FROM usr_runtime"))
            connection.execute(text(f"DROP TABLE IF EXISTS {schema}.statistics_series, {schema}.statistics, {schema}.later_table"))


def test_new_site_schemas_grant_the_runtime_role_like_the_original_ones(sites):
    with sites.begin() as connection:
        assert not _can(connection, "darkfans.statistics_series", "SELECT")
        _run(connection, "upgrade")

        for schema in SCHEMAS:
            for privilege in ("SELECT", "INSERT", "UPDATE", "DELETE"):
                assert _can(connection, f"{schema}.statistics_series", privilege)
            assert _can(connection, f"{schema}.statistics_series_id_seq", "USAGE", "sequence")

        connection.execute(text("CREATE TABLE privacy.later_table (id bigserial PRIMARY KEY)"))
        assert _can(connection, "privacy.later_table", "INSERT")
        assert _can(connection, "privacy.later_table_id_seq", "USAGE", "sequence")


def test_upgrade_is_repeatable_and_downgrade_takes_the_grants_back(sites):
    with sites.begin() as connection:
        _run(connection, "upgrade")
        _run(connection, "upgrade")
        _run(connection, "downgrade")

        assert not _can(connection, "darkfans.statistics_series", "SELECT")
        assert _can(connection, "onlyfans.statistics_series", "SELECT")
        connection.execute(text("CREATE TABLE darkfans.later_table (id int)"))
        assert not _can(connection, "darkfans.later_table", "SELECT")
