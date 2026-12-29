#!/usr/bin/env python3
"""Offline local HTTP server for the Claude Certifications Exam Prep Lab."""

from __future__ import annotations

import argparse
import json
import mimetypes
import os
import shutil
import subprocess
import sys
import threading
import time
from datetime import datetime, timezone
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, unquote, urlparse

ROOT = Path(__file__).resolve().parent
STATIC_DIR = ROOT / "static"
DATA_DIR = ROOT / "data"
QUESTIONS_DIR = DATA_DIR / "questions"
BACKUP_DIR = DATA_DIR / "backups"
OUTPUT_DIR = ROOT / "output"
SCRIPTS_DIR = ROOT / "scripts"

CERTS_PATH = DATA_DIR / "certs.json"
CONFIG_PATH = DATA_DIR / "config.json"
PROGRESS_PATH = DATA_DIR / "progress.json"
PLAN_PATH = DATA_DIR / "study_plan.json"
INDEX_PATH = QUESTIONS_DIR / "index.json"

ALLOWED_DOWNLOADS = {
    "Claude_Certs_Progress_Tracker.xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "Claude_Certs_Cheat_Sheet.docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "last_daily_progress_email.html": "text/html; charset=utf-8",
    "last_daily_progress_email.txt": "text/plain; charset=utf-8",
}

LOCK = threading.Lock()
APP_VERSION = "1.0.0"


def now_iso() -> str:
    return datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds")


def read_json(path: Path, default: Any = None) -> Any:
    if not path.exists():
        return default
    with path.open("r", encoding="utf-8") as fh:
        return json.load(fh)


def write_json_atomic(path: Path, payload: Any, make_backup: bool = False) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    if make_backup and path.exists():
        BACKUP_DIR.mkdir(parents=True, exist_ok=True)
        stamp = datetime.now().strftime("%Y%m%d_%H%M%S")
        backup_path = BACKUP_DIR / f"{path.stem}_{stamp}{path.suffix}"
        try:
            shutil.copy2(path, backup_path)
            backups = sorted(BACKUP_DIR.glob(f"{path.stem}_*{path.suffix}"), key=lambda p: p.stat().st_mtime)
            for old in backups[:-15]:
                old.unlink(missing_ok=True)
        except OSError:
            pass

    tmp_path = path.with_suffix(path.suffix + ".tmp")
    with tmp_path.open("w", encoding="utf-8") as fh:
        json.dump(payload, fh, indent=2, ensure_ascii=False)
        fh.flush()
        os.fsync(fh.fileno())
    os.replace(tmp_path, path)


def default_progress() -> dict[str, Any]:
    certs_data = read_json(CERTS_PATH, {"certs": []})
    certs_state: dict[str, Any] = {}
    for c in certs_data.get("certs", []):
        certs_state[c["id"]] = {
            "attempts": [],
            "questionStats": {},
            "flaggedIds": [],
            "unsureIds": [],
            "wrongIds": [],
            "pausedSession": None,
            "bestScaledScore": 0,
            "streakDays": 0,
            "lastStudiedDate": None,
            "nightRevisionsCompleted": [],
        }
    return {
        "schemaVersion": 1,
        "updatedAt": now_iso(),
        "activeCert": "CCAO-F",
        "overallStreakDays": 0,
        "lastActiveDate": None,
        "lastSyncAt": None,
        "dailyPlanProgress": {},
        "certs": certs_state,
    }


def ensure_progress() -> dict[str, Any]:
    prog = read_json(PROGRESS_PATH)
    if not isinstance(prog, dict):
        prog = default_progress()
        write_json_atomic(PROGRESS_PATH, prog, make_backup=False)
        return prog

    # Ensure all 5 certs exist in state even if newly added
    base = default_progress()
    prog.setdefault("schemaVersion", 1)
    prog.setdefault("activeCert", "CCAO-F")
    prog.setdefault("dailyPlanProgress", {})
    prog.setdefault("certs", {})
    for cert_id, cert_default in base["certs"].items():
        if cert_id not in prog["certs"] or not isinstance(prog["certs"][cert_id], dict):
            prog["certs"][cert_id] = cert_default
        else:
            for k, v in cert_default.items():
                prog["certs"][cert_id].setdefault(k, v)
    return prog


def load_cert_questions(cert_id: str, set_id: str | None = None) -> list[dict[str, Any]]:
    cert_dir = QUESTIONS_DIR / cert_id
    if not cert_dir.is_dir():
        return []
    items: list[dict[str, Any]] = []
    for path in sorted(cert_dir.glob("*.json")):
        if set_id and path.stem != set_id:
            continue
        data = read_json(path, {})
        if isinstance(data, dict) and isinstance(data.get("questions"), list):
            for q in data["questions"]:
                q.setdefault("setFile", path.stem)
                q.setdefault("setTitle", data.get("title", path.stem))
                items.append(q)
        elif isinstance(data, list):
            items.extend(data)
    return items


def load_all_questions_map() -> dict[str, dict[str, Any]]:
    qmap: dict[str, dict[str, Any]] = {}
    certs_data = read_json(CERTS_PATH, {"certs": []})
    for c in certs_data.get("certs", []):
        for q in load_cert_questions(c["id"]):
            qmap[q["id"]] = q
    return qmap


def export_status() -> dict[str, Any]:
    xlsx = OUTPUT_DIR / "Claude_Certs_Progress_Tracker.xlsx"
    docx = OUTPUT_DIR / "Claude_Certs_Cheat_Sheet.docx"
    def info(p: Path) -> dict[str, Any]:
        if not p.exists():
            return {"exists": False, "sizeBytes": 0, "updatedAt": None}
        st = p.stat()
        return {
            "exists": True,
            "sizeBytes": st.st_size,
            "updatedAt": datetime.fromtimestamp(st.st_mtime).astimezone().isoformat(timespec="seconds"),
        }
    return {
        "xlsx": info(xlsx),
        "docx": info(docx),
    }


def run_sync_exports() -> dict[str, Any]:
    sync_script = SCRIPTS_DIR / "sync_exports.py"
    if not sync_script.exists():
        raise FileNotFoundError("scripts/sync_exports.py not found")
    # Import and run directly inside the same Python interpreter (typically .venv)
    import importlib.util

    spec = importlib.util.spec_from_file_location("sync_exports", sync_script)
    if spec is None or spec.loader is None:
        raise RuntimeError("Could not load sync_exports.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    result = mod.generate_all()
    with LOCK:
        prog = ensure_progress()
        prog["lastSyncAt"] = now_iso()
        write_json_atomic(PROGRESS_PATH, prog, make_backup=False)
    return result


class PrepRequestHandler(BaseHTTPRequestHandler):
    server_version = f"ClaudePrepLab/{APP_VERSION}"

    def log_message(self, fmt: str, *args: Any) -> None:
        # Keep console clean but useful
        if os.environ.get("PREP_QUIET") == "1":
            return
        sys.stderr.write(f"[{datetime.now().strftime('%H:%M:%S')}] {fmt % args}\n")

    def _send_json(self, payload: Any, status: int = 200) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _send_error_json(self, message: str, status: int = 400) -> None:
        self._send_json({"ok": False, "error": message}, status=status)

    def _read_json_body(self) -> Any:
        length = int(self.headers.get("Content-Length", "0") or 0)
        if length > 20 * 1024 * 1024:
            raise ValueError("Payload too large")
        raw = self.rfile.read(length) if length > 0 else b"{}"
        return json.loads(raw.decode("utf-8"))

    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        route = unquote(parsed.path)
        query = parse_qs(parsed.query)

        if route == "/api/health":
            idx = read_json(INDEX_PATH, {})
            certs = read_json(CERTS_PATH, {"certs": []})
            self._send_json({
                "ok": True,
                "version": APP_VERSION,
                "time": now_iso(),
                "certs": len(certs.get("certs", [])),
                "totalQuestions": idx.get("totalQuestions", 0),
                "progressExists": PROGRESS_PATH.exists(),
                "exports": export_status(),
            })
            return

        if route == "/api/bootstrap":
            with LOCK:
                prog = ensure_progress()
                certs = read_json(CERTS_PATH, {"certs": []})
                config = read_json(CONFIG_PATH, {})
                bank_index = read_json(INDEX_PATH, {"certs": {}, "totalQuestions": 0})
                study_plan = read_json(PLAN_PATH, {"days": [], "certWindows": []})
            self._send_json({
                "ok": True,
                "version": APP_VERSION,
                "certs": certs,
                "config": config,
                "bankIndex": bank_index,
                "studyPlan": study_plan,
                "progress": prog,
                "exports": export_status(),
            })
            return

        if route.startswith("/api/questions/mistake-pool/"):
            cert_id = route.rsplit("/", 1)[-1].upper()
            with LOCK:
                prog = ensure_progress()
            qmap = load_all_questions_map()
            target_ids: list[str] = []
            seen: set[str] = set()
            cert_keys = list(prog["certs"].keys()) if cert_id == "ALL" else [cert_id]
            for cid in cert_keys:
                cstate = prog["certs"].get(cid, {})
                for key in ("wrongIds", "unsureIds", "flaggedIds"):
                    for qid in cstate.get(key, []):
                        if qid not in seen and qid in qmap:
                            seen.add(qid)
                            target_ids.append(qid)
            questions = []
            for qid in target_ids:
                q = dict(qmap[qid])
                cid = q.get("cert", "")
                cstate = prog["certs"].get(cid, {})
                reasons = []
                if qid in cstate.get("wrongIds", []):
                    reasons.append("wrong")
                if qid in cstate.get("unsureIds", []):
                    reasons.append("unsure")
                if qid in cstate.get("flaggedIds", []):
                    reasons.append("flagged")
                q["mistakeReasons"] = reasons
                questions.append(q)
            self._send_json({"ok": True, "cert": cert_id, "questions": questions})
            return

        if route.startswith("/api/questions/"):
            cert_id = route.rsplit("/", 1)[-1].upper()
            set_id = (query.get("set") or [None])[0]
            if set_id and ("/" in set_id or "\\" in set_id or ".." in set_id):
                self._send_error_json("Invalid set identifier", 400)
                return
            cert_dir = QUESTIONS_DIR / cert_id
            if not cert_dir.is_dir():
                self._send_error_json(f"Unknown certification: {cert_id}", 404)
                return
            questions = load_cert_questions(cert_id, set_id)
            self._send_json({"ok": True, "cert": cert_id, "set": set_id, "questions": questions})
            return

        if route.startswith("/api/download/"):
            filename = route.rsplit("/", 1)[-1]
            if filename not in ALLOWED_DOWNLOADS:
                self._send_error_json("Download not permitted", 404)
                return
            file_path = OUTPUT_DIR / filename
            if not file_path.exists():
                self._send_error_json("File not generated yet. Click Sync first.", 404)
                return
            data = file_path.read_bytes()
            self.send_response(200)
            self.send_header("Content-Type", ALLOWED_DOWNLOADS[filename])
            self.send_header("Content-Disposition", f'attachment; filename="{filename}"')
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(data)
            return

        # Serve static assets
        rel = "index.html" if route in ("/", "") else route.lstrip("/")
        candidate = (STATIC_DIR / rel).resolve()
        try:
            candidate.relative_to(STATIC_DIR.resolve())
        except ValueError:
            self._send_error_json("Forbidden", 403)
            return
        if not candidate.is_file():
            self._send_error_json("Not found", 404)
            return
        ctype, _ = mimetypes.guess_type(str(candidate))
        if not ctype:
            ctype = "application/octet-stream"
        if ctype.startswith("text/") or ctype in ("application/javascript", "application/json"):
            ctype = f"{ctype}; charset=utf-8"
        content = candidate.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(content)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(content)

    def do_POST(self) -> None:
        parsed = urlparse(self.path)
        route = unquote(parsed.path)

        try:
            payload = self._read_json_body()
        except Exception as exc:
            self._send_error_json(f"Invalid JSON body: {exc}", 400)
            return

        if route == "/api/progress":
            if not isinstance(payload, dict) or "certs" not in payload:
                self._send_error_json("Progress payload must include 'certs'", 400)
                return
            payload["updatedAt"] = now_iso()
            with LOCK:
                write_json_atomic(PROGRESS_PATH, payload, make_backup=True)
            self._send_json({"ok": True, "updatedAt": payload["updatedAt"]})
            return

        if route == "/api/config":
            if not isinstance(payload, dict):
                self._send_error_json("Config payload must be an object", 400)
                return
            with LOCK:
                existing = read_json(CONFIG_PATH, {})
                existing.update(payload)
                write_json_atomic(CONFIG_PATH, existing, make_backup=False)
                # Mirror updated examDates into certs.json reference? Keep config authoritative!
            self._send_json({"ok": True, "config": existing})
            return

        if route == "/api/sync":
            try:
                summary = run_sync_exports()
                self._send_json({"ok": True, "summary": summary, "exports": export_status()})
            except Exception as exc:
                self._send_error_json(f"Sync failed: {exc}", 500)
            return

        if route == "/api/daily-report/preview":
            import importlib.util
            notify_script = SCRIPTS_DIR / "notify.py"
            spec = importlib.util.spec_from_file_location("notify_mod", notify_script)
            if spec is None or spec.loader is None:
                self._send_error_json("Could not load notify.py", 500)
                return
            mod = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(mod)
            target_date = payload.get("date") if isinstance(payload, dict) else None
            report = mod.build_daily_report(target_date)
            self._send_json({"ok": True, "report": report})
            return

        if route == "/api/daily-report/send":
            notify_script = SCRIPTS_DIR / "notify.py"
            cmd = [sys.executable, str(notify_script), "--daily-summary"]
            if isinstance(payload, dict) and payload.get("date"):
                cmd.extend(["--date", str(payload["date"])])
            if isinstance(payload, dict) and payload.get("email"):
                cmd.append("--email")
            try:
                proc = subprocess.run(cmd, capture_output=True, text=True, timeout=30)
                self._send_json({
                    "ok": proc.returncode == 0,
                    "stdout": proc.stdout.strip(),
                    "stderr": proc.stderr.strip(),
                    "returncode": proc.returncode,
                })
            except Exception as exc:
                self._send_error_json(f"Daily report dispatch failed: {exc}", 500)
            return

        if route == "/api/notify/test":
            notify_script = SCRIPTS_DIR / "notify.py"
            slot = str(payload.get("slot", "morning")) if isinstance(payload, dict) else "morning"
            title = str(payload.get("title", "Claude Cert Prep Lab — Test Reminder")) if isinstance(payload, dict) else "Test"
            message = str(payload.get("message", "Desktop notification pipeline is working!")) if isinstance(payload, dict) else "Test"
            cmd = [sys.executable, str(notify_script), "--slot", slot, "--title", title, "--message", message]
            if isinstance(payload, dict) and payload.get("email"):
                cmd.append("--email")
            try:
                proc = subprocess.run(cmd, capture_output=True, text=True, timeout=25)
                self._send_json({
                    "ok": proc.returncode == 0,
                    "stdout": proc.stdout.strip(),
                    "stderr": proc.stderr.strip(),
                    "returncode": proc.returncode,
                })
            except Exception as exc:
                self._send_error_json(f"Notification failed: {exc}", 500)
            return

        self._send_error_json("Not found", 404)


def main() -> None:
    parser = argparse.ArgumentParser(description="Claude Certifications Offline Exam Prep Server")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8766)
    args = parser.parse_args()

    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
    ensure_progress()

    httpd = ThreadingHTTPServer((args.host, args.port), PrepRequestHandler)
    print(f"Claude Cert Prep Lab v{APP_VERSION} running at http://{args.host}:{args.port}")
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down...")
    finally:
        httpd.server_close()


if __name__ == "__main__":
    main()
