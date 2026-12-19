"""The database of the project, through SQLAlchemy. Its tables are those of `packages/db`, made by
their migrations: the app reads them from Postgres as it starts (automap) rather than declaring
them again, so that the two never differ. Write your own models instead if you prefer."""

from functools import cache

from sqlalchemy import Engine, create_engine
from sqlalchemy.ext.automap import automap_base
from sqlalchemy.orm import Session

from app.settings import settings


def _url(url: str) -> str:
    # `postgres://`, as the other apps get it, is psycopg 3 for SQLAlchemy.
    for scheme in ("postgres://", "postgresql://"):
        if url.startswith(scheme):
            return "postgresql+psycopg://" + url[len(scheme) :]
    return url


@cache
def engine() -> Engine:
    if settings.database_url is None:
        raise RuntimeError("DATABASE_URL is not set: the app has no database")
    return create_engine(_url(settings.database_url), pool_pre_ping=True)


@cache
def tables():
    """The tables of the project as classes: `tables().orders`. Read once, at the first call."""
    base = automap_base()
    base.prepare(autoload_with=engine())
    return base.classes


def session() -> Session:
    return Session(engine())
