"""Synthetic file-backed storage comparison. No application or household database is opened."""

import json
import random
import sqlite3
import struct
import tempfile
import threading
import time
import zlib
from pathlib import Path


def png_fixture():
    rng = random.Random(42)
    width = height = 512
    pixels = b"".join(b"\0" + rng.randbytes(width * 3) for _ in range(height))
    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(pixels)) + chunk(b"IEND", b"")


def fixtures():
    image = png_fixture()
    for i in range(40):
        yield f"page-{i}".encode() + (b"<p>Simmer for ten minutes. Add salt.</p>" * 2500)
    for i in range(8):
        yield image + str(i).encode()
    for i in range(40):
        yield json.dumps({"run": i, "events": [{"stage": "extract", "text": "source line", "n": j}
                                             for j in range(1000)]}).encode()


def measure(root, payloads, external):
    root.mkdir()
    db = root / "data.sqlite"
    c = sqlite3.connect(db)
    c.execute("CREATE TABLE sources (id INTEGER PRIMARY KEY, data BLOB, path TEXT)")
    c.execute("CREATE TABLE writes (value TEXT)")
    c.commit()
    ready, finished = threading.Event(), threading.Event()
    delays = []
    def writer():
        with sqlite3.connect(db, timeout=10) as other:
            ready.set()
            while not finished.is_set():
                started = time.perf_counter()
                other.execute("INSERT INTO writes VALUES ('fixture')")
                other.commit()
                delays.append((time.perf_counter() - started) * 1000)
                time.sleep(0.001)
    thread = threading.Thread(target=writer)
    thread.start()
    ready.wait()
    start = time.perf_counter()
    try:
        for i, raw in enumerate(payloads):
            compressed = zlib.compress(raw)
            if external:
                name = f"source-{i}.z"
                (root / name).write_bytes(compressed)
                c.execute("INSERT INTO sources VALUES (?, NULL, ?)", (i, name))
            else:
                c.execute("INSERT INTO sources VALUES (?, ?, NULL)", (i, compressed))
            c.commit()
    finally:
        finished.set()
        thread.join()
    capture_ms = (time.perf_counter() - start) * 1000
    start = time.perf_counter()
    with sqlite3.connect(root / "backup.sqlite") as backup:
        c.backup(backup)
    if external:
        import shutil
        for path in root.glob("source-*.z"):
            shutil.copy2(path, root / ("backup-" + path.name))
    backup_ms = (time.perf_counter() - start) * 1000
    start = time.perf_counter()
    with sqlite3.connect(root / "backup.sqlite") as backup, sqlite3.connect(root / "restored.sqlite") as restored:
        backup.backup(restored)
        for i, blob, name in restored.execute("SELECT * FROM sources"):
            data = (root / ("backup-" + name)).read_bytes() if external else blob
            assert zlib.decompress(data) == payloads[i]
    restore_ms = (time.perf_counter() - start) * 1000
    size = db.stat().st_size + sum(p.stat().st_size for p in root.glob("source-*.z"))
    c.close()
    return {"bytes": size, "capture_ms": round(capture_ms, 2), "backup_ms": round(backup_ms, 2),
            "restore_verify_ms": round(restore_ms, 2), "concurrent_writes": len(delays),
            "concurrent_write_p95_ms": round(sorted(delays)[int((len(delays)-1)*0.95)], 2),
            "concurrent_write_max_ms": round(max(delays), 2)}


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="stockpot-storage-bench-") as directory:
        payloads = list(fixtures())
        root = Path(directory)
        print(json.dumps({"fixture": "40 pages, 8 PNGs, 40 traces; seed 42",
                          "sqlite": measure(root / "sqlite", payloads, False),
                          "external_files": measure(root / "files", payloads, True)}, indent=2))
