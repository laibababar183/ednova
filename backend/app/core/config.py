"""Backend settings, loaded from environment variables / backend/.env (NFR-04: secrets only via env)."""

from functools import lru_cache

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Saari backend settings. Keys khali hon to bhi app start ho jati hai."""

    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    app_env: str = "development"
    backend_url: str = "http://localhost:8000"
    # Website ka URL; Google OAuth ke baad browser yahan wapas bheja jata hai (FR-002)
    frontend_url: str = "http://localhost:3000"
    cors_origins: str = "http://localhost:3000"

    jwt_secret: str = ""
    jwt_expires_minutes: int = 60
    extension_code_rate_per_minute: int = 10  # M-07: website -> extension sign-in codes per user
    token_encryption_key: str = ""

    mongodb_uri: str = "mongodb://localhost:27017"
    mongodb_db: str = "ednova"

    google_client_id: str = ""
    google_client_secret: str = ""
    google_redirect_uri: str = "http://localhost:8000/api/google/callback"

    pinecone_api_key: str = ""
    pinecone_index: str = "ednova"
    # Index na ho to isi cloud/region mein serverless index banta hai (Starter plan: aws us-east-1)
    pinecone_cloud: str = "aws"
    pinecone_region: str = "us-east-1"
    # Embeddings Pinecone Inference se (decided: llama-text-embed-v2, 1024 dims)
    embedding_model: str = "llama-text-embed-v2"
    embedding_dimension: int = 1024

    groq_api_key: str = ""
    groq_model: str = ""

    # M-01 RAG chat + study tools (FR-006..FR-009, Algorithm 1, NFR-02)
    # TBD-03 (decided): top-k = 6; relevance threshold 0.33, calibrated on real course data
    # (English + Roman Urdu questions: in-course min 0.373, off-topic/wrong-course max 0.298)
    rag_top_k: int = 6
    study_top_k: int = 10  # quiz/notes ke liye topic par thora zyada context
    rag_min_score: float = 0.33
    llm_timeout_seconds: float = 30.0
    llm_max_retries: int = 1  # Groq SDK retries 429/5xx/network once with backoff
    llm_temperature: float = 0.2
    llm_max_output_tokens: int = 1500
    chat_history_turns: int = 6  # FR-007: pichle itne messages follow-up context mein jate hain
    chat_rate_per_minute: int = 20  # API-06 429
    # Algorithm 1 addition (user approved): threshold se neeche ho to search-only English query rewrite
    chat_query_rewrite: bool = True
    study_rate_per_minute: int = 5  # API-08 429
    performance_rate_per_minute: int = 5  # M-08 FR-034 recommendations (Groq) 429
    summary_max_chunks: int = 40  # UC-07 2a: ek document ke summary mein zyada se zyada itne chunks

    whisper_api_key: str = ""

    # M-04 meetings (FR-013..FR-017). TBD-04 decided: FastAPI WebSocket signaling, mesh P2P, max 6 people.
    meeting_max_participants: int = 6
    meeting_create_rate_per_minute: int = 5  # API-10 429
    # ICE servers: Google public STUN; TURN (free tier) only from .env, served to meeting members only
    stun_urls: str = "stun:stun.l.google.com:19302"
    turn_urls: str = ""
    turn_username: str = ""
    turn_credential: str = ""

    # M-03 knowledge-base sync (FR-010..FR-012). Decided values for TBD-01/02/03 (see CLAUDE.md).
    sync_enabled: bool = True
    sync_interval_minutes: int = 30
    manual_sync_cooldown_minutes: int = 5
    chunk_size: int = 1000
    chunk_overlap: int = 150
    max_file_mb: int = 20

    @property
    def is_production(self) -> bool:
        """True jab app production mein chal rahi ho."""
        return self.app_env.lower() == "production"

    @property
    def cors_origin_list(self) -> list[str]:
        """CORS_ORIGINS ko commas par tod kar list banata hai (CI-01: website/extension origins)."""
        return [origin.strip() for origin in self.cors_origins.split(",") if origin.strip()]

    def configured_services(self) -> dict[str, bool]:
        """Har external service ki keys set hain ya nahi. Sirf True/False deta hai, value kabhi nahi (NFR-04)."""
        return {
            "auth": bool(self.jwt_secret and self.token_encryption_key),
            "google": bool(self.google_client_id and self.google_client_secret),
            "pinecone": bool(self.pinecone_api_key),
            "groq": bool(self.groq_api_key and self.groq_model),
            "whisper": bool(self.whisper_api_key),
            "turn": bool(self.turn_urls and self.turn_username and self.turn_credential),
        }


@lru_cache
def get_settings() -> Settings:
    """Settings ka ek cached instance deta hai, takay .env baar baar na parhni pare."""
    return Settings()
