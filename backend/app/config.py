"""Application configuration loaded from environment variables."""

from ipaddress import ip_address
from typing import Annotated
from urllib.parse import urlsplit

from pydantic import BaseModel, ConfigDict, Field, SecretStr, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class LocalAIProvider(BaseModel):
    """An explicitly configured Ollama endpoint on this machine."""

    endpoint: str
    model: str = Field(min_length=1, max_length=200)
    timeout_seconds: int = Field(default=30, ge=1, le=120)
    queued: bool = False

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


class HostedAIProvider(BaseModel):
    """An administrator-configured OpenAI-compatible chat endpoint."""

    model_config = ConfigDict(hide_input_in_errors=True)

    endpoint: str
    model: str = Field(min_length=1, max_length=200)
    api_key: SecretStr = Field(min_length=1, repr=False)
    timeout_seconds: int = Field(default=60, ge=1, le=120)
    enabled: bool = False

    @model_validator(mode="after")
    def protect_public_fields(self):
        key = self.api_key.get_secret_value()
        if key in self.endpoint or key in self.model:
            raise ValueError("Hosted endpoint and model must not contain credentials")
        return self

    @field_validator("api_key")
    @classmethod
    def validate_key(cls, value: SecretStr) -> SecretStr:
        key = value.get_secret_value()
        if not key or not all(char.isascii() and (char.isalnum() or char in '._~+/=-') for char in key):
            raise ValueError("Use a nonempty API key containing only token characters")
        return value

    @field_validator("endpoint")
    @classmethod
    def validate_endpoint(cls, value: str) -> str:
        url = urlsplit(value)
        try:
            port = url.port
        except ValueError as error:
            raise ValueError("Invalid hosted endpoint") from error
        if (
            url.scheme != "https" or not url.hostname
            or url.username is not None or url.password is not None
            or url.query or url.fragment or "%" in value or port == 0
            or not url.path.endswith("/chat/completions")
        ):
            raise ValueError("Use an HTTPS chat completions endpoint without credentials or query")
        return value


class Settings(BaseSettings):
    """Runtime settings for the recipe application."""

    model_config = SettingsConfigDict(
        env_prefix="RECIPE_", env_file=".env", extra="ignore", hide_input_in_errors=True
    )

    local_ai_providers: dict[Annotated[str, Field(pattern=r"^[a-zA-Z0-9_-]+$")], LocalAIProvider] = Field(default_factory=dict)

    hosted_ai_providers: dict[Annotated[str, Field(pattern=r"^[a-zA-Z0-9_-]+$")], HostedAIProvider] = Field(default_factory=dict)

    @model_validator(mode="after")
    def protect_hosted_provider_names(self):
        keys = [provider.api_key.get_secret_value() for provider in self.hosted_ai_providers.values()]
        for name, provider in self.hosted_ai_providers.items():
            if any(key in value for key in keys for value in (name, provider.endpoint, provider.model)):
                raise ValueError("Hosted provider public fields must not contain credentials")
        return self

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
