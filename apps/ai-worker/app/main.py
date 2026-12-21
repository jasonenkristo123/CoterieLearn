from contextlib import asynccontextmanager
from fastapi import FastAPI, HTTPException, status

from app.core.db import db_pool
from app.core.redis import redis_client

@asynccontextmanager
async def lifespan(_app: FastAPI):
    await db_pool.open()
    await redis_client.ping()

    try:
        yield
    finally:
        await redis_client.aclose()
        await db_pool.close()

app = FastAPI(title="CoterieLearn AI Worker", lifespan=lifespan)

@app.get("/health")
async def health():
    try:
        async with db_pool.connection() as conn:
            await conn.execute("SELECT 1")
        await redis_client.ping()

        return {
            "status": "ok",
            "service": "ai-worker",
            "dependencies": {
                "postgres": "up",
                "redis": "up"
            }
        }

    except Exception as err:
        raise HTTPException(
            status_code = status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=f"Dependency check failed: {err}"
        ) from err
