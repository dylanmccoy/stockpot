"""The suite hashes cheaply (`conftest.py`). Check what production uses in a clean process."""

import json
import subprocess
import sys
from pathlib import Path

import pytest

from app import security
from platform_app import accounts

BACKEND = Path(__file__).resolve().parents[1]

V1 = """
from app.security import hash_password, verify_password
"""
PLATFORM = """
from platform_app.accounts import passwords
hash_password, verify_password = passwords.hash, passwords.verify
"""
CHECK = """
import json
hashed = hash_password("password123")
print(json.dumps([hashed, verify_password("password123", hashed), verify_password("password124", hashed)]))
"""


@pytest.mark.parametrize("load", [V1, PLATFORM], ids=["v1", "platform"])
def test_production_hashing_is_strong_and_verifies(load):
    result = subprocess.run([sys.executable, "-c", load + CHECK], cwd=BACKEND,
                            capture_output=True, text=True, timeout=60)
    assert result.returncode == 0, result.stderr
    hashed, right, wrong = json.loads(result.stdout)
    # The argon2-cffi defaults (RFC 9106, low memory). A weaker setting must be a deliberate change here.
    assert hashed.startswith("$argon2id$v=19$m=65536,t=3,p=4$")
    assert (right, wrong) == (True, False)


def test_suite_hashes_cheaply():
    for hashed in (security.hash_password("password123"), accounts.passwords.hash("password123")):
        assert hashed.startswith("$argon2id$v=19$m=8,t=1,p=1$")
