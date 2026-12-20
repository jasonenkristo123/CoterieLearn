from fastapi import FastAPI


app = FastAPI(title="Coterielearn AI Worker")

@app.get('/health')
async def health():
    return {
        "status": "ok",
        "service": "ai worker"
    }