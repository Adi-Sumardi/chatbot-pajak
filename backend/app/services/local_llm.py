"""Client for the on-prem LLM served by Ollama (settings.LOCAL_LLM_URL).

Used for cheap, privacy-sensitive work: structuring OCR pages the parser could
not validate, and conversation titles. Chat answers stay on the cloud models.
"""

import logging

import httpx

from app.config import get_settings

logger = logging.getLogger(__name__)
settings = get_settings()


class LocalLLMError(Exception):
    """The local LLM is unreachable, timed out or returned an error."""


def is_enabled() -> bool:
    return bool(settings.LOCAL_LLM_URL.strip())


async def generate(
    prompt: str,
    system: str | None = None,
    max_tokens: int = 1024,
    timeout: float | None = None,
) -> str:
    """Single-turn completion, deterministic (temperature 0). Raises LocalLLMError."""
    if not is_enabled():
        raise LocalLLMError("LOCAL_LLM_URL is not configured")
    messages = ([{"role": "system", "content": system}] if system else []) + [
        {"role": "user", "content": prompt}
    ]
    payload = {
        "model": settings.LOCAL_LLM_MODEL,
        "messages": messages,
        "stream": False,
        "keep_alive": "30m",  # avoid reloading 4.7 GB into VRAM between pages
        "options": {"temperature": 0, "num_predict": max_tokens, "num_ctx": settings.LOCAL_LLM_NUM_CTX},
    }
    url = settings.LOCAL_LLM_URL.rstrip("/") + "/api/chat"
    try:
        async with httpx.AsyncClient(timeout=timeout or settings.LOCAL_LLM_TIMEOUT_S) as client:
            resp = await client.post(url, json=payload)
            resp.raise_for_status()
            data = resp.json()
    except httpx.HTTPError as e:
        raise LocalLLMError(f"{type(e).__name__}: {e}") from e
    content = (data.get("message") or {}).get("content")
    if not isinstance(content, str):
        raise LocalLLMError(f"unexpected response: {str(data)[:200]}")
    if data.get("eval_count") and data.get("eval_duration"):
        tps = data["eval_count"] / (data["eval_duration"] / 1e9)
        logger.info(f"Local LLM: {data['eval_count']} tokens at {tps:.1f} tok/s")
    return content


async def embed(texts: list[str], timeout: float = 120.0) -> list[list[float]]:
    """Embed texts with the local embedding model. Raises LocalLLMError."""
    if not is_enabled():
        raise LocalLLMError("LOCAL_LLM_URL is not configured")
    payload: dict = {"model": settings.LOCAL_EMBED_MODEL, "input": texts, "keep_alive": "10m"}
    if settings.LOCAL_EMBED_ON_CPU:
        payload["options"] = {"num_gpu": 0}  # don't evict Qwen from the 6 GB GPU
    url = settings.LOCAL_LLM_URL.rstrip("/") + "/api/embed"
    try:
        async with httpx.AsyncClient(timeout=timeout) as client:
            resp = await client.post(url, json=payload)
            resp.raise_for_status()
            data = resp.json()
    except httpx.HTTPError as e:
        raise LocalLLMError(f"{type(e).__name__}: {e}") from e
    vectors = data.get("embeddings")
    if not isinstance(vectors, list) or len(vectors) != len(texts):
        raise LocalLLMError(f"unexpected embed response: {str(data)[:200]}")
    return vectors
