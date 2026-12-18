"""Explicit HTTPS requests to configured OpenAI-compatible providers."""
import json
from http.client import HTTPSConnection, HTTPException
from urllib.parse import urlsplit

from app.config import HostedAIProvider
from app.services.local_ai import LocalAIError, MAX_RESPONSE_BYTES, parse_result


def request_body(provider: HostedAIProvider, prompt: str) -> dict:
    return {
        "model": provider.model,
        "messages": [{"role": "user", "content": prompt}],
        "response_format": {"type": "json_object"},
    }


def contains_key(value, key: str) -> bool:
    """Return True if a secret key appears anywhere inside nested JSON-like data."""
    if isinstance(value, str):
        return key in value
    if isinstance(value, dict):
        return any(contains_key(k, key) or contains_key(v, key) for k, v in value.items())
    if isinstance(value, list):
        return any(contains_key(item, key) for item in value)
    return False


def generate(provider: HostedAIProvider, body: dict) -> tuple[dict, list[dict]]:
    # Connect directly over TLS. Do not follow redirects or use environment proxies.
    url = urlsplit(provider.endpoint)
    key = provider.api_key.get_secret_value()
    connection = HTTPSConnection(url.hostname, url.port or 443, timeout=provider.timeout_seconds)
    try:
        connection.request("POST", url.path, body=json.dumps(body).encode(), headers={
            "Content-Type": "application/json", "Authorization": "Bearer " + key,
        })
        response = connection.getresponse()
        if response.status in (401, 403):
            raise LocalAIError("Hosted credentials were rejected. Check configuration or continue manually.", 502)
        if response.status != 200:
            raise LocalAIError("Hosted provider refused the request. Retry or continue manually.", 502)
        raw = response.read(MAX_RESPONSE_BYTES + 1)
        if len(raw) > MAX_RESPONSE_BYTES:
            raise LocalAIError("Hosted provider response is too large.", 422)
        content = json.loads(raw)["choices"][0]["message"]["content"]
        if not isinstance(content, str) or key in content:
            raise ValueError("Invalid content")
        result, flags = parse_result(content)
        if contains_key([result, flags], key):
            raise ValueError("Invalid content")
        return result, flags
    except TimeoutError as error:
        raise LocalAIError("Hosted provider timed out. Retry or continue manually.", 504) from error
    except (OSError, HTTPException) as error:
        raise LocalAIError("Hosted provider is unavailable. Retry or continue manually.") from error
    except (ValueError, KeyError, IndexError, TypeError, UnicodeError) as error:
        raise LocalAIError("Hosted provider returned invalid data. Retry or continue manually.", 422) from error
    finally:
        connection.close()
