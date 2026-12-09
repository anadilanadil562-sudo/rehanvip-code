#!/usr/bin/env python3
"""
REHANVIP CODE — coding AI powered by Google AI Studio (Gemini).

Zero-dependency backend: only the Python standard library is required.
It serves the web UI, stores provider settings locally and proxies streaming
requests to the Google Generative Language API.

Run:
    cd backend && python3 app/main.py
Then open http://127.0.0.1:8000
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import io
import json
import mimetypes
import os
import re
import secrets
import ssl
import threading
import time
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib import error, request
from urllib.parse import quote, unquote, urlparse

ROOT = Path(__file__).resolve().parents[2]
WEB_DIR = ROOT / "web"
DATA_DIR = ROOT / "data"
SETTINGS_FILE = DATA_DIR / "settings.json"
USERS_FILE = DATA_DIR / "users.json"
PAYMENTS_FILE = DATA_DIR / "payments.json"
SECRET_FILE = DATA_DIR / "secret.key"
ADMIN_TOKEN_FILE = DATA_DIR / "admin-token.txt"
# Files that hold real user state. On free hosts these are mirrored to a private
# GitHub data repo so accounts/coins survive redeploys and sleep/wake cycles.
SYNC_FILES = {"users.json", "payments.json"}
SESSION_COOKIE = "rv_session"
SESSION_TTL = 30 * 24 * 3600
_users_lock = threading.Lock()
_payments_lock = threading.Lock()

PORT = int(os.environ.get("PORT", "8000"))
HOST = os.environ.get("HOST", "127.0.0.1")

API_BASE = "https://generativelanguage.googleapis.com/v1beta"
KEY_ENV_NAMES = ("GEMINI_API_KEY", "GOOGLE_API_KEY", "GOOGLE_AI_STUDIO_API_KEY")

# 7 curated Gemini models (December 2026 lineup).
# Fastest, most reliable free-tier models are listed first.
MODELS = [
    {
        "id": "gemini-3.5-flash-lite",
        "label": "Gemini 3.5 Flash-Lite",
        "tag": "Fastest · recommended",
        "desc": "Fastest, most cost-effective model for high-throughput work.",
    },
    {
        "id": "gemini-3.1-flash-lite",
        "label": "Gemini 3.1 Flash-Lite",
        "tag": "Light",
        "desc": "Frontier-class quality at a fraction of the cost.",
    },
    {
        "id": "gemini-4-hydrogen",
        "label": "Gemini 4 Hydrogen",
        "tag": "Daily driver",
        "desc": "Cutting-edge everyday coding and agentic workflows at high speed.",
    },
    {
        "id": "gemini-4-neon",
        "label": "Gemini 4 Neon",
        "tag": "Frontier",
        "desc": "Frontier intelligence with fast end-to-end task completion.",
    },
    {
        "id": "gemini-4-carbon",
        "label": "Gemini 4 Carbon",
        "tag": "Best reasoning",
        "desc": "Strongest model for complex software engineering and deep debugging.",
    },
    {
        "id": "gemini-3.8-flash",
        "label": "Gemini 3.8 Flash",
        "tag": "Stable",
        "desc": "Previous-generation Flash for software engineering and agents.",
    },
    {
        "id": "gemini-3.6-flash",
        "label": "Gemini 3.6 Flash",
        "tag": "Balanced",
        "desc": "Balanced speed and multimodal capability for general tasks.",
    },
]
MODEL_IDS = {m["id"] for m in MODELS}
MODEL_BY_ID = {m["id"]: m for m in MODELS}
DEFAULT_MODEL = "gemini-3.5-flash-lite"

# Plan order + per-plan model access. Each model lists the cheapest plan that
# unlocks it; every higher plan inherits all lower-plan models.
PLAN_RANK = {"free": 0, "starter": 1, "pro": 2, "max": 3, "annual": 4}
MODEL_MIN_PLAN = {
    "gemini-3.5-flash-lite": "free",      # 1 model  → Free
    "gemini-3.1-flash-lite": "starter",  # 3 models → Starter+
    "gemini-3.6-flash": "starter",
    "gemini-3.8-flash": "pro",           # 5 models → Pro+
    "gemini-4-hydrogen": "pro",
    "gemini-4-neon": "max",              # 7 models → Max / Annual
    "gemini-4-carbon": "max",
}
for _model in MODELS:
    _min_plan = MODEL_MIN_PLAN.get(_model["id"], "max")
    _model["minPlan"] = _min_plan
    _model["minRank"] = PLAN_RANK[_min_plan]
    _model["free"] = _min_plan == "free"
    _model["premium"] = _min_plan != "free"


def best_model_for_rank(rank: int) -> str:
    """Highest-tier model a plan rank can use (MODELS is ordered low → high)."""
    allowed = [m["id"] for m in MODELS if int(m.get("minRank") or 0) <= rank]
    return allowed[-1] if allowed else DEFAULT_MODEL


# Coin-based plans. Free = monthly refill, paid = coins added on activation.
CHAT_COIN_COST = 1
BUILD_COIN_COST = 2
FREE_REFRESH_SECONDS = 30 * 24 * 3600
DAILY_COINS = 100
DAILY_DAYS = 7
DAY = 24 * 3600

PLANS = {
    "free": {"id": "free", "name": "Free", "price": 0, "months": 0, "coins": 20, "label": "monthly"},
    "starter": {"id": "starter", "name": "Starter", "price": 199, "months": 1, "coins": 300, "label": "1 month"},
    "pro": {"id": "pro", "name": "Pro", "price": 399, "months": 3, "coins": 1200, "label": "3 months"},
    "max": {"id": "max", "name": "Max", "price": 799, "months": 6, "coins": 3000, "label": "6 months"},
    "annual": {"id": "annual", "name": "Annual", "price": 1199, "months": 12, "coins": 8000, "label": "12 months"},
}
PAID_PLANS = {k: v for k, v in PLANS.items() if v["price"] > 0}
FREE_PLAN = PLANS["free"]

# In-memory preview store: lets the UI open a generated project in a real
# browser tab where relative links (about.html, style.css, app.js) work.
PREVIEW_STORE: dict[str, dict] = {}
PREVIEW_LOCK = threading.Lock()
PREVIEW_TTL = 60 * 60
PREVIEW_MAX_FILES = 200
PREVIEW_MAX_BYTES = 25 * 1024 * 1024


def preview_clean_files(raw) -> dict[str, str]:
    files: dict[str, str] = {}
    total = 0
    if not isinstance(raw, list):
        return files
    for item in raw[:PREVIEW_MAX_FILES]:
        if not isinstance(item, dict):
            continue
        name = str(item.get("path") or "").replace("\\", "/").lstrip("/")
        parts = name.split("/")
        if not name or ".." in parts or len(name) > 200:
            continue
        content = str(item.get("content") or "")
        total += len(content)
        if total > PREVIEW_MAX_BYTES:
            break
        files[name] = content
    return files


def preview_purge() -> None:
    now = time.time()
    for key in [k for k, v in PREVIEW_STORE.items() if now - v.get("ts", 0) > PREVIEW_TTL]:
        PREVIEW_STORE.pop(key, None)


# --------------------------------------------------------------------------- #
# ZIP / project upload
# --------------------------------------------------------------------------- #

UPLOAD_MAX_BYTES = 30 * 1024 * 1024
UPLOAD_MAX_FILES = 600
UPLOAD_MAX_FILE_BYTES = 4 * 1024 * 1024
UPLOAD_MAX_TOTAL_TEXT = 25 * 1024 * 1024
UPLOAD_IGNORE_DIRS = {
    "__macosx", ".git", ".svn", ".hg", "node_modules", ".cache", ".next",
    ".nuxt", ".svelte-kit", "venv", ".venv", "__pycache__", ".pytest_cache",
}


class UploadError(Exception):
    pass


def _decode_text_file(raw: bytes) -> str | None:
    """Return text for source files, None for binary assets."""
    if not raw:
        return ""
    if b"\x00" in raw[:2000]:
        return None
    try:
        return raw.decode("utf-8")
    except UnicodeDecodeError:
        pass
    try:
        text = raw.decode("latin-1")
    except Exception:
        return None
    sample = text[:4000]
    printable = sum(1 for ch in sample if ch.isprintable() or ch in "\n\r\t")
    if sample and printable / max(1, len(sample)) < 0.9:
        return None
    return text


def _safe_rel_path(name: str) -> str:
    name = (name or "").replace("\\", "/").lstrip("/")
    parts = [part for part in name.split("/") if part not in ("", ".")]
    if not parts or ".." in parts or len(name) > 240:
        return ""
    return "/".join(parts)


def _flatten_root(files: dict[str, str]) -> dict[str, str]:
    """If the zip contains one top-level folder, move its contents up."""
    if not files:
        return files
    roots = {path.split("/")[0] for path in files if "/" in path}
    if len(roots) != 1:
        return files
    root = next(iter(roots))
    if any(not path.startswith(root + "/") for path in files):
        return files
    stripped = {path[len(root) + 1:]: content for path, content in files.items()}
    return stripped or files


def extract_zip_bytes(data: bytes) -> dict:
    if not data:
        raise UploadError("ZIP file khali hai.")
    if len(data) > UPLOAD_MAX_BYTES:
        raise UploadError("ZIP 30MB se bada hai — chhota project upload karein.")
    try:
        archive = zipfile.ZipFile(io.BytesIO(data))
    except zipfile.BadZipFile:
        raise UploadError("Yeh valid ZIP file nahi hai.") from None

    files: dict[str, str] = {}
    skipped = 0
    total = 0
    with archive:
        infos = [item for item in archive.infolist() if not item.is_dir()]
        if len(infos) > UPLOAD_MAX_FILES:
            skipped += len(infos) - UPLOAD_MAX_FILES
            infos = infos[:UPLOAD_MAX_FILES]
        for info in infos:
            rel = _safe_rel_path(info.filename)
            if not rel:
                skipped += 1
                continue
            parts = rel.lower().split("/")
            if any(part in UPLOAD_IGNORE_DIRS for part in parts[:-1]):
                skipped += 1
                continue
            if parts[-1] in (".ds_store", "thumbs.db", "desktop.ini"):
                skipped += 1
                continue
            if info.file_size > UPLOAD_MAX_FILE_BYTES:
                skipped += 1
                continue
            try:
                raw = archive.read(info)
            except Exception:
                skipped += 1
                continue
            text = _decode_text_file(raw)
            if text is None:
                skipped += 1
                continue
            total += len(text)
            if total > UPLOAD_MAX_TOTAL_TEXT:
                break
            files[rel] = text

    files = _flatten_root(files)
    return {"files": files, "skipped": skipped}


def pick_entry(files: dict[str, str]) -> str:
    if not files:
        return ""
    for name in ("index.html", "index.htm", "public/index.html", "src/index.html"):
        if name in files:
            return name
    pages = sorted((p for p in files if re.search(r"\.html?$", p, re.I)), key=len)
    return pages[0] if pages else next(iter(files))


# --------------------------------------------------------------------------- #
# Deploy to static hosting providers (token based, nothing is stored server-side)
# --------------------------------------------------------------------------- #

DEPLOY_PROVIDERS = ("netlify", "vercel", "github")
GITHUB_ACCEPT = "application/vnd.github+json"


class DeployError(Exception):
    def __init__(self, message: str, status: int = 502):
        super().__init__(message)
        self.status = status


def _deploy_http(method: str, url: str, token: str, payload=None, raw=None,
                 content_type: str = "application/json", timeout: int = 120,
                 accept: str = "application/json"):
    headers = {
        "Authorization": "Bearer " + token,
        "User-Agent": "RehanVipCode/1.0",
        "Accept": accept,
    }
    data = raw
    if payload is not None:
        data = json.dumps(payload).encode("utf-8")
        content_type = "application/json"
    if data is not None:
        headers["Content-Type"] = content_type
    req = request.Request(url, data=data, headers=headers, method=method)
    context = ssl.create_default_context()
    try:
        with request.urlopen(req, timeout=timeout, context=context) as response:
            body = response.read()
    except error.HTTPError as exc:
        body = exc.read()
        detail = ""
        try:
            parsed = json.loads(body.decode("utf-8", "replace"))
            if isinstance(parsed, dict):
                detail = str(parsed.get("message") or parsed.get("error") or "")
                errors = parsed.get("errors")
                if isinstance(errors, list) and errors:
                    first = errors[0]
                    detail += " " + str(first.get("message") if isinstance(first, dict) else first)
        except Exception:
            detail = body.decode("utf-8", "replace")[:240]
        if exc.code in (401, 403):
            detail = (detail + " — token galat/expire hai ya permission nahi hai.").strip(" —")
        raise DeployError(f"Provider HTTP {exc.code}: {detail or 'request fail'}", exc.code) from None
    except error.URLError as exc:
        raise DeployError(f"Hosting server se connect nahi hua: {exc.reason}", 502) from None
    except TimeoutError:
        raise DeployError("Hosting server ne time out kar diya — dobara try karein.", 504) from None
    try:
        return json.loads(body.decode("utf-8", "replace") or "{}")
    except json.JSONDecodeError:
        return {"raw": body.decode("utf-8", "replace")[:400]}


def _slug(value: str, fallback: str = "rehanvip-site") -> str:
    slug = re.sub(r"[^a-z0-9-]+", "-", str(value or "").lower()).strip("-")
    slug = re.sub(r"-{2,}", "-", slug)[:50].strip("-")
    return slug or fallback


def _project_zip(files: dict[str, str]) -> bytes:
    archive = io.BytesIO()
    with zipfile.ZipFile(archive, "w", zipfile.ZIP_DEFLATED) as output:
        for path, content in files.items():
            output.writestr(path, content)
        output.writestr(".rehanvip/deploy.txt", "Deployed with REHANVIP CODE\n")
    return archive.getvalue()


def deploy_verify(provider: str, token: str) -> dict:
    if provider == "netlify":
        data = _deploy_http("GET", "https://api.netlify.com/api/v1/user", token)
        account = data.get("full_name") or data.get("email") or data.get("name") or "Netlify user"
        return {"provider": provider, "account": account}
    if provider == "vercel":
        data = _deploy_http("GET", "https://api.vercel.com/v2/user", token)
        user = data.get("user") if isinstance(data.get("user"), dict) else {}
        account = user.get("username") or user.get("email") or "Vercel user"
        return {"provider": provider, "account": account}
    if provider == "github":
        data = _deploy_http("GET", "https://api.github.com/user", token, accept=GITHUB_ACCEPT)
        login = data.get("login") or "GitHub user"
        return {"provider": provider, "account": login, "login": data.get("login") or ""}
    raise DeployError("Unknown hosting provider.", 400)


def deploy_netlify(token: str, files: dict[str, str], site_id: str = "", site_name: str = "") -> dict:
    if not site_id:
        payload = {"name": _slug(site_name)} if site_name else {}
        try:
            site = _deploy_http("POST", "https://api.netlify.com/api/v1/sites", token, payload)
        except DeployError as exc:
            # Site name already taken or invalid — let Netlify pick a free name.
            if exc.status not in (400, 422) or not payload:
                raise
            site = _deploy_http("POST", "https://api.netlify.com/api/v1/sites", token, {})
        site_id = str(site.get("id") or "")
        if not site_id:
            raise DeployError("Netlify site ban nahi payi. Token permission check karein.")
    archive = _project_zip(files)
    deploy_url = f"https://api.netlify.com/api/v1/sites/{quote(site_id, safe='')}/deploys"
    try:
        deploy = _deploy_http("POST", deploy_url, token, raw=archive,
                              content_type="application/zip", timeout=180)
    except DeployError as exc:
        if exc.status != 404:
            raise
        site = _deploy_http("POST", "https://api.netlify.com/api/v1/sites", token, {})
        site_id = str(site.get("id") or "")
        deploy = _deploy_http("POST", f"https://api.netlify.com/api/v1/sites/{quote(site_id, safe='')}/deploys",
                              token, raw=archive, content_type="application/zip", timeout=180)
    url = deploy.get("deploy_ssl_url") or deploy.get("ssl_url") or deploy.get("deploy_url") or ""
    return {
        "provider": "netlify",
        "url": url,
        "siteId": site_id,
        "deployId": deploy.get("id") or "",
        "state": deploy.get("state") or "uploaded",
        "note": "Netlify par deploy ho gaya. Link live hai.",
    }


def deploy_vercel(token: str, files: dict[str, str], project_name: str = "") -> dict:
    name = _slug(project_name)
    payload = {
        "name": name,
        "target": "production",
        "files": [
            {"file": path, "data": base64.b64encode(content.encode("utf-8")).decode("ascii")}
            for path, content in files.items()
        ],
    }
    data = _deploy_http("POST", "https://api.vercel.com/v13/deployments", token, payload, timeout=180)
    url = str(data.get("url") or "")
    if not url:
        raise DeployError("Vercel ne deployment URL nahi di. Token/project settings check karein.")
    if not url.startswith("http"):
        url = "https://" + url
    return {
        "provider": "vercel",
        "url": url,
        "project": name,
        "deployId": data.get("id") or "",
        "note": "Vercel par deploy ho gaya. Pehli baar build hone me thoda time lag sakta hai.",
    }


def deploy_github(token: str, files: dict[str, str], repo_name: str = "") -> dict:
    user = _deploy_http("GET", "https://api.github.com/user", token, accept=GITHUB_ACCEPT)
    login = str(user.get("login") or "")
    if not login:
        raise DeployError("GitHub account nahi mila. Token check karein.")
    repo = _slug(repo_name or "rehanvip-site")
    existing = None
    try:
        existing = _deploy_http("GET", f"https://api.github.com/repos/{login}/{repo}", token, accept=GITHUB_ACCEPT)
    except DeployError as exc:
        if exc.status != 404:
            raise
    if not existing:
        existing = _deploy_http(
            "POST", "https://api.github.com/user/repos", token,
            {"name": repo, "private": False, "auto_init": True},
            accept=GITHUB_ACCEPT,
        )
    branch = str(existing.get("default_branch") or "main")
    pushed = 0
    for path, content in list(files.items())[:60]:
        encoded = quote(path, safe="/")
        file_url = f"https://api.github.com/repos/{login}/{repo}/contents/{encoded}"
        existing_file = None
        try:
            existing_file = _deploy_http("GET", file_url, token, accept=GITHUB_ACCEPT)
        except DeployError as exc:
            if exc.status != 404:
                raise
        payload = {
            "message": "Deploy from REHANVIP CODE",
            "content": base64.b64encode(content.encode("utf-8")).decode("ascii"),
            "branch": branch,
        }
        if isinstance(existing_file, dict) and existing_file.get("sha"):
            payload["sha"] = existing_file["sha"]
        _deploy_http("PUT", file_url, token, payload, accept=GITHUB_ACCEPT)
        pushed += 1
    pages_payload = {"source": {"branch": branch, "path": "/"}}
    try:
        _deploy_http("POST", f"https://api.github.com/repos/{login}/{repo}/pages",
                     token, pages_payload, accept=GITHUB_ACCEPT)
    except DeployError as exc:
        if exc.status in (409, 422):
            _deploy_http("PUT", f"https://api.github.com/repos/{login}/{repo}/pages",
                         token, pages_payload, accept=GITHUB_ACCEPT)
        else:
            raise
    host = login.lower() + ".github.io"
    url = f"https://{host}" + ("/" if repo.lower() == host else f"/{repo}/")
    return {
        "provider": "github",
        "url": url,
        "repo": f"{login}/{repo}",
        "branch": branch,
        "files": pushed,
        "note": "GitHub Pages deploy ho gaya — live hone me 1-2 minute lag sakte hain.",
    }


SYSTEM_PROMPT = """You are REHANVIP CODE, an expert AI coding assistant powered by Google AI Studio.
You are precise, practical and friendly. Reply in the same language the user writes in
(Hinglish, Hindi or English). Never invent APIs, files or results.

You help with: writing code, fixing bugs, reviewing code, explaining errors, planning
architecture, refactoring, tests, SQL, shell, and complete web/app projects.

When you create or modify project files, ALWAYS use this exact format for every file:

===FILE: relative/path.ext===
```language
file contents here
```

Rules for files:
- Put the marker on its own line immediately before the code fence.
- Use clean relative paths such as index.html, styles.css, src/app.js.
- Never use absolute paths, "..", or placeholder names like "path/to/file".
- Every web project should include a runnable index.html.
- Write complete file contents, not diffs, unless the user explicitly asks for a diff.
- After the file blocks, add a short summary and how to run the project.

If the user only asks a question, answer normally without the ===FILE:=== markers.
Keep markdown clean and use fenced code blocks with a language tag."""

MODE_PROMPTS = {
    "build": "The user is in BUILD mode. For any app, website or component request, output complete project files using the ===FILE:=== format, then a short run guide.",
    "chat": "The user is in CHAT mode. Answer, explain and review code. Only output files when the user clearly asks to create or change files.",
}

_settings_lock = threading.Lock()


# --------------------------------------------------------------------------- #
# Settings
# --------------------------------------------------------------------------- #

def _env_api_key() -> str:
    for name in KEY_ENV_NAMES:
        value = (os.environ.get(name) or "").strip()
        if value:
            return value
    return ""


def default_settings() -> dict:
    return {"api_key": "", "model": DEFAULT_MODEL, "temperature": 0.4, "max_tokens": 16384}


def load_settings() -> dict:
    with _settings_lock:
        data = default_settings()
        try:
            if SETTINGS_FILE.exists():
                stored = json.loads(SETTINGS_FILE.read_text("utf-8"))
                if isinstance(stored, dict):
                    data.update(stored)
        except Exception:
            pass
        return data


def save_settings(data: dict) -> None:
    with _settings_lock:
        DATA_DIR.mkdir(parents=True, exist_ok=True)
        tmp = SETTINGS_FILE.with_suffix(".tmp")
        tmp.write_text(json.dumps(data, indent=2), "utf-8")
        try:
            os.chmod(tmp, 0o600)
        except OSError:
            pass
        tmp.replace(SETTINGS_FILE)


def active_api_key() -> str:
    return _env_api_key() or str(load_settings().get("api_key") or "").strip()


def mask_key(key: str) -> str:
    if not key:
        return ""
    if len(key) <= 8:
        return "•" * len(key)
    return f"{key[:4]}••••••{key[-4:]}"


def public_settings() -> dict:
    settings = load_settings()
    key = active_api_key()
    return {
        "configured": bool(key),
        "managedByEnv": bool(_env_api_key()),
        "maskedKey": mask_key(key),
        "model": settings.get("model") if settings.get("model") in MODEL_IDS else DEFAULT_MODEL,
        "defaultModel": DEFAULT_MODEL,
        "models": MODELS,
        "docs": "https://aistudio.google.com/app/apikey",
    }


# --------------------------------------------------------------------------- #
# Accounts (local email + password, hashed with PBKDF2)
# --------------------------------------------------------------------------- #

_secret_lock = threading.Lock()
_secret_cache: str | None = None


def _read_json_file(path: Path, default):
    try:
        return json.loads(path.read_text("utf-8"))
    except Exception:
        return default


def _write_private_json(path: Path, data, sync: bool = True) -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(data, indent=2), "utf-8")
    try:
        os.chmod(tmp, 0o600)
    except OSError:
        pass
    tmp.replace(path)
    if sync and path.name in SYNC_FILES:
        _schedule_sync(path.name)


# --------------------------------------------------------------------------- #
# Free-tier persistence: mirror users/payments to a PRIVATE GitHub data repo.
#
# Render's free disk is wiped on every redeploy and sleep/wake cycle. Set
#   DATA_REPO=owner/private-repo
#   DATA_REPO_TOKEN=<github token with repo scope>
# and users.json + payments.json are pulled back on boot and pushed after every
# change. Leave DATA_REPO unset for local-only use (data/ stays authoritative).
# --------------------------------------------------------------------------- #

DATA_REPO = os.environ.get("DATA_REPO", "").strip().strip("/")
DATA_REPO_TOKEN = (os.environ.get("DATA_REPO_TOKEN") or os.environ.get("GH_TOKEN") or "").strip()
DATA_REPO_BRANCH = os.environ.get("DATA_REPO_BRANCH", "main").strip().strip("/") or "main"

_sync_lock = threading.Lock()
_sync_queue: set[str] = set()
_sync_event = threading.Event()
_sync_worker: threading.Thread | None = None


def sync_enabled() -> bool:
    return bool(DATA_REPO and DATA_REPO_TOKEN and "/" in DATA_REPO)


def _github(method: str, path: str, payload: dict | None = None):
    url = "https://api.github.com/repos/" + DATA_REPO + path
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    req = request.Request(
        url,
        data=data,
        headers={
            "Authorization": "Bearer " + DATA_REPO_TOKEN,
            "Accept": "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
            "User-Agent": "RehanVipCode/1.0",
        },
        method=method,
    )
    try:
        with request.urlopen(req, timeout=20, context=ssl.create_default_context()) as response:
            raw = response.read()
            return response.status, (json.loads(raw) if raw else None)
    except error.HTTPError as exc:
        raw = exc.read()
        try:
            body = json.loads(raw) if raw else None
        except Exception:
            body = None
        return exc.code, body
    except Exception:
        return 0, None


def _repo_get(name: str):
    """Return (text, sha) for a file in the data repo; (None, sha?) if absent."""
    status, body = _github("GET", "/contents/" + quote(name) + "?ref=" + quote(DATA_REPO_BRANCH, safe=""))
    if status == 200 and isinstance(body, dict):
        content = body.get("content")
        if content:
            try:
                return base64.b64decode(content).decode("utf-8"), body.get("sha")
            except Exception:
                return None, body.get("sha")
        return "", body.get("sha")
    sha = body.get("sha") if isinstance(body, dict) else None
    return None, sha


def _repo_put(name: str, text: str, sha: str | None = None) -> bool:
    payload = {
        "message": "chore(data): update " + name,
        "branch": DATA_REPO_BRANCH,
        "content": base64.b64encode(text.encode("utf-8")).decode("ascii"),
    }
    if sha:
        payload["sha"] = sha
    status, _ = _github("PUT", "/contents/" + quote(name), payload)
    if status in (200, 201):
        return True
    if status in (409, 422):
        # Stale/absent sha (remote changed or file already exists): retry with
        # a fresh sha, once.
        _remote, fresh = _repo_get(name)
        if fresh and fresh != sha:
            payload["sha"] = fresh
            status, _ = _github("PUT", "/contents/" + quote(name), payload)
            return status in (200, 201)
    return False


def sync_pull() -> None:
    """Restore users/payments from the private data repo on boot."""
    if not sync_enabled():
        return
    restored = []
    for name in sorted(SYNC_FILES):
        text, _sha = _repo_get(name)
        if text is None:
            continue
        try:
            payload = json.loads(text)
        except Exception:
            continue
        if not isinstance(payload, dict):
            continue
        try:
            _write_private_json(DATA_DIR / name, payload, sync=False)
            restored.append(name)
        except OSError:
            pass
    if restored:
        print("[sync] restored from " + DATA_REPO + ": " + ", ".join(restored), flush=True)


def _sync_loop() -> None:
    while True:
        _sync_event.wait()
        time.sleep(2.0)  # debounce bursts of writes into one commit
        with _sync_lock:
            _sync_event.clear()
            names = sorted(_sync_queue)
            _sync_queue.clear()
        for name in names:
            try:
                text = (DATA_DIR / name).read_text("utf-8")
            except OSError:
                continue
            for _attempt in range(3):
                remote, sha = _repo_get(name)
                if remote == text:
                    break
                if _repo_put(name, text, sha):
                    break
                time.sleep(1.5)


def _schedule_sync(name: str) -> None:
    if not sync_enabled():
        return
    global _sync_worker
    with _sync_lock:
        _sync_queue.add(name)
        if _sync_worker is None or not _sync_worker.is_alive():
            _sync_worker = threading.Thread(target=_sync_loop, name="data-sync", daemon=True)
            _sync_worker.start()
    _sync_event.set()


def load_users() -> dict:
    with _users_lock:
        data = _read_json_file(USERS_FILE, {})
        return data if isinstance(data, dict) else {}


def save_users(users: dict) -> None:
    with _users_lock:
        _write_private_json(USERS_FILE, users)


def hash_password(password: str, salt: str | None = None):
    salt = salt or secrets.token_hex(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), bytes.fromhex(salt), 120_000)
    return salt, digest.hex()


def verify_password(password: str, salt: str, expected: str) -> bool:
    _, digest = hash_password(password, salt)
    return hmac.compare_digest(digest, expected)


def session_secret() -> str:
    global _secret_cache
    with _secret_lock:
        if _secret_cache:
            return _secret_cache
        # Stable secret from the environment survives redeploys (set SESSION_SECRET
        # on Render). Falls back to data/secret.key for local use.
        env_secret = os.environ.get("SESSION_SECRET", "").strip()
        if len(env_secret) >= 32:
            _secret_cache = env_secret
            return env_secret
        try:
            stored = SECRET_FILE.read_text("utf-8").strip()
            if len(stored) >= 32:
                _secret_cache = stored
                return stored
        except OSError:
            pass
        generated = secrets.token_hex(32)
        DATA_DIR.mkdir(parents=True, exist_ok=True)
        SECRET_FILE.write_text(generated, "utf-8")
        try:
            os.chmod(SECRET_FILE, 0o600)
        except OSError:
            pass
        _secret_cache = generated
        return generated


def _sign(raw: str) -> str:
    return hmac.new(session_secret().encode("utf-8"), raw.encode("utf-8"), hashlib.sha256).hexdigest()[:48]


def make_session(email: str) -> str:
    payload = f"{email}|{int(time.time()) + SESSION_TTL}"
    token = base64.urlsafe_b64encode(payload.encode("utf-8")).decode("ascii").rstrip("=")
    return f"{token}.{_sign(payload)}"


def read_session(token: str) -> str | None:
    try:
        token_part, signature = token.rsplit(".", 1)
        padded = token_part + "=" * (-len(token_part) % 4)
        payload = base64.urlsafe_b64decode(padded.encode("ascii")).decode("utf-8")
        if not hmac.compare_digest(signature, _sign(payload)):
            return None
        email, expires = payload.rsplit("|", 1)
        if int(expires) < time.time():
            return None
        return email
    except Exception:
        return None


def _today_ist() -> str:
    """Calendar date in IST (UTC+5:30) so the daily reset matches users."""
    return time.strftime("%Y-%m-%d", time.gmtime(time.time() + 5 * 3600 + 1800))


def apply_daily_bonus(user: dict) -> int:
    """Grant 100 coins once per IST day for the first 7 login days."""
    today = _today_ist()
    if user.get("dailyLast") == today:
        return 0
    try:
        day = int(user.get("dailyDay") or 0)
    except (TypeError, ValueError):
        day = 0
    if day >= DAILY_DAYS:
        return 0
    user["dailyDay"] = day + 1
    user["dailyLast"] = today
    user["coins"] = int(user.get("coins") or 0) + DAILY_COINS
    user["dailyTotal"] = int(user.get("dailyTotal") or 0) + DAILY_COINS
    return DAILY_COINS


def normalize_user(user: dict) -> dict:
    """Keep plan/coins fields sane and refresh the free monthly grant."""
    now = int(time.time())
    plan_id = str(user.get("plan") or "free")
    if plan_id not in PLANS:
        plan_id = "free"

    expires = int(user.get("planExpires") or 0)
    if plan_id != "free" and expires and expires <= now:
        plan_id = "free"
        expires = 0
        user["planExpires"] = 0
        user["lastFreeGrant"] = now
        user["coins"] = max(int(user.get("coins") or 0), FREE_PLAN["coins"])

    if plan_id == "free":
        last = int(user.get("lastFreeGrant") or 0)
        if last <= 0 or now - last >= FREE_REFRESH_SECONDS:
            user["coins"] = max(int(user.get("coins") or 0), FREE_PLAN["coins"])
            user["lastFreeGrant"] = now

    user["plan"] = plan_id
    try:
        user["coins"] = max(0, int(user.get("coins") or 0))
    except (TypeError, ValueError):
        user["coins"] = 0
    if expires:
        user["planExpires"] = expires
    return user


def public_user(user: dict) -> dict:
    plan_id = user.get("plan") if user.get("plan") in PLANS else "free"
    plan = PLANS[plan_id]
    try:
        daily_day = max(0, int(user.get("dailyDay") or 0))
    except (TypeError, ValueError):
        daily_day = 0
    daily_day = min(daily_day, DAILY_DAYS)
    return {
        "name": user.get("name") or user.get("email", "").split("@")[0],
        "email": user.get("email", ""),
        "plan": plan_id,
        "planName": plan["name"],
        "coins": int(user.get("coins") or 0),
        "planExpires": int(user.get("planExpires") or 0) or None,
        "chatCost": CHAT_COIN_COST,
        "buildCost": BUILD_COIN_COST,
        "daily": {
            "reward": DAILY_COINS,
            "days": DAILY_DAYS,
            "day": daily_day,
            "remaining": max(0, DAILY_DAYS - daily_day),
            "claimedToday": user.get("dailyLast") == _today_ist() or daily_day >= DAILY_DAYS,
            "justClaimed": bool(user.get("_dailyGranted")),
        },
    }


def mutate_user(email: str, mutator):
    """Atomically read → mutate → write one account. Returns mutator's result."""
    with _users_lock:
        users = _read_json_file(USERS_FILE, {})
        user = users.get(email) if isinstance(users, dict) else None
        if not isinstance(user, dict):
            return None
        normalize_user(user)
        result = mutator(user)
        normalize_user(user)
        _write_private_json(USERS_FILE, users)
        return result


def refresh_account(email: str):
    """Normalise an account, grant the daily login coins, and return a snapshot."""

    def mutator(user):
        normalize_user(user)
        granted = apply_daily_bonus(user)
        snapshot = dict(user)
        snapshot["_dailyGranted"] = granted
        return snapshot

    return mutate_user(email, mutator)


def spend_coins(email: str, amount: int):
    if amount <= 0:
        return {"ok": True, "coins": 0}

    def mutator(user):
        coins = int(user.get("coins") or 0)
        if coins < amount:
            return {"ok": False, "coins": coins}
        user["coins"] = coins - amount
        return {"ok": True, "coins": coins - amount}

    return mutate_user(email, mutator)


def add_coins(email: str, amount: int) -> int:
    def mutator(user):
        user["coins"] = int(user.get("coins") or 0) + max(0, amount)
        return int(user["coins"])

    return mutate_user(email, mutator) or 0


def load_payments() -> dict:
    with _payments_lock:
        data = _read_json_file(PAYMENTS_FILE, {})
        return data if isinstance(data, dict) else {}


def save_payments(payments: dict) -> None:
    with _payments_lock:
        _write_private_json(PAYMENTS_FILE, payments)


def activate_plan(email: str, plan_id: str):
    plan = PLANS.get(plan_id)
    if not plan or plan["price"] <= 0:
        return None
    now = int(time.time())

    def mutator(user):
        normalize_user(user)
        current_plan = user.get("plan") or "free"
        current_expiry = int(user.get("planExpires") or 0)
        base = current_expiry if current_plan == plan_id and current_expiry > now else now
        user["plan"] = plan_id
        user["planExpires"] = base + plan["months"] * 30 * DAY
        user["coins"] = int(user.get("coins") or 0) + plan["coins"]
        user["planSince"] = now
        return public_user(user)

    return mutate_user(email, mutator)


def admin_token() -> str:
    env = os.environ.get("ADMIN_TOKEN", "").strip()
    if env:
        return env
    try:
        token = ADMIN_TOKEN_FILE.read_text("utf-8").strip()
        if token:
            return token
    except OSError:
        pass
    token = secrets.token_urlsafe(18)
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    ADMIN_TOKEN_FILE.write_text(token, "utf-8")
    try:
        os.chmod(ADMIN_TOKEN_FILE, 0o600)
    except OSError:
        pass
    print(f"[admin] token generated: {token}", flush=True)
    return token


# --------------------------------------------------------------------------- #
# Gemini API
# --------------------------------------------------------------------------- #

class GeminiError(Exception):
    def __init__(self, message: str, status: int = 502):
        super().__init__(message)
        self.status = status


def friendly_api_error(status: int, payload: bytes) -> str:
    message = ""
    reason = ""
    try:
        parsed = json.loads(payload.decode("utf-8", "replace"))
        err = parsed.get("error") or {}
        message = str(err.get("message") or "").strip()
        details = err.get("details") or []
        for item in details:
            if isinstance(item, dict) and item.get("reason"):
                reason = str(item["reason"])
    except Exception:
        message = payload.decode("utf-8", "replace")[:300]

    low = (message + " " + reason).lower()
    if status == 400 and ("api key" in low or "api_key" in low or "invalid" in low):
        return "API key invalid hai. Settings me Google AI Studio ki nayi key daalein."
    if status == 401:
        return "API key accept nahi hui. Key dobara check karein."
    if status == 403:
        return "Is key ke paas permission nahi hai. Google AI Studio me billing/quota check karein."
    if status == 404:
        return "Yeh model is key ke liye available nahi hai. Doosra model chunein."
    if status == 429:
        return "Is model ka free quota khatam hai. Top bar se Gemini 3.5 Flash-Lite chunein."
    if status >= 500:
        return "Google server abhi busy hai. Thodi der baad try karein."
    return message or f"Google API error (HTTP {status})"


def build_contents(message: str, history: list, files: list) -> list:
    contents = []
    for item in (history or [])[-24:]:
        if not isinstance(item, dict):
            continue
        role = "model" if item.get("role") == "assistant" else "user"
        text = str(item.get("content") or "").strip()
        if text:
            contents.append({"role": role, "parts": [{"text": text[:40000]}]})

    context = ""
    safe_files = [f for f in (files or []) if isinstance(f, dict) and f.get("path")][:16]
    if safe_files:
        chunks = []
        for f in safe_files:
            body = str(f.get("content") or "")[:12000]
            chunks.append(f"--- {str(f['path'])[:200]} ---\n{body}")
        context = "Current project files for reference:\n\n" + "\n\n".join(chunks) + "\n\n"

    contents.append({"role": "user", "parts": [{"text": context + message[:40000]}]})
    return contents


def open_gemini(model: str, body: dict, key: str, stream: bool, timeout: int = 300):
    action = "streamGenerateContent?alt=sse" if stream else "generateContent"
    url = f"{API_BASE}/models/{quote(model, safe='')}:{action}"
    req = request.Request(
        url,
        data=json.dumps(body).encode("utf-8"),
        headers={"Content-Type": "application/json", "x-goog-api-key": key},
        method="POST",
    )
    context = ssl.create_default_context()
    try:
        return request.urlopen(req, timeout=timeout, context=context)
    except error.HTTPError as exc:
        raise GeminiError(friendly_api_error(exc.code, exc.read()), exc.code) from None
    except error.URLError as exc:
        raise GeminiError(f"Google API se connect nahi ho paya: {exc.reason}", 502) from None
    except TimeoutError:
        raise GeminiError("Yeh model is key par slow/queue me hai. Top bar se Gemini 3.5 Flash-Lite chunein.", 504) from None


def gemini_stream(model: str, message: str, history: list, files: list, mode: str, key: str):
    settings = load_settings()
    body = {
        "systemInstruction": {"parts": [{"text": SYSTEM_PROMPT + "\n\n" + MODE_PROMPTS.get(mode, MODE_PROMPTS["chat"])}]},
        "contents": build_contents(message, history, files),
        "generationConfig": {
            "temperature": float(settings.get("temperature", 0.4)),
            "maxOutputTokens": int(settings.get("max_tokens", 16384)),
        },
    }
    response = open_gemini(model, body, key, stream=True)
    usage = {}
    finish = ""
    try:
        for raw in response:
            line = raw.decode("utf-8", "replace").strip()
            if not line or not line.startswith("data:"):
                continue
            payload = line[5:].strip()
            if payload == "[DONE]":
                break
            try:
                event = json.loads(payload)
            except json.JSONDecodeError:
                continue
            if event.get("error"):
                raise GeminiError(str((event["error"] or {}).get("message") or "Gemini error"))
            candidates = event.get("candidates") or []
            if candidates:
                candidate = candidates[0]
                finish = candidate.get("finishReason") or finish
                parts = (candidate.get("content") or {}).get("parts") or []
                for part in parts:
                    if part.get("thought"):
                        continue
                    text = part.get("text")
                    if text:
                        yield ("token", {"text": text})
            if event.get("usageMetadata"):
                usage = event["usageMetadata"]
    finally:
        try:
            response.close()
        except Exception:
            pass
    yield ("done", {"finishReason": finish, "usage": usage})


def gemini_test(model: str, key: str) -> dict:
    body = {
        "contents": [{"role": "user", "parts": [{"text": "Reply with exactly: OK"}]}],
        "generationConfig": {"temperature": 0, "maxOutputTokens": 24},
    }
    started = time.time()
    response = open_gemini(model, body, key, stream=False, timeout=25)
    try:
        data = json.loads(response.read().decode("utf-8", "replace"))
    finally:
        response.close()
    text = ""
    for candidate in data.get("candidates") or []:
        for part in (candidate.get("content") or {}).get("parts") or []:
            if not part.get("thought"):
                text += part.get("text") or ""
    return {"ok": True, "model": model, "latencyMs": int((time.time() - started) * 1000), "reply": text.strip()[:80]}


# --------------------------------------------------------------------------- #
# HTTP handler
# --------------------------------------------------------------------------- #

class Handler(BaseHTTPRequestHandler):
    server_version = "RehanVipCode/1.0"
    protocol_version = "HTTP/1.0"

    # ----- helpers ---------------------------------------------------------

    def log_message(self, fmt, *args):  # keep terminal calm
        if os.environ.get("VERBOSE"):
            super().log_message(fmt, *args)

    def _cors(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, PUT, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization")

    def _send_json(self, status: int, obj: dict, extra_headers: list | None = None):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self._cors()
        for name, value in extra_headers or []:
            self.send_header(name, value)
        self.end_headers()
        self.wfile.write(body)

    def _send_text(self, status: int, body: str, mime: str = "text/plain; charset=utf-8"):
        data = body.encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self._cors()
        self.end_headers()
        self.wfile.write(data)

    def _public_base(self) -> str:
        """Base URL of this deployment, from the Host header (works on any domain)."""
        host = (self.headers.get("Host") or "127.0.0.1:8000").strip()
        if not re.fullmatch(r"[A-Za-z0-9.\-:\[\]]{1,255}", host):
            host = "127.0.0.1:8000"
        proto = (self.headers.get("X-Forwarded-Proto") or "").split(",")[0].strip().lower()
        scheme = "https" if proto == "https" else ("http" if proto == "http" else "https")
        if host.startswith(("127.0.0.1", "localhost", "0.0.0.0")):
            scheme = "http"
        return f"{scheme}://{host}"

    def _is_https(self) -> bool:
        proto = (self.headers.get("X-Forwarded-Proto") or "").split(",")[0].strip().lower()
        host = self.headers.get("Host") or ""
        return proto == "https" or (host.endswith(".onrender.com") and proto != "http")

    def _cookies(self) -> dict:
        raw = self.headers.get("Cookie") or ""
        jar = {}
        for part in raw.split(";"):
            if "=" in part:
                key, value = part.strip().split("=", 1)
                jar[key] = value
        return jar

    def _current_email(self) -> str | None:
        token = self._cookies().get(SESSION_COOKIE)
        if not token:
            return None
        return read_session(token)

    def _current_account(self) -> dict | None:
        email = self._current_email()
        if not email:
            return None
        return refresh_account(email)

    def _current_user(self) -> dict | None:
        account = self._current_account()
        return public_user(account) if account else None

    def _require_admin(self) -> bool:
        supplied = (self.headers.get("X-Admin-Token") or "").strip()
        if not supplied:
            return False
        try:
            return hmac.compare_digest(supplied, admin_token())
        except Exception:
            return False

    def _session_header(self, email: str) -> tuple[str, str]:
        value = f"{SESSION_COOKIE}={make_session(email)}; Path=/; HttpOnly; SameSite=Lax; Max-Age={SESSION_TTL}"
        if self._is_https():
            value += "; Secure"
        return ("Set-Cookie", value)

    def _logout_header(self) -> tuple[str, str]:
        value = f"{SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0"
        if self._is_https():
            value += "; Secure"
        return ("Set-Cookie", value)

    def _read_json(self) -> dict:
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            length = 0
        if length <= 0 or length > 8 * 1024 * 1024:
            return {}
        try:
            data = json.loads(self.rfile.read(length).decode("utf-8", "replace"))
            return data if isinstance(data, dict) else {}
        except Exception:
            return {}

    def _serve_preview(self, rest: str):
        rest = unquote(rest or "")
        preview_id, _, rel = rest.partition("/")
        with PREVIEW_LOCK:
            preview_purge()
            item = PREVIEW_STORE.get(preview_id)
        if not item:
            return self._send_json(404, {"error": "Preview expired — app me ↗ Open dobara dabao."})
        target = rel.lstrip("/") or item.get("entry") or "index.html"
        if target.endswith("/"):
            target += "index.html"
        files = item["files"]
        content = files.get(target)
        if content is None and (target + "/index.html") in files:
            target = target + "/index.html"
            content = files[target]
        if content is None:
            return self._send_json(404, {"error": "Preview file not found: " + target})
        body = content.encode("utf-8")
        mime = mimetypes.guess_type(target)[0] or "text/plain"
        if mime.startswith("text/") or mime in ("application/javascript", "application/json", "image/svg+xml"):
            mime += "; charset=utf-8"
        self.send_response(200)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _serve_file(self, relative: str):
        relative = unquote(relative).lstrip("/") or "index.html"
        target = (WEB_DIR / relative).resolve()
        try:
            target.relative_to(WEB_DIR.resolve())
        except ValueError:
            return self._send_json(403, {"error": "Forbidden"})
        if target.is_dir():
            target = target / "index.html"
        if not target.is_file():
            return self._send_json(404, {"error": "Not found"})
        body = target.read_bytes()
        mime = mimetypes.guess_type(str(target))[0] or "application/octet-stream"
        if mime.startswith("text/") or mime in ("application/javascript", "application/json"):
            mime += "; charset=utf-8"
        self.send_response(200)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self._cors()
        self.end_headers()
        self.wfile.write(body)

    def _sse_start(self):
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        self.send_header("Cache-Control", "no-cache, no-transform")
        self.send_header("X-Accel-Buffering", "no")
        self.send_header("Connection", "close")
        self._cors()
        self.end_headers()

    def _sse(self, event: str, data: dict) -> bool:
        try:
            chunk = f"event: {event}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"
            self.wfile.write(chunk.encode("utf-8"))
            self.wfile.flush()
            return True
        except (BrokenPipeError, ConnectionResetError, OSError):
            return False

    # ----- routes ----------------------------------------------------------

    def do_OPTIONS(self):
        self.send_response(204)
        self._cors()
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_GET(self):
        path = urlparse(self.path).path
        if path == "/api/health" or path == "/health":
            return self._send_json(200, {
                "status": "ok",
                "app": "REHANVIP CODE",
                "provider": "Google AI Studio",
                "configured": bool(active_api_key()),
                "models": len(MODELS),
                "sync": sync_enabled(),
                "dataRepo": DATA_REPO or None,
            })
        if path == "/api/models":
            return self._send_json(200, {
                "models": MODELS,
                "default": DEFAULT_MODEL,
                "planRanks": PLAN_RANK,
            })
        if path == "/api/settings":
            return self._send_json(200, public_settings())
        if path == "/api/auth/me":
            return self._send_json(200, {"user": self._current_user()})
        if path == "/api/plans":
            return self._send_json(200, {
                "plans": list(PLANS.values()),
                "chatCost": CHAT_COIN_COST,
                "buildCost": BUILD_COIN_COST,
                "daily": {"reward": DAILY_COINS, "days": DAILY_DAYS},
                "freeModel": DEFAULT_MODEL,
                "premiumOnlyBuild": True,
                "planRanks": PLAN_RANK,
            })
        if path == "/api/admin/payments":
            if not self._require_admin():
                return self._send_json(401, {"error": "Admin token galat hai."})
            payments = load_payments()
            items = [dict(item, id=pid) for pid, item in payments.items() if isinstance(item, dict)]
            items.sort(key=lambda item: int(item.get("created") or 0), reverse=True)
            pending = sum(1 for item in items if item.get("status") == "pending")
            return self._send_json(200, {"payments": items[:100], "pending": pending})
        if path in ("/login", "/login/", "/signup", "/signup/"):
            return self._serve_file("login.html")
        if path in ("/admin", "/admin/"):
            return self._serve_file("admin.html")
        if path in ("/", "/home", "/home/"):
            return self._serve_file("home.html")
        if path in ("/app", "/app/", "/studio", "/studio/"):
            return self._serve_file("index.html")
        if path == "/robots.txt":
            base = self._public_base()
            return self._send_text(
                200,
                "User-agent: *\n"
                "Allow: /\n"
                "Disallow: /api/\n"
                "\n"
                f"Sitemap: {base}/sitemap.xml\n",
            )
        if path == "/sitemap.xml":
            base = self._public_base()
            body = (
                '<?xml version="1.0" encoding="UTF-8"?>\n'
                '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
                f"  <url><loc>{base}/</loc><changefreq>weekly</changefreq><priority>1.0</priority></url>\n"
                f"  <url><loc>{base}/app</loc><changefreq>monthly</changefreq><priority>0.8</priority></url>\n"
                "</urlset>\n"
            )
            return self._send_text(200, body, "application/xml; charset=utf-8")
        if path.startswith("/preview/"):
            return self._serve_preview(path[len("/preview/"):])
        if path.startswith("/api/"):
            return self._send_json(404, {"error": "Unknown API route"})
        return self._serve_file(path)

    def do_PUT(self):
        path = urlparse(self.path).path
        if path != "/api/settings":
            return self._send_json(404, {"error": "Unknown API route"})
        body = self._read_json()
        settings = load_settings()
        if "model" in body:
            model = str(body.get("model") or "").strip()
            if model not in MODEL_IDS:
                return self._send_json(400, {"error": "Unknown model"})
            settings["model"] = model
        if body.get("clearKey"):
            settings["api_key"] = ""
        elif str(body.get("apiKey") or "").strip():
            candidate = str(body["apiKey"]).strip()
            if len(candidate) < 20:
                return self._send_json(400, {"error": "API key bahut chhoti lag rahi hai."})
            settings["api_key"] = candidate
        save_settings(settings)
        return self._send_json(200, public_settings())

    def do_POST(self):
        path = urlparse(self.path).path
        body = self._read_json()

        if path in ("/api/auth/signup", "/api/auth/login"):
            email = str(body.get("email") or "").strip().lower()
            password = str(body.get("password") or "")
            name = str(body.get("name") or "").strip()
            if not re.fullmatch(r"[^@\s]{1,64}@[^@\s]{1,120}\.[A-Za-z]{2,12}", email):
                return self._send_json(400, {"error": "Sahi email address daalein."})
            if not 6 <= len(password) <= 200:
                return self._send_json(400, {"error": "Password kam se kam 6 characters ka hona chahiye."})
            users = load_users()
            if path.endswith("/signup"):
                if email in users:
                    return self._send_json(409, {"error": "Ye email pehle se registered hai — login karein."})
                if not 2 <= len(name) <= 40:
                    name = email.split("@")[0][:40]
                salt, digest = hash_password(password)
                users[email] = normalize_user({
                    "name": name,
                    "email": email,
                    "salt": salt,
                    "hash": digest,
                    "created": int(time.time()),
                    "plan": "free",
                    "coins": FREE_PLAN["coins"] + DAILY_COINS,
                    "lastFreeGrant": int(time.time()),
                    "dailyDay": 1,
                    "dailyLast": _today_ist(),
                    "dailyTotal": DAILY_COINS,
                })
                save_users(users)
                signup_user = dict(users[email])
                signup_user["_dailyGranted"] = DAILY_COINS
                user = public_user(signup_user)
                return self._send_json(200, {"ok": True, "user": user}, [self._session_header(email)])
            user = users.get(email)
            if not user or not verify_password(password, str(user.get("salt") or ""), str(user.get("hash") or "")):
                time.sleep(0.25)
                return self._send_json(401, {"error": "Email ya password galat hai."})
            return self._send_json(
                200,
                {"ok": True, "user": public_user(refresh_account(email) or user)},
                [self._session_header(email)],
            )

        if path == "/api/auth/logout":
            return self._send_json(200, {"ok": True}, [self._logout_header()])

        if path == "/api/payment/claim":
            account = self._current_account()
            if not account:
                return self._send_json(401, {"error": "Claim karne ke liye login karein.", "needAuth": True})
            plan_id = str(body.get("plan") or "").strip().lower()
            plan = PAID_PLANS.get(plan_id)
            if not plan:
                return self._send_json(400, {"error": "Ye plan nahi mila."})
            utr = re.sub(r"\s+", "", str(body.get("utr") or ""))
            if not re.fullmatch(r"[0-9]{12}", utr):
                return self._send_json(400, {"error": "12-digit UPI UTR / transaction ID daalein."})
            email = account["email"]
            payments = load_payments()
            for existing in payments.values():
                if isinstance(existing, dict) and existing.get("utr") == utr and existing.get("status") != "rejected":
                    return self._send_json(409, {"error": "Ye UTR pehle submit ho chuka hai."})
            pid = secrets.token_hex(6)
            claim = {
                "email": email,
                "name": account.get("name") or email.split("@")[0],
                "plan": plan_id,
                "planName": plan["name"],
                "amount": plan["price"],
                "coins": plan["coins"],
                "utr": utr,
                "status": "pending",
                "created": int(time.time()),
            }
            payments[pid] = claim
            save_payments(payments)
            return self._send_json(200, {"ok": True, "id": pid, "claim": dict(claim, id=pid)})

        if path in ("/api/admin/approve", "/api/admin/reject"):
            if not self._require_admin():
                return self._send_json(401, {"error": "Admin token galat hai."})
            pid = str(body.get("id") or "").strip()
            payments = load_payments()
            claim = payments.get(pid)
            if not isinstance(claim, dict):
                return self._send_json(404, {"error": "Claim nahi mila."})
            if claim.get("status") != "pending":
                return self._send_json(409, {"error": "Ye claim already " + str(claim.get("status")) + " hai."})
            user = None
            if path.endswith("approve"):
                user = activate_plan(str(claim.get("email") or ""), str(claim.get("plan") or ""))
                if user is None:
                    return self._send_json(404, {"error": "User ya plan nahi mila."})
                claim["status"] = "approved"
                claim["approvedAt"] = int(time.time())
            else:
                claim["status"] = "rejected"
                claim["rejectedAt"] = int(time.time())
            payments[pid] = claim
            save_payments(payments)
            return self._send_json(200, {"ok": True, "claim": dict(claim, id=pid), "user": user})

        if path == "/api/settings/test":
            key = active_api_key()
            if not key:
                return self._send_json(400, {"error": "Pehle API key save karein."})
            model = str(body.get("model") or load_settings().get("model") or DEFAULT_MODEL)
            if model not in MODEL_IDS:
                model = DEFAULT_MODEL
            try:
                return self._send_json(200, gemini_test(model, key))
            except GeminiError as exc:
                return self._send_json(exc.status if 400 <= exc.status < 600 else 502, {"error": str(exc)})

        if path == "/api/chat":
            key = active_api_key()
            if not key:
                return self._send_json(400, {"error": "Google AI Studio API key set nahi hai. Settings kholein aur key daalein."})
            message = str(body.get("message") or "").strip()
            if not message:
                return self._send_json(400, {"error": "Message khali hai."})
            model = str(body.get("model") or load_settings().get("model") or DEFAULT_MODEL)
            if model not in MODEL_IDS:
                return self._send_json(400, {"error": "Unknown model"})
            mode = "build" if body.get("mode") == "build" else "chat"
            auto_fix = bool(body.get("autoFix"))
            history = body.get("history") if isinstance(body.get("history"), list) else []
            files = body.get("files") if isinstance(body.get("files"), list) else []

            email = self._current_email()
            account = self._current_account()
            if not email or not account:
                return self._send_json(401, {
                    "error": "AI chat ke liye free account banao — signup par 20 coins milte hain. Login: /login",
                    "needAuth": True,
                })

            # Plan-wise model access + free chat-only rule. Auto-fix is free on
            # every plan and silently falls back to a model the plan can use.
            plan_id = str(account.get("plan") or "free")
            plan_rank = PLAN_RANK.get(plan_id, 0)
            chosen = MODEL_BY_ID.get(model) or MODEL_BY_ID[DEFAULT_MODEL]
            model = chosen["id"]
            required_rank = int(chosen.get("minRank") or 0)

            if auto_fix and plan_rank < required_rank:
                model = best_model_for_rank(plan_rank)

            if not auto_fix:
                if plan_rank < required_rank:
                    required = PLANS.get(chosen.get("minPlan") or "starter", {})
                    return self._send_json(403, {
                        "error": "Ye model " + str(required.get("name") or "premium") +
                                 " plan me hai. Aapka plan: " + str(PLANS.get(plan_id, {}).get("name") or "Free") + ".",
                        "needPremium": True,
                        "reason": "model",
                        "requiredPlan": chosen.get("minPlan"),
                        "requiredPlanName": required.get("name"),
                        "freeModel": DEFAULT_MODEL,
                    })
                if mode == "build" and plan_rank < 1:
                    return self._send_json(403, {
                        "error": "Build / Agent mode Starter ya usse upar ke plan me hai.",
                        "needPremium": True,
                        "reason": "build",
                        "freeModel": DEFAULT_MODEL,
                    })

            cost = 0 if auto_fix else (BUILD_COIN_COST if mode == "build" else CHAT_COIN_COST)
            balance = int(account.get("coins") or 0)
            if cost and balance < cost:
                return self._send_json(402, {
                    "error": f"Coins khatam — sirf {balance} bache hain. Plan renew karke coins add karo.",
                    "needCoins": True,
                    "coins": balance,
                    "cost": cost,
                })
            if cost:
                spent = spend_coins(email, cost)
                if not isinstance(spent, dict) or not spent.get("ok"):
                    return self._send_json(402, {
                        "error": "Coins khatam — plan renew karke coins add karo.",
                        "needCoins": True,
                        "coins": int((spent or {}).get("coins") or 0) if isinstance(spent, dict) else 0,
                        "cost": cost,
                    })
                balance = int(spent.get("coins") or 0)

            self._sse_start()
            if not self._sse("meta", {"model": model, "mode": mode, "coins": balance, "cost": cost}):
                if cost:
                    add_coins(email, cost)
                return
            started = time.time()
            chars = 0
            try:
                for event, data in gemini_stream(model, message, history, files, mode, key):
                    if event == "token":
                        text = data.get("text") if isinstance(data, dict) else data
                        chars += len(text or "")
                    if not self._sse(event, data):
                        return
            except GeminiError as exc:
                if cost and chars == 0:
                    balance = add_coins(email, cost)
                    self._sse("coins", {"coins": balance, "refund": cost})
                self._sse("error", {"message": str(exc), "status": exc.status})
            except Exception as exc:  # unexpected
                if cost and chars == 0:
                    balance = add_coins(email, cost)
                    self._sse("coins", {"coins": balance, "refund": cost})
                self._sse("error", {"message": f"Server error: {exc}"})
            if os.environ.get("VERBOSE"):
                print(f"chat done model={model} chars={chars} seconds={time.time() - started:.1f}", flush=True)
            return

        if path == "/api/upload":
            encoded = str(body.get("dataBase64") or "").strip()
            direct = body.get("files")
            if encoded:
                if len(encoded) > UPLOAD_MAX_BYTES * 2:
                    return self._send_json(400, {"error": "ZIP 30MB se bada hai."})
                try:
                    raw = base64.b64decode(encoded, validate=False)
                except Exception:
                    return self._send_json(400, {"error": "ZIP data padha nahi ja saka."})
                try:
                    result = extract_zip_bytes(raw)
                except UploadError as exc:
                    return self._send_json(400, {"error": str(exc)})
            elif isinstance(direct, list):
                files = preview_clean_files(direct)
                result = {"files": _flatten_root(files), "skipped": 0}
            else:
                return self._send_json(400, {"error": "Upload ke liye ZIP ya files chahiye."})
            files = result["files"]
            if not files:
                return self._send_json(400, {"error": "ZIP me koi readable code file nahi mili."})
            ordered = sorted(files.items(), key=lambda item: item[0])
            return self._send_json(200, {
                "ok": True,
                "count": len(files),
                "skipped": result.get("skipped", 0),
                "entry": pick_entry(files),
                "files": [{"path": p, "content": c} for p, c in ordered],
            })

        if path == "/api/deploy/verify":
            provider = str(body.get("provider") or "").strip().lower()
            token = str(body.get("token") or "").strip()
            if provider not in DEPLOY_PROVIDERS:
                return self._send_json(400, {"error": "Unknown hosting provider."})
            if not token:
                return self._send_json(400, {"error": "Pehle hosting token daalein."})
            try:
                return self._send_json(200, deploy_verify(provider, token))
            except DeployError as exc:
                status = exc.status if 400 <= exc.status < 600 else 502
                return self._send_json(status, {"error": str(exc)})

        if path == "/api/deploy":
            provider = str(body.get("provider") or "").strip().lower()
            token = str(body.get("token") or "").strip()
            files = preview_clean_files(body.get("files"))
            if provider not in DEPLOY_PROVIDERS:
                return self._send_json(400, {"error": "Unknown hosting provider."})
            if not token:
                return self._send_json(400, {"error": "Pehle hosting token daalein."})
            if not files:
                return self._send_json(400, {"error": "Deploy ke liye project khali hai."})
            if not any(re.search(r"\.html?$", p, re.I) for p in files):
                return self._send_json(400, {"error": "Deploy ke liye koi HTML page nahi hai."})
            if len(files) > 80:
                small = {p: c for p, c in list(files.items())[:80]}
                files = small
            project_name = str(body.get("project") or "rehanvip-site")
            try:
                if provider == "netlify":
                    result = deploy_netlify(token, files, str(body.get("siteId") or ""), project_name)
                elif provider == "vercel":
                    result = deploy_vercel(token, files, project_name)
                else:
                    result = deploy_github(token, files, str(body.get("repo") or project_name))
            except DeployError as exc:
                status = exc.status if 400 <= exc.status < 600 else 502
                return self._send_json(status, {"error": str(exc)})
            result["files"] = len(files)
            return self._send_json(200, result)

        if path == "/api/preview":
            files = preview_clean_files(body.get("files"))
            if not files:
                return self._send_json(400, {"error": "Preview ke liye koi file nahi."})
            entry = str(body.get("entry") or "").replace("\\", "/").lstrip("/")
            if entry not in files:
                entry = next((p for p in files if p.lower().endswith("index.html")), "")
            if not entry:
                entry = next((p for p in files if re.search(r"\.html?$", p, re.I)), "")
            if not entry:
                return self._send_json(400, {"error": "Project me koi HTML page nahi hai."})
            preview_id = secrets.token_urlsafe(9)
            with PREVIEW_LOCK:
                preview_purge()
                PREVIEW_STORE[preview_id] = {"files": files, "entry": entry, "ts": time.time()}
            return self._send_json(200, {
                "id": preview_id,
                "url": "/preview/" + preview_id + "/" + quote(entry, safe="/"),
                "entry": entry,
                "files": len(files),
            })

        if path == "/api/download":
            files = body.get("files") if isinstance(body.get("files"), list) else []
            if not files:
                return self._send_json(400, {"error": "No files to zip"})
            archive = io.BytesIO()
            with zipfile.ZipFile(archive, "w", zipfile.ZIP_DEFLATED) as zf:
                added = 0
                for item in files[:120]:
                    if not isinstance(item, dict):
                        continue
                    name = str(item.get("path") or "").replace("\\", "/").lstrip("/")
                    if not name or ".." in name.split("/"):
                        continue
                    zf.writestr(name, str(item.get("content") or ""))
                    added += 1
                if not added:
                    return self._send_json(400, {"error": "No valid files" })
                zf.writestr(".rehanvip/README.txt", "Generated by REHANVIP CODE.\nPowered by Google AI Studio.\n")
            payload = archive.getvalue()
            name = re.sub(r"[^a-zA-Z0-9._-]+", "-", str(body.get("name") or "rehanvip-project")).strip("-") or "project"
            self.send_response(200)
            self.send_header("Content-Type", "application/zip")
            self.send_header("Content-Disposition", f'attachment; filename="{name}.zip"')
            self.send_header("Content-Length", str(len(payload)))
            self._cors()
            self.end_headers()
            self.wfile.write(payload)
            return

        return self._send_json(404, {"error": "Unknown API route"})


def main():
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    sync_pull()
    server = ThreadingHTTPServer((HOST, PORT), Handler)
    server.daemon_threads = True
    shown = "127.0.0.1" if HOST in ("0.0.0.0", "::") else HOST
    print(f"REHANVIP CODE running → http://{shown}:{PORT}", flush=True)
    print(f"Web root: {WEB_DIR}", flush=True)
    print(f"API key configured: {'yes' if active_api_key() else 'no (add it in Settings)'}", flush=True)
    if sync_enabled():
        print(f"State sync: ON → {DATA_REPO} ({DATA_REPO_BRANCH})", flush=True)
    else:
        print("State sync: off (set DATA_REPO + DATA_REPO_TOKEN to persist accounts)", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopped.")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
