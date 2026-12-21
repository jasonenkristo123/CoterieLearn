
from psycopg_pool import AsyncConnectionPool

from app.core.config import settings


db_pool = AsyncConnectionPool(
    conninfo=settings.database_url,
    min_size=1,
    max_size=5,
    open=False
)