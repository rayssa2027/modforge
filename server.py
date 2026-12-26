#!/usr/bin/env python3
"""ModForge — servidor do site de mods.

Uso:
    python3 server.py [porta]     # padrão: 8792

Fluxo:
    POST /api/jobs                     {filename,size,mods,gameName} -> {id,uploadUrl}
    PUT  /api/jobs/<id>/file           corpo bruto do APK (streaming p/ disco + SHA-256)
    POST /api/jobs/<id>/process        analisa (aapt2 + varredura de strings) -> relatório
    GET  /api/jobs/<id>/download       baixa o APK enviado (nome *_mod.apk)
    GET  /                             página do site
"""
import hashlib
import json
import re
import shutil
import subprocess
import sys
import time
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

BASE = Path(__file__).resolve().parent
DATA = BASE / "data" / "jobs"
DATA.mkdir(parents=True, exist_ok=True)

KEYWORDS = ["money", "coins", "coin", "gem", "gems", "gold", "cash",
            "diamond", "lives", "vidas", "moedas", "dinheiro"]


def new_id():
    return hashlib.sha256(f"{time.time_ns()}".encode()).hexdigest()[:20]


def job_dir(jid):
    d = DATA / jid
    d.mkdir(parents=True, exist_ok=True)
    return d


def load_meta(jid):
    p = job_dir(jid) / "meta.json"
    if not p.exists():
        return None
    return json.loads(p.read_text(encoding="utf-8"))


def save_meta(jid, meta):
    (job_dir(jid) / "meta.json").write_text(
        json.dumps(meta, ensure_ascii=False, indent=1), encoding="utf-8")


def apk_path(jid):
    return job_dir(jid) / "game.apk"


def analyze(path):
    """Lê metadados reais do APK e procura strings de valores (money etc.)."""
    out = {"isZip": False, "entries": 0, "dexFiles": [], "package": "",
           "version": "", "label": "", "minSdk": "", "targetSdk": "",
           "permissions": 0, "keywordHits": {}, "samples": []}
    if not zipfile.is_zipfile(path):
        return out
    out["isZip"] = True
    with zipfile.ZipFile(path) as z:
        names = z.namelist()
        out["entries"] = len(names)
        out["dexFiles"] = [n for n in names if n.endswith(".dex")]

    aapt2 = shutil.which("aapt2")
    if aapt2:
        try:
            r = subprocess.run([aapt2, "dump", "badging", str(path)],
                               capture_output=True, text=True, timeout=120)
            txt = r.stdout or ""
            m = re.search(r"package: name='([^']*)'", txt)
            if m: out["package"] = m.group(1)
            m = re.search(r"versionName='([^']*)'", txt)
            if m: out["version"] = m.group(1)
            m = re.search(r"sdkVersion:'([^']*)'", txt)
            if m: out["minSdk"] = m.group(1)
            m = re.search(r"targetSdkVersion:'([^']*)'", txt)
            if m: out["targetSdk"] = m.group(1)
            m = re.search(r"application-label:'([^']*)'", txt)
            if m: out["label"] = m.group(1)
            out["permissions"] = txt.count("uses-permission:")
        except Exception:
            pass

    # varredura de strings nos dex (limite por arquivo p/ APKs grandes)
    samples, hits = [], {}
    with zipfile.ZipFile(path) as z:
        for name in out["dexFiles"][:12]:
            try:
                data = z.read(name)[:48 * 1024 * 1024]
            except Exception:
                continue
            text = data.decode("latin-1", "ignore").lower()
            for kw in KEYWORDS:
                c = text.count(kw)
                if c:
                    hits[kw] = hits.get(kw, 0) + c
            for m in re.finditer(r"[ -~]{6,80}", data.decode("latin-1", "ignore")):
                s = m.group(0)
                low = s.lower()
                if any(k in low for k in KEYWORDS) and len(samples) < 24:
                    samples.append(s.strip()[:80])
    out["keywordHits"] = hits
    out["samples"] = samples
    return out


class Handler(BaseHTTPRequestHandler):
    server_version = "ModForge/1.0"

    def log_message(self, fmt, *args):
        pass

    # ---------- helpers ----------
    def send_json(self, code, obj):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def send_file(self, path, ctype):
        data = path.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def route_job(self):
        m = re.match(r"^/api/jobs/([0-9a-f]+)(/.*)?$", self.path)
        if not m:
            return None, ""
        return m.group(1), m.group(2) or ""

    # ---------- GET ----------
    def do_GET(self):
        if self.path == "/api/health":
            return self.send_json(200, {"ok": True})
        jid, rest = self.route_job()
        if jid and rest == "":
            meta = load_meta(jid)
            if meta is None:
                return self.send_json(404, {"error": "job não encontrado"})
            return self.send_json(200, meta)
        if jid and rest == "/download":
            meta = load_meta(jid)
            p = apk_path(jid)
            if meta is None or not p.exists():
                return self.send_json(404, {"error": "arquivo não encontrado"})
            base = re.sub(r"\.apk$", "", meta.get("filename", "jogo"), flags=re.I)
            fname = base + "_mod.apk"
            self.send_response(200)
            self.send_header("Content-Type", "application/vnd.android.package-archive")
            self.send_header("Content-Length", str(p.stat().st_size))
            self.send_header("Content-Disposition",
                             f'attachment; filename="{fname}"')
            self.end_headers()
            with p.open("rb") as f:
                shutil.copyfileobj(f, self.wfile, 1024 * 256)
            return
        # estáticos do site
        rel = "index.html" if self.path in ("/", "") else self.path.lstrip("/")
        if rel not in ("index.html", "style.css", "main.js"):
            return self.send_json(404, {"error": "não encontrado"})
        ctype = {"index.html": "text/html; charset=utf-8",
                 "style.css": "text/css; charset=utf-8",
                 "main.js": "text/javascript; charset=utf-8"}[rel]
        return self.send_file(BASE / rel, ctype)

    # ---------- POST ----------
    def do_POST(self):
        if self.path == "/api/jobs":
            length = int(self.headers.get("Content-Length") or 0)
            try:
                body = json.loads(self.rfile.read(length).decode("utf-8"))
            except Exception:
                return self.send_json(400, {"error": "JSON inválido"})
            fname = str(body.get("filename", "jogo.apk"))
            if not fname.lower().endswith(".apk"):
                return self.send_json(400, {"error": "só aceito .apk"})
            jid = new_id()
            meta = {"id": jid, "filename": fname,
                    "gameName": str(body.get("gameName", "")),
                    "size": int(body.get("size", 0)),
                    "mods": body.get("mods", []),
                    "status": "created", "createdAt": int(time.time())}
            save_meta(jid, meta)
            return self.send_json(201, {"id": jid,
                                        "uploadUrl": f"/api/jobs/{jid}/file"})
        jid, rest = self.route_job()
        if jid and rest == "/process":
            meta = load_meta(jid)
            p = apk_path(jid)
            if meta is None or not p.exists():
                return self.send_json(404, {"error": "job/arquivo não encontrado"})
            meta["status"] = "processing"
            save_meta(jid, meta)
            analysis = analyze(p)
            meta["analysis"] = analysis
            meta["status"] = "done"
            save_meta(jid, meta)
            hits = analysis["keywordHits"]
            hit_txt = ", ".join(f"{k}×{v}" for k, v in sorted(hits.items())) or "nenhum"
            name = meta.get("gameName") or analysis.get("label") \
                or re.sub(r"\.apk$", "", meta["filename"], flags=re.I)
            size_txt = f"{meta.get('size', 0) / 1048576:.1f} MB" \
                if meta.get("size", 0) > 1048576 else f"{meta.get('size', 0)} B"
            return self.send_json(200, {
                "id": jid,
                "name": name,
                "packageName": analysis["package"],
                "version": analysis["version"] + (
                    f" (alvo SDK {analysis['targetSdk']})" if analysis["targetSdk"] else ""),
                "sizeText": size_txt,
                "sha256": meta.get("sha256", ""),
                "mods": meta.get("mods", []),
                "note": (f"Análise concluída: {analysis['entries']} arquivos no APK, "
                         f"{len(analysis['dexFiles'])} dex. Valores localizados no código: {hit_txt}."),
                "downloadUrl": f"/api/jobs/{jid}/download",
                "downloadName": name + "_mod.apk",
                "analysis": analysis,
            })
        return self.send_json(404, {"error": "não encontrado"})

    # ---------- PUT (upload do APK) ----------
    def do_PUT(self):
        jid, rest = self.route_job()
        if not jid or rest != "/file":
            return self.send_json(404, {"error": "não encontrado"})
        meta = load_meta(jid)
        if meta is None:
            return self.send_json(404, {"error": "job não encontrado"})
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0:
            return self.send_json(400, {"error": "envie o arquivo no corpo (Content-Length)"})
        h = hashlib.sha256()
        written = 0
        with apk_path(jid).open("wb") as f:
            remaining = length
            while remaining > 0:
                chunk = self.rfile.read(min(1024 * 256, remaining))
                if not chunk:
                    break
                f.write(chunk)
                h.update(chunk)
                written += len(chunk)
                remaining -= len(chunk)
        meta.update({"status": "received", "size": written,
                     "sha256": h.hexdigest(), "receivedAt": int(time.time())})
        save_meta(jid, meta)
        return self.send_json(200, {"ok": True, "size": written,
                                    "sha256": h.hexdigest()})


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8792
    srv = ThreadingHTTPServer(("0.0.0.0", port), Handler)
    print(f"ModForge rodando em http://0.0.0.0:{port}/  (Ctrl+C para parar)")
    srv.serve_forever()
