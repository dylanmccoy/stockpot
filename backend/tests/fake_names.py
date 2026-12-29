"""Stand-ins for a domain: a certificate authority, `lego` and Tailscale. All names are invented.

The two programs read what they should do from files in the folder of the household, so that a test can change it while
the app runs.
"""
import json
from datetime import UTC, datetime, timedelta
from pathlib import Path
import subprocess
import sys

DOMAIN, OLD, MINE = "stockpot.example.com", "pc.example.ts.net", "100.64.0.7"
TOKEN = "invented-token-of-the-domain-0123456789"


class Authority:
    """Issues certificates that nothing but these tests trusts."""

    def __init__(self, folder):
        self.folder, self.file = folder, folder / "authority.pem"
        if not self.file.exists():
            folder.mkdir(parents=True)
            _openssl("req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes", "-days", "3650",
                     "-subj", "/CN=Invented Authority", "-addext", "keyUsage=critical,keyCertSign", "-keyout", folder / "authority.key", "-out", self.file)

    def issue(self, place, name, days=90):
        """A certificate and its key as two texts, made in this folder. With -1 day it ran out yesterday."""
        place.mkdir(parents=True, exist_ok=True)
        key, wish, names, made = (place / part for part in ("made.key", "wish.csr", "names", "made.crt"))
        _openssl("req", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes", "-subj", "/CN=invented",
                 "-keyout", key, "-out", wish)
        # With dates of its own, because newer versions of openssl refuse a number of days below 0.
        (place / "index").write_text("")
        names.write_text(f"[ca]\ndefault_ca=it\n[it]\ndatabase={place / 'index'}\nnew_certs_dir={place}\nrand_serial=yes\n"
                         "default_md=sha256\npolicy=any\nx509_extensions=names\n[any]\ncommonName=supplied\n"
                         f"[names]\nsubjectAltName=DNS:{name}\nauthorityKeyIdentifier=keyid\nsubjectKeyIdentifier=hash\n")
        now = datetime.now(UTC)
        begin, end = (f"{moment:%Y%m%d%H%M%SZ}" for moment in (now - timedelta(days=100), now + timedelta(days=days)))
        _openssl("ca", "-batch", "-notext", "-config", names, "-cert", self.file, "-keyfile", self.folder / "authority.key",
                 "-startdate", begin, "-enddate", end, "-in", wish, "-out", made)
        return made.read_text(), key.read_text()


def _openssl(*arguments):
    subprocess.run(["openssl", *map(str, arguments)], check=True, capture_output=True)


START = f"""#!{sys.executable} -I
import json, os, pathlib, sys, time
sys.path.insert(0, {str(Path(__file__).resolve().parent.parent)!r})
from tests.fake_names import Authority
base = pathlib.Path({{base!r}})
wish = json.loads((base / "names.json").read_text())
authority = Authority(pathlib.Path({{authority!r}}))
def called(*words):
    with open(base / "called", "a") as file:
        print(json.dumps(words), file=file)
"""

LEGO = START + """
called("lego", sys.argv[1:], {name: value for name, value in os.environ.items() if name.startswith(("LEGO", "CLOUD"))})
time.sleep(wish.get("lego_seconds", 0))
name, token = os.environ["LEGO_DOMAINS"], pathlib.Path(os.environ["CLOUDFLARE_DNS_API_TOKEN_FILE"]).read_text().strip()
zone = ".".join(name.split(".")[1:])
print(f"level=INFO msg=\\"Trying to solve\\" domain={name} zone={zone.upper()} fqdn=_acme-challenge.{name}. auth={token}")
if wish.get("lego_fails"):
    sys.exit(f"cloudflare: failed to find the zone of {name}")
made = pathlib.Path(os.environ["LEGO_PATH"]) / "certificates"
certificate, key = authority.issue(made, wish.get("lego_name") or name, wish.get("lego_days", 90))
(made / "domain.crt").write_text(certificate)
(made / "domain.key").write_text(authority.issue(made / "other", name)[1] if wish.get("lego_key") == "other" else key)
"""

TAILSCALE = START + """
called("tailscale", sys.argv[1:])
place = base / "serve.json"
state, words = json.loads(place.read_text()), sys.argv[1:]
if wish.get("tailscale_down"):
    sys.exit("failed to connect to local tailscaled")
if words[0] == "status":
    print(json.dumps({"Self": {"DNSName": wish["old"] + ".", "TailscaleIPs": [wish["mine"], "fd7a:115c:a1e0::7"]},
                      "CertDomains": [wish["old"]]}))
elif words[0] == "cert":
    kept = base / "tailscale-certificate.json"
    if not kept.exists() or wish.get("old_days"):
        kept.write_text(json.dumps(authority.issue(base / "tailscaled", words[-1], wish.get("old_days", 90))))
    print("".join(json.loads(kept.read_text())), end="")
    if wish.get("cert_fails"):
        sys.exit(f"500 Internal Server Error: no certificate for {words[-1]}")
elif words == ["serve", "status", "--json"]:
    print(json.dumps(state))
elif words[0] == "serve":
    kind, _, port = next(word for word in words if word.startswith(("--https=", "--tcp="))).removeprefix("--").partition("=")
    time.sleep(wish.get("serve_seconds", 0))
    if f"{kind} {words[-1] == 'off' and 'off' or 'on'}" in wish.get("refuse", ()):
        sys.exit("error: the control server said no")
    tcp, web, site = state.setdefault("TCP", {}), state.setdefault("Web", {}), f"{wish['old']}:{port}"
    serves = "tcp" if "TCPForward" in tcp.get(port, {}) else "https" if port in tcp else None
    if words[-1] == "off":
        if serves != kind:
            sys.exit("error: failed to remove web serve: serve config does not exist")
        web.pop(site, None)
        del tcp[port]
    elif serves not in (None, kind):
        sys.exit("error: cannot serve TCP; already serving web" if kind == "tcp" else "error: cannot serve web; already serving TCP")
    elif kind == "tcp":
        tcp[port] = {"TCPForward": words[-1].removeprefix("tcp://")}
    else:
        tcp[port] = {"HTTPS": True}
        web.setdefault(site, {"Handlers": {}})["Handlers"]["/"] = {"Proxy": words[-1]}
    place.write_text(json.dumps(state))
    time.sleep(wish.get("after_serve_seconds", 0))
else:
    sys.exit("unexpected " + repr(words))
"""


def fill(script, base, authority):
    """A stand-in for one household."""
    return script.replace("{base!r}", repr(str(base))).replace("{authority!r}", repr(str(authority.folder)))


def write_wish(base, **wish):
    """What the stand-ins do from now on."""
    path = base / "names.json"
    unfinished = path.with_suffix(".new")
    unfinished.write_text(json.dumps({"old": OLD, "mine": MINE, **wish}))
    unfinished.replace(path)
