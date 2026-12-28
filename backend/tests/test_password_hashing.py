"""The suite hashes cheaply (`conftest.py`). Check what production uses in a clean process."""

import json
import subprocess
import sys
from pathlib import Path

from platform_app import accounts

BACKEND = Path(__file__).resolve().parents[1]

CHECK = """
import json
from platform_app.accounts import passwords
hashed = passwords.hash("password123")
print(json.dumps([hashed, passwords.verify("password123", hashed), passwords.verify("password124", hashed)]))
"""


def test_production_hashing_is_strong_and_verifies():
    result = subprocess.run([sys.executable, "-c", CHECK], cwd=BACKEND,
                            capture_output=True, text=True, timeout=60)
    assert result.returncode == 0, result.stderr
    hashed, right, wrong = json.loads(result.stdout)
    # The argon2-cffi defaults (RFC 9106, low memory). A weaker setting must be a deliberate change here.
    assert hashed.startswith("$argon2id$v=19$m=65536,t=3,p=4$")
    assert (right, wrong) == (True, False)


def test_suite_hashes_cheaply():
    assert accounts.passwords.hash("password123").startswith("$argon2id$v=19$m=8,t=1,p=1$")
