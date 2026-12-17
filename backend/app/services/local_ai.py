"""Explicit, loopback-only Ollama requests for recipe conversion."""
import json
import socket
from http.client import HTTPConnection, HTTPException
from urllib.parse import urlsplit

from app.config import LocalAIProvider

MAX_RESPONSE_BYTES = 1_000_000


class LocalAIError(Exception):
    """A safe message suitable for showing in the conversion reviewer."""

    def __init__(self, message: str, status: int = 503):
        super().__init__(message)
        self.status = status


def _request(provider: LocalAIProvider, path: str, body: dict | None = None) -> dict:
    # HTTPConnection connects directly. It does not use environment proxies or
    # follow redirects. The configured host must be a numeric loopback address.
    url = urlsplit(provider.endpoint)
    connection = HTTPConnection(url.hostname, url.port or 80, timeout=provider.timeout_seconds)
    try:
        data = json.dumps(body).encode() if body is not None else None
        connection.request(
            "POST" if data is not None else "GET", path, body=data,
            headers={"Content-Type": "application/json"} if data is not None else {},
        )
        response = connection.getresponse()
        if response.status != 200:
            raise LocalAIError("Local provider refused the request. Check its configuration or continue manually.")
        raw = response.read(MAX_RESPONSE_BYTES + 1)
        if len(raw) > MAX_RESPONSE_BYTES:
            raise LocalAIError("Local provider response is too large. Continue manually or retry.", 422)
        value = json.loads(raw)
        if not isinstance(value, dict):
            raise ValueError("Expected an object")
        return value
    except (TimeoutError, socket.timeout) as error:
        raise LocalAIError("Local provider timed out. Retry or continue manually.", 504) from error
    except (OSError, HTTPException) as error:
        raise LocalAIError("Local provider is unavailable. Retry or continue manually.") from error
    except (ValueError, UnicodeError) as error:
        raise LocalAIError("Local provider returned invalid JSON. Retry or continue manually.", 422) from error
    finally:
        connection.close()


def test_provider(provider: LocalAIProvider) -> None:
    models = _request(provider, "/api/tags").get("models", [])
    if not isinstance(models, list) or not any(
        isinstance(model, dict) and model.get("name") == provider.model for model in models
    ):
        raise LocalAIError("Configured model was not found on the local provider.")


def generate(provider: LocalAIProvider, prompt: str) -> dict:
    response = _request(provider, "/api/generate", {
        "model": provider.model, "prompt": prompt, "stream": False, "format": "json",
    })
    try:
        result = json.loads(response["response"])
        if not isinstance(result, dict) or not isinstance(result.get("title"), str) or not result["title"].strip():
            raise ValueError("Missing title")
        if not all(isinstance(result.get(key), list) and result[key] for key in ("ingredients", "steps")):
            raise ValueError("Missing ingredients or steps")
        return result
    except (KeyError, TypeError, ValueError) as error:
        raise LocalAIError("Local provider returned an incomplete or invalid recipe. Retry or continue manually.", 422) from error
