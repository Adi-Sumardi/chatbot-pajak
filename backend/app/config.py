from pydantic_settings import BaseSettings
from functools import lru_cache
from typing import Literal


class Settings(BaseSettings):
    # App
    APP_NAME: str = "Docscan AI Pajak"
    APP_VERSION: str = "1.0.0"
    DEBUG: bool = False

    # Database
    DATABASE_URL: str = "postgresql+asyncpg://postgres:postgres@localhost:5432/chatbot_pajak"

    # JWT
    JWT_SECRET_KEY: str = "change-this-secret-key-in-production"
    JWT_ALGORITHM: str = "HS256"
    JWT_ACCESS_TOKEN_EXPIRE_MINUTES: int = 1440  # 24 hours
    JWT_REFRESH_TOKEN_EXPIRE_DAYS: int = 30

    # AI API Keys
    OPENAI_API_KEY: str = ""
    ANTHROPIC_API_KEY: str = ""

    # AI model names — override in .env to upgrade models without code changes
    CHAT_MODEL_CLAUDE: str = "claude-sonnet-4-6"
    CHAT_MODEL_OPENAI: str = "gpt-4.1"
    FAST_MODEL_CLAUDE: str = "claude-haiku-4-5-20251001"  # titles + OCR structuring
    FAST_MODEL_OPENAI: str = "gpt-4.1-mini"

    # OCR background worker
    OCR_WORKER_ENABLED: bool = True
    OCR_WORKER_POLL_SECONDS: float = 5.0      # idle poll interval for new queued jobs
    OCR_JOB_HEARTBEAT_SECONDS: float = 20.0   # how often a running job proves it is alive
    OCR_JOB_STALE_SECONDS: float = 180.0      # no heartbeat this long → job is requeued
    OCR_JOB_MAX_ATTEMPTS: int = 2             # a job that crashes the worker this often is failed
    OCR_BALANCE_TOLERANCE: float = 1.0        # rupiah; running-balance check tolerance
    # Which pages may go to a cloud LLM:
    #   local_only  — never; pages the parser can't validate are left for manual review
    #   local_first — parser first, only pages that fail validation are escalated (default)
    #   cloud_first — whole document to the cloud LLM, parser as fallback (pre-phase-2 behaviour)
    OCR_LLM_POLICY: Literal["local_only", "local_first", "cloud_first"] = "local_first"

    # Local LLM (Ollama). Empty URL = no local tier: failed OCR pages go straight to
    # the cloud (or stay as parsed under local_only) and titles use the cloud model.
    LOCAL_LLM_URL: str = ""                              # e.g. http://127.0.0.1:11434
    LOCAL_LLM_MODEL: str = "qwen2.5:7b-instruct-q4_K_M"
    LOCAL_LLM_TIMEOUT_S: float = 120.0                   # per OCR page; titles use a shorter cap
    # Context window. 6144 keeps Qwen2.5 7B Q4 fully on a 6 GB GPU (~34 tok/s on an
    # RTX 3050); at 8192 part of it spills to CPU and speed drops below 1 tok/s.
    # Every call uses the same value so Ollama never reloads the model between calls.
    LOCAL_LLM_NUM_CTX: int = 6144

    # OCR for scanned / photographed pages (pages without a text layer).
    #   auto      — RapidOCR (PaddleOCR PP-OCR models on ONNX Runtime) if installed,
    #               otherwise Tesseract if the binary is present, otherwise none
    #   off       — scanned PDFs are rejected with a clear message
    OCR_ENGINE: Literal["auto", "rapidocr", "tesseract", "off"] = "auto"
    OCR_DPI: int = 300               # render resolution; below ~250 small digits get misread
    OCR_USE_GPU: bool = False        # RapidOCR on CUDA (needs onnxruntime-gpu); shares VRAM with Ollama
    OCR_TESSERACT_LANG: str = "ind+eng"

    # Chat attachments (phase 5). Attachments up to RAG_FULL_TEXT_CHARS in total go
    # to the chat model whole; longer ones are cut to the chunks most relevant to the
    # question, ranked with a local embedding model (Ollama, LOCAL_LLM_URL).
    LOCAL_EMBED_MODEL: str = "bge-m3"
    LOCAL_EMBED_ON_CPU: bool = True     # keep the GPU for Qwen/OCR; bge-m3 is fast enough on CPU
    RAG_FULL_TEXT_CHARS: int = 24000    # ~6k tokens
    RAG_CONTEXT_CHARS: int = 16000      # budget for selected chunks
    RAG_CHUNK_CHARS: int = 1200
    ATTACHMENT_OCR_MAX_PAGES: int = 30  # scanned PDFs / photos attached to chat are OCR'd up to this

    # File Storage
    UPLOAD_DIR: str = "storage/uploads"
    EXPORT_DIR: str = "storage/exports"
    MAX_UPLOAD_SIZE_MB: int = 50

    # CORS
    CORS_ORIGINS: list[str] = ["http://localhost:3000"]

    model_config = {"env_file": ".env", "extra": "ignore"}


@lru_cache
def get_settings() -> Settings:
    return Settings()
