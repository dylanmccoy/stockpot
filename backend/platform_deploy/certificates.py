"""Gets and renews the two certificates of the proxy, and looks whether the domain leads to this PC.

This is a process of its own, which `supervise` starts every few hours. `address map` does the same by hand. A program
of others, `lego`, asks the certificate authority for the domain and proves it with a DNS record at Cloudflare. Tailscale
gives the one for the old name.

No name, address, token or key goes to a log, to `status` or into a command line that is not Tailscale's own.
"""
from datetime import datetime
import fcntl
import hashlib
import io
import json
import os
import platform
import re
import shutil
import socket
import subprocess
import tarfile
import time
import urllib.request

from platform_deploy import processes, proxy
from platform_deploy.installation import now, read_json, sync_folder, write
from platform_deploy.problems import DONE, FAILED, IN_USE, UNUSABLE, Problem
from platform_deploy.releases import say
from platform_deploy.settings import clean_environment

ROLE = "certificates"
RENEW_BEFORE = 30 * 86400  # Seconds before the end.
NEAR = 21 * 86400
LOOK_AGAIN, TRY_AGAIN = 6 * 3600, 3600  # Seconds. The second after a failure.
LONGEST = 1200  # Seconds that one look may take.
TAILSCALE_SECONDS, LEGO_SECONDS = 180, 600

# The checksum is in the published list of the release, and the signature of that is GitHub's.
LEGO = "5.10.3"
LEGO_URL = f"https://github.com/go-acme/lego/releases/download/v{LEGO}/lego_v{LEGO}_linux_amd64.tar.gz"
LEGO_SHA256 = "7cc659e72831edb002a772269b8c23eddb258f620ab2b3406bda52ea3223aa24"


# --- What it noted ----------------------------------------------------------------------

def noted(installation):
    """What the last look found: when, the old name, and what is wrong with each certificate and with the way here."""
    return read_json(installation.home / "proxy" / "certificates.json") or {}


def start(installation, launcher, log):
    return processes.start(installation.home, ROLE, [launcher, installation.settings.file, "certificates"], folder="/",
                           environment=clean_environment(), log=log)


# --- One look -----------------------------------------------------------------------------

def run(installation):
    found = renew(installation)
    return [], FAILED if found["problems"] else DONE


def renew(installation, wait=0):
    """Renew what is due. Returns what was noted. `wait` is for how long another look may go on."""
    settings, mapped = installation.settings, proxy.layout(installation)
    folder = proxy.folder(installation)
    with open(folder / "certificates.lock", "a", encoding="utf-8") as lock:
        _take(lock, wait)
        problems, leads = {}, None
        old, addresses = None, ()
        try:
            old, addresses = _known_to_tailscale(settings)
        except Problem as exc:
            problems["old"] = str(exc)
        for kind, name, get in [
                *(("domain", name, _from_lego) for name in dict.fromkeys((settings.domain, *mapped.every("domain")))),
                *(("old", name, _from_tailscale) for name in dict.fromkeys((old, *mapped.every("old"))))]:
            if not name:
                continue
            try:
                get(installation, name)
            except Problem as exc:
                problems[kind] = str(exc)
            except Exception as exc:  # Such as a full disk or a download that was cut short. The other one goes on.
                problems[kind] = f"{getattr(exc, 'strerror', None) or type(exc).__name__}"
        if addresses:
            leads = next(filter(None, (_leads_elsewhere(name, addresses)
                                       for name in dict.fromkeys((settings.domain, *mapped.every("domain"))) if name)), None)
        found = {"at": now(), "old": old or next(iter(mapped.every("old")), None) or noted(installation).get("old"),
                 "problems": problems, "leads": leads}
        write(folder / "certificates.json", json.dumps(found))
    return found


def _take(lock, wait):
    deadline = time.monotonic() + wait
    while True:
        try:
            return fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            if time.monotonic() >= deadline:
                raise Problem("the certificates are being renewed already", IN_USE) from None
        time.sleep(0.2)


def _due(installation, name):
    """Whether the certificate in use is missing, of no use or near its end."""
    try:
        return proxy.check(proxy.certificate(installation, name), name) - time.time() < RENEW_BEFORE
    except Problem:
        return True


def _put(installation, name, content):
    """Use a new certificate with its key, in one step and only after it was tried."""
    target = proxy.certificate(installation, name)
    unfinished = target.with_suffix(".new")
    unfinished.unlink(missing_ok=True)
    with open(os.open(unfinished, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "wb") as file:
        file.write(content)
        file.flush()
        os.fsync(file.fileno())
    try:
        proxy.check(unfinished, name)
        os.replace(unfinished, target)
    finally:
        unfinished.unlink(missing_ok=True)
    sync_folder(target.parent)


# --- The old name, from Tailscale --------------------------------------------------------------

def tailscale(settings, *arguments, seconds=60):
    """Run Tailscale's own program. In a session of its own, so that Ctrl-C here does not end it halfway."""
    try:
        return subprocess.run([settings.tailscale, *arguments], capture_output=True, text=True, timeout=seconds,
                              stdin=subprocess.DEVNULL, cwd="/", start_new_session=True)
    except FileNotFoundError:
        raise Problem(f"cannot find {settings.tailscale}. Set STOCKPOT_TAILSCALE", UNUSABLE) from None
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise Problem(f"{settings.tailscale} did not run: {type(exc).__name__}") from None


def _known_to_tailscale(settings):
    """The name of this PC that Tailscale has certificates for, and its addresses in the tailnet."""
    done = tailscale(settings, "status", "--json", "--peers=false")
    try:
        found = json.loads(done.stdout) if done.returncode == 0 else {}
        me = found.get("Self") or {}
        name = (me.get("DNSName") or "").rstrip(".").lower()
        addresses = tuple(me.get("TailscaleIPs") or ())
        if name and name in [domain.lower() for domain in found.get("CertDomains") or ()]:
            return name, addresses
    except (ValueError, AttributeError):
        pass
    raise Problem("Tailscale does not run, or HTTPS is off in its settings")


def _from_tailscale(installation, name):
    """Asked at each look, also when nothing is due. So a way that does not work shows long before it matters."""
    done = tailscale(installation.settings, "cert", "--cert-file=-", "--key-file=-",
                     f"--min-validity={RENEW_BEFORE // 3600}h", name, seconds=TAILSCALE_SECONDS)
    if done.returncode:  # Never what it wrote to stdout, which is where the key goes.
        _log(installation, done.stderr, (name,))
        raise Problem("Tailscale gave no certificate for the old address. See run/certificates.log")
    content, target = done.stdout.encode(), proxy.certificate(installation, name)
    if not target.exists() or target.read_bytes() != content:
        _put(installation, name, content)


# --- The domain, from a certificate authority ----------------------------------------------------

def _from_lego(installation, name):
    if not _due(installation, name):
        return
    token = _token(installation.settings.dns_token_file)
    program, folder = _lego(installation), proxy.folder(installation) / "lego"
    # A new one each time. What a power cut damaged there would else be in the way for good.
    shutil.rmtree(folder / "certificates", ignore_errors=True)
    say("asking for a certificate of the domain. This takes about a minute")
    try:
        # The names and the token are no arguments, because every program can read those.
        done = subprocess.run(
            [program, "run", "--accept-tos", "--dns", "cloudflare", "--dns.propagation.wait", "30s",
             "--no-random-sleep", "--log.format", "text"], cwd="/", timeout=LEGO_SECONDS, text=True,
            stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
            env=clean_environment(LEGO_PATH=str(folder), LEGO_DOMAINS=name, LEGO_CERT_NAME="domain",
                                  CLOUDFLARE_DNS_API_TOKEN_FILE=str(installation.settings.dns_token_file)))
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise Problem(f"lego did not run: {type(exc).__name__}") from None
    _log(installation, done.stdout, (name, token))
    if done.returncode:
        raise Problem("the authority gave no certificate for the domain. See run/certificates.log")
    made = folder / "certificates"
    try:
        content = (made / "domain.crt").read_bytes() + b"\n" + (made / "domain.key").read_bytes()
    except OSError:
        raise Problem("lego left no certificate") from None
    _put(installation, name, content)


def _token(path):
    try:
        mode, content = path.stat().st_mode, path.read_text(encoding="ascii").strip()
    except (OSError, UnicodeDecodeError):
        raise Problem(f"cannot read the DNS token in {path}") from None
    if mode & 0o077:
        raise Problem(f"other users can use the DNS token. Run: chmod 600 {path}")
    if not re.fullmatch(r"[A-Za-z0-9_-]{20,200}", content):
        raise Problem(f"{path} does not hold one token and nothing else")
    return content


def _lego(installation):
    """The program, downloaded once for each version. It counts only after its checksum was right."""
    program = proxy.folder(installation) / f"lego-{LEGO}"
    if program.exists():
        return program
    if platform.machine() != "x86_64":
        raise Problem("the pinned lego is for x86_64 only")
    say("downloading lego, which asks for certificates")
    try:
        with urllib.request.urlopen(LEGO_URL, timeout=60) as answer:
            archive = answer.read()
    except OSError as exc:
        raise Problem(f"lego could not be downloaded: {type(exc).__name__}") from None
    if hashlib.sha256(archive).hexdigest() != LEGO_SHA256:
        raise Problem("the download of lego has another checksum, so it was thrown away")
    with tarfile.open(fileobj=io.BytesIO(archive)) as packed:
        inside = packed.extractfile("lego")
        content = inside.read() if inside else b""
    unfinished = program.with_suffix(".new")
    unfinished.unlink(missing_ok=True)
    with open(os.open(unfinished, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o700), "wb") as file:
        file.write(content)
        file.flush()
        os.fsync(file.fileno())
    os.replace(unfinished, program)
    return program


# --- What others may read ------------------------------------------------------------------------

def _log(installation, said, secrets):
    """Keep what a program said, without the names, the token and the addresses in the tailnet."""
    for secret in secrets:
        labels = secret.split(".")
        # `lego` names the zone too, which is the end of the domain.
        for text in [".".join(labels[start:]) for start in range(max(1, len(labels) - 1))]:
            said = re.sub(re.escape(text), "<hidden>", said, flags=re.IGNORECASE)
    said = re.sub(r"[\w.-]+\.ts\.net\b|\b100\.\d+\.\d+\.\d+\b|\bfd7a:[0-9a-f:]+", "<hidden>", said, flags=re.IGNORECASE)
    path = installation.run / "certificates.log"
    with open(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600), "a", encoding="utf-8") as file:
        file.write(f"{datetime.now().astimezone().isoformat(timespec='seconds')}\n{said[-20_000:].rstrip()}\n")


def _leads_elsewhere(domain, addresses):
    """What is wrong with the DNS record of the domain, as this PC sees it, or None."""
    try:
        found = _addresses_of(domain)
    except OSError:
        return "this PC finds no address for the domain. The DNS record is missing, or the router drops the answer"
    if not found & set(addresses):
        return "the DNS record of the domain does not hold the Tailscale address of this PC"
    return None


def _addresses_of(domain):
    return {entry[4][0] for entry in socket.getaddrinfo(domain, 443, type=socket.SOCK_STREAM)}
