#!/usr/bin/env python3
"""Fail closed on private files, common personal identifiers and Gitleaks findings."""

import fnmatch
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path, PurePosixPath

MAX_BLOB_BYTES = 5_000_000
ALLOWED_MODES = {"100644", "100755"}


def git(*args):
    return subprocess.check_output(["git", *args])


class BatchBlobReader:
    """Stream git blobs through a single persistent `git cat-file --batch` subprocess."""

    def __init__(self):
        self._proc = None

    def __enter__(self):
        self._proc = subprocess.Popen(
            ["git", "cat-file", "--batch"],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
        )
        return self

    def read(self, blob):
        if self._proc is None or self._proc.stdin is None or self._proc.stdout is None:
            raise OSError("Batch blob reader is not open.")
        self._proc.stdin.write(f"{blob}\n".encode())
        self._proc.stdin.flush()
        header = self._proc.stdout.readline()
        if not header:
            raise ValueError("Unexpected EOF while reading git blob header.")
        parts = header.decode().split()
        if len(parts) != 3 or parts[1] != "blob":
            raise ValueError("Unexpected git object while reading blob.")
        size = int(parts[2])
        if size > MAX_BLOB_BYTES:
            raise ValueError("File over 5 MB requires manual privacy review.")
        data = self._proc.stdout.read(size)
        if len(data) != size:
            raise ValueError("Unexpected EOF while reading git blob payload.")
        trailing = self._proc.stdout.read(1)
        if trailing != b"\n":
            raise ValueError("Malformed git blob delimiter.")
        return data

    def __exit__(self, exc_type, exc_val, exc_tb):
        proc = self._proc
        self._proc = None
        if proc is None:
            return False
        if exc_type is not None:
            if proc.stdin is not None:
                try:
                    proc.stdin.close()
                except OSError:
                    pass
            proc.terminate()
            if proc.stdout is not None:
                try:
                    proc.stdout.close()
                except OSError:
                    pass
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait()
            return False
        if proc.stdin is not None:
            proc.stdin.close()
        if proc.stdout is not None:
            proc.stdout.close()
        returncode = proc.wait()
        if returncode != 0:
            raise subprocess.CalledProcessError(returncode, proc.args)
        return False


def blocked_path(name):
    parts = PurePosixPath(name).parts
    private_dirs = {
        "data",
        "outputs",
        "backups",
        "exports",
        "imports",
        "private",
        "secrets",
        ".agents",
        ".codex",
        "node_modules",
        ".venv",
        "__pycache__",
    }
    if {part.lower() for part in parts} & private_dirs or name.lower().startswith(
        ("forecasting/models/", "design/")
    ):
        return True
    base = parts[-1].lower()
    if base.startswith((".env", "credentials", "service-account")):
        return True
    if name == "forecasting/portfolio.example.csv":
        return False
    return any(
        fnmatch.fnmatch(base, pattern)
        for pattern in (
            "*.csv",
            "*.pdf",
            "*.ofx",
            "*.qfx",
            "*.qif",
            "*.sqlite*",
            "*.db",
            "*.db-*",
            "*.vault*",
            "*.pem",
            "*.key",
            "*.p12",
            "*.pfx",
            "*.keystore",
            "*.jks",
            "*.zip",
            "*.tar",
            "*.gz",
            "*.7z",
            "*.xlsx",
            "*.docx",
        )
    )


def personal_text(text):
    # Public documentation examples and GitHub's masked author address are permitted.
    for match in re.finditer(r"[\w.+%-]+@([\w.-]+\.[A-Za-z]{2,})", text):
        if match.group(0) == "128x128@2x.png":  # Standard retina icon filename.
            continue
        domain = match.group(1).lower()
        if domain not in {
            "example.com",
            "example.org",
            "example.net",
            "users.noreply.github.com",
        }:
            return True
    if re.search(r"/(?:Users|home)/[A-Za-z0-9_.-]+/", text):
        return True
    # Italian tax codes and IBANs (including display spaces).
    if re.search(
        r"\b[A-Z]{6}[0-9]{2}[A-Z][0-9]{2}[A-Z][0-9]{3}[A-Z]\b", text, re.IGNORECASE
    ):
        return True
    for match in re.finditer(
        r"\b[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]){11,30}\b", text, re.IGNORECASE
    ):
        iban = match.group().replace(" ", "").upper()
        if not 15 <= len(iban) <= 34:
            continue
        digits = "".join(
            str(ord(c) - 55) if c.isalpha() else c for c in iban[4:] + iban[:4]
        )
        if int(digits) % 97 == 1:
            return True
    return False


def _record_entry(blobs, name, mode_bits, blob):
    if blocked_path(name):
        raise ValueError(
            "Private or generated file detected. Remove it from the index/history."
        )
    if mode_bits not in ALLOWED_MODES:
        raise ValueError(
            "Symlink, submodule or unresolved entry requires manual privacy review."
        )
    outside_icons = not name.startswith("src-tauri/icons/")
    blobs[blob] = blobs.get(blob, False) or outside_icons


def _collect_staged_blobs():
    blobs: dict[str, bool] = {}
    rows = git("ls-files", "--stage", "-z")
    for row in rows.split(b"\0"):
        if not row:
            continue
        header, raw_name = row.split(b"\t", 1)
        mode_bits, blob = header.decode().split()[:2]
        _record_entry(blobs, os.fsdecode(raw_name), mode_bits, blob)
    return blobs


def _collect_push_blobs(tips):
    blobs: dict[str, bool] = {}
    raw = git(
        "log",
        "--raw",
        "--no-abbrev",
        "--no-renames",
        "-z",
        "--format=",
        "--root",
        "-m",
        *tips,
    )
    tokens = raw.split(b"\0")
    idx = 0
    while idx < len(tokens):
        meta = tokens[idx].lstrip(b"\n")
        idx += 1
        if not meta:
            continue
        if idx >= len(tokens):
            raise ValueError("Malformed git log output.")
        raw_name = tokens[idx]
        idx += 1
        if not meta.startswith(b":"):
            raise ValueError("Unexpected git log record.")
        fields = meta[1:].decode().split()
        if len(fields) != 5:
            raise ValueError("Malformed git log metadata.")
        _, mode_bits, _, blob, status = fields
        if status.startswith("D"):
            continue
        _record_entry(blobs, os.fsdecode(raw_name), mode_bits, blob)
    return blobs


def scan(mode):
    if not shutil.which("gitleaks"):
        raise ValueError(
            "Install Gitleaks before committing or pushing (macOS: brew install gitleaks)."
        )
    if mode == "staged":
        blobs = _collect_staged_blobs()
    elif mode == "push":
        # Scan every ancestor, including intermediate commits that later delete data.
        tips = []
        if not sys.stdin.isatty():
            for line in sys.stdin:
                fields = line.split()
                if len(fields) == 4 and set(fields[1]) != {"0"}:
                    tips.append(fields[1])
        if not tips:
            tips = ["--all"]
        blobs = _collect_push_blobs(tips)
    else:
        raise ValueError("Expected staged or push.")
    with tempfile.TemporaryDirectory(prefix="orizzonte-privacy-") as temporary:
        root = Path(temporary)
        # Owner-only directory; no personal data or secret values are printed.
        if blobs:
            with BatchBlobReader() as reader:
                for blob, outside_icons in blobs.items():
                    data = reader.read(blob)
                    if b"\0" in data:
                        if outside_icons:
                            raise ValueError(
                                "Binary file outside application icons requires manual privacy review."
                            )
                    else:
                        try:
                            text = data.decode("utf-8")
                        except UnicodeDecodeError:
                            raise ValueError(
                                "Non-UTF-8 file requires manual privacy review."
                            ) from None
                        if personal_text(text):
                            raise ValueError(
                                "Possible personal identifier detected. Use synthetic examples instead."
                            )
                    # Flatten paths and preserve every unique blob, including deleted historical files.
                    (root / blob).write_bytes(data)
        result = subprocess.run(
            [
                "gitleaks",
                "dir",
                str(root),
                "--config",
                str(Path(__file__).resolve().parent.parent / ".gitleaks.toml"),
                "--redact",
                "--no-banner",
                "--timeout",
                "120",
            ],
            capture_output=True,
            check=False,
        )
        if result.returncode:
            raise ValueError(
                "Gitleaks detected a secret or could not complete. Review locally with redacted output."
            )
    print(
        "Privacy check passed: private paths, common personal identifiers and secrets."
    )


if __name__ == "__main__":
    try:
        scan(sys.argv[1] if len(sys.argv) > 1 else "staged")
    except (ValueError, subprocess.CalledProcessError, OSError) as error:
        print(f"Privacy check BLOCKED: {error}", file=sys.stderr)
        sys.exit(1)
