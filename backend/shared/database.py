"""
The database engine and sessions: PostgreSQL (the compose database locally, Amazon RDS in
production), from the POSTGRES_* settings.

The rest of the code only ever sees SQLAlchemy sessions. Sessions are synchronous on
purpose: platform drivers are synchronous too, and both run in worker threads, never on
the event loop.
"""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from sqlalchemy import JSON, DateTime, Engine, create_engine, text
from sqlalchemy.engine import Dialect, make_url
from sqlalchemy.ext.mutable import MutableDict
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.types import TypeDecorator


def make_engine(url: str) -> Engine:
    # A bounded pool per copy of the service (see the capacity section of the
    # architecture), with dead connections detected before use rather than on a
    # user's request.
    return create_engine(
        make_url(url), pool_size=10, max_overflow=5, pool_pre_ping=True, pool_recycle=1800
    )


def safe_url(url: str) -> str:
    """The URL with any password masked, for logs."""
    return make_url(url).render_as_string(hide_password=True)


class Database:
    def __init__(self, url: str) -> None:
        self.url = url
        self.engine = make_engine(url)
        self._sessions = sessionmaker(self.engine, expire_on_commit=False)

    @contextmanager
    def session(self) -> Iterator[Session]:
        """One unit of work: commits if the block finishes, rolls back if it raises."""
        with self._sessions.begin() as session:
            yield session

    def check(self) -> None:
        """Readiness probe: can we reach the database at all?"""
        with self.engine.connect() as connection:
            connection.execute(text("SELECT 1"))

    def dispose(self) -> None:
        self.engine.dispose()


def migration_config(url: str) -> Any:
    """
    Alembic's settings, in code (no alembic.ini): the migrations folder, the file
    name pattern, and the database to run against.
    """
    from alembic.config import Config

    config = Config()
    config.set_main_option("script_location", str(Path(__file__).parent / "migrations"))
    config.set_main_option("file_template",
                           "%%(year)d%%(month).2d%%(day).2d_%%(rev)s_%%(slug)s")
    config.set_main_option("sqlalchemy.url", url.replace("%", "%%"))
    return config


# --- column types ----------------------------------------------------------------------
# Rule for the whole schema: use only these and SQLAlchemy's generic types
# (String, Text, Integer, Boolean, LargeBinary, Uuid, JSON).

class UTCDateTime(TypeDecorator[datetime]):
    """
    Stores UTC, always returns timezone-aware UTC.

    The columns are plain `timestamp` (the existing migrations), so values are stored as
    naive UTC and UTC is re-attached on the way out: one behaviour whatever the
    session's time zone. Naive values are refused: their zone is a guess, and a guessed
    expiry time is a security bug.
    """

    impl = DateTime
    cache_ok = True

    def process_bind_param(self, value: datetime | None, dialect: Dialect) -> datetime | None:
        if value is None:
            return None
        if value.tzinfo is None:
            raise ValueError("UTCDateTime needs a timezone-aware datetime")
        return value.astimezone(UTC).replace(tzinfo=None)

    def process_result_value(self, value: datetime | None, dialect: Dialect) -> datetime | None:
        return None if value is None else value.replace(tzinfo=UTC)


# A JSON object column whose in-place changes (`row.scope["schemas"] = [...]`)
# are noticed and saved. Plain JSON only saves when the whole value is replaced.
#
# Warning: keep the row in a variable while changing it. The session holds
# loaded rows only weakly, so `session.get(X, id).scope["k"] = v` on one line
# lets Python discard the row -- and the change -- before the commit. Only
# top-level keys are tracked; to change a nested value, assign the top-level
# key again.
JSONDict = MutableDict.as_mutable(JSON)


def utcnow() -> datetime:
    return datetime.now(UTC)
