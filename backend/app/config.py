"""Application configuration loaded from environment variables."""

from ipaddress import ip_address
from typing import Annotated
from urllib.parse import urlsplit

from pydantic import BaseModel, Field, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class LocalAIProvider(BaseModel):
    """An explicitly configured Ollama endpoint on this machine."""

    endpoint: str
    model: str = Field(min_length=1, max_length=200)
    timeout_seconds: int = Field(default=30, ge=1, le=120)

    @field_validator("endpoint")
    @classmethod
    def validate_loopback(cls, value: str) -> str:
        try:
            url = urlsplit(value)
            address = ip_address(url.hostname or "")
            port = url.port
        except ValueError as error:
            raise ValueError("Use a numeric loopback HTTP address") from error
        if (
            url.scheme != "http" or not address.is_loopback
            or url.username is not None or url.password is not None
            or url.path not in ("", "/") or url.query or url.fragment
            or "%" in value or port == 0
        ):
            raise ValueError("Use a numeric loopback HTTP address")
        return value.rstrip("/")


class Settings(BaseSettings):
    """Runtime settings for the recipe application."""

    model_config = SettingsConfigDict(
        env_prefix="RECIPE_", env_file=".env", extra="ignore"
    )

    local_ai_providers: dict[Annotated[str, Field(pattern=r"^[a-zA-Z0-9_-]+$")], LocalAIProvider] = Field(default_factory=dict)

    database_url: str = "sqlite:///./recipe.db"
    cors_origins: list[str] = ["http://localhost:5173"]
    # 0 is legal and meaningful: an instantly-expired token, which is how the
    # expiry branch is exercised in tests. A negative value is a
    # ValidationError.
    session_ttl_days: int = Field(30, ge=0)
    allow_registration: bool = False
    registration_code: str | None = None
    # Opt-in built-frontend serving (private-household-deployment ticket 01a).
    # Unset (default) preserves API-only operation for existing tests/dev. When
    # set, it must be the frontend's built `dist/` directory (contains
    # `index.html` + an `assets/` subdirectory) — `create_app` fails clearly at
    # startup if that directory doesn't look like a real build.
    frontend_dist: str | None = None


settings = Settings()
