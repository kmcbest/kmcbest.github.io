#!/usr/bin/env python3
"""Lightweight local API + static server for TFTF Combat Truth Source editor.

- Persists every single edit incrementally into SQLite:
    E:\\Agent\\TFTF\\Server\\tftf_database.db
  using 3 dedicated tables (never modifies characters / character_abilities):
    * combat_damage_rules
    * combat_buff_rules
    * combat_debuff_rules
- Also serves d:\\docforall\\GitHub\\kmcbest.github.io\\tftfr\\ statically so
  opening http://127.0.0.1:8788/truth_source.html connects with zero CORS issues.
- Supports one-click sync to/from Upstash Redis Hashes (O(1) per-record updates):
    * tftf:truth:damage   (field = bot_id)
    * tftf:truth:buffs    (field = mod_id)
    * tftf:truth:debuffs  (field = mod_id)
"""
import json
import mimetypes
import os
import re
import sqlite3
import sys
import threading
import urllib.parse
import urllib.request
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8")

HERE = Path(__file__).resolve().parent
SEED_JSON = HERE / "data" / "truth_source_seed.json"
DEFAULT_DB = Path(os.environ.get("TFTF_TRUTH_DB", r"E:\Agent\TFTF\Server\tftf_database.db"))
HOST = os.environ.get("TFTF_TRUTH_HOST", "127.0.0.1")
PORT = int(os.environ.get("TFTF_TRUTH_PORT", "8788"))

HASH_DAMAGE = "tftf:truth:damage"
HASH_BUFFS = "tftf:truth:buffs"
HASH_DEBUFFS = "tftf:truth:debuffs"

DB_LOCK = threading.Lock()


def now_str() -> str:
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def load_upstash_config():
    url = os.environ.get("UPSTASH_REDIS_REST_URL", "").strip()
    token = os.environ.get("UPSTASH_REDIS_REST_TOKEN", "").strip()
    if url and token:
        return url.rstrip("/"), token
    # Reuse existing local sync script config if present (never printed or exposed)
    cfg_src = Path(r"E:\Agent\TFTF\tools\sync_web_to_github_io.py")
    if cfg_src.exists():
        txt = cfg_src.read_text(encoding="utf-8", errors="ignore")
        m_url = re.search(r'UPSTASH_URL\s*=\s*"([^"]+)"', txt)
        m_tok = re.search(r'UPSTASH_TOKEN\s*=\s*"([^"]+)"', txt)
        if m_url and not url:
            url = m_url.group(1).rstrip("/")
        if m_tok and not token:
            token = m_tok.group(1)
    return url, token


def upstash_cmd(args: list):
    url, token = load_upstash_config()
    if not url or not token:
        raise RuntimeError("Upstash 写凭证未配置（请设置 UPSTASH_REDIS_REST_URL/TOKEN 或在网页云端配置中填写）")
    req = urllib.request.Request(
        url,
        data=json.dumps(args).encode("utf-8"),
        headers={
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json",
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=20) as resp:
        return json.loads(resp.read().decode("utf-8"))


def upstash_hset_batch(hash_key: str, mapping: dict):
    if not mapping:
        return
    items = list(mapping.items())
    # Send in chunks of 40 fields to stay well within request limits
    for i in range(0, len(items), 40):
        chunk = items[i : i + 40]
        cmd = ["HSET", hash_key]
        for k, v in chunk:
            cmd.append(str(k))
            cmd.append(json.dumps(v, ensure_ascii=False, separators=(",", ":")))
        upstash_cmd(cmd)


def upstash_hgetall(hash_key: str) -> dict:
    res = upstash_cmd(["HGETALL", hash_key]).get("result") or []
    out = {}
    if isinstance(res, list):
        for i in range(0, len(res) - 1, 2):
            k = res[i]
            raw = res[i + 1]
            try:
                out[k] = json.loads(raw) if isinstance(raw, str) else raw
            except Exception:
                continue
    elif isinstance(res, dict):
        for k, raw in res.items():
            try:
                out[k] = json.loads(raw) if isinstance(raw, str) else raw
            except Exception:
                continue
    return out


def open_db() -> sqlite3.Connection:
    conn = sqlite3.connect(str(DEFAULT_DB), timeout=15)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    return conn


def _compute_default_sp(sp_meta: dict, sp_key: str) -> dict:
    cnt = int(sp_meta.get("count") or 0)
    if sp_key == "sp3":
        hits = ["physical"] * cnt
        ranges = ["melee"] * cnt
    else:
        mh = sp_meta.get("hits") or []
        hits = ["energy" if (i < len(mh) and mh[i].get("kind") == "ranged") else "physical" for i in range(cnt)]
        ranges = ["ranged" if (i < len(mh) and mh[i].get("kind") == "ranged") else "melee" for i in range(cnt)]
    phys = sum(1 for h in hits if h == "physical")
    ener = sum(1 for h in hits if h == "energy")
    default_type = "energy" if ener > phys else "physical"
    return {"count": cnt, "default_type": default_type, "hits": hits, "ranges": ranges}


BASIC_MELEE_KEYS = ("L1", "L2", "L3", "L4", "M1", "M2")
BASIC_RANGED_KEYS = ("R1", "R2", "R3")
BASIC_ALL_KEYS = ("L1", "L2", "L3", "L4", "M1", "M2", "R1", "R2", "R3", "H")


def _default_basic_hits(melee: str = "physical", ranged: str = "energy", heavy: str = "physical") -> dict:
    d = {k: melee for k in BASIC_MELEE_KEYS}
    for k in BASIC_RANGED_KEYS:
        d[k] = ranged
    d["H"] = heavy
    return d


def init_db_schema():
    with DB_LOCK:
        conn = open_db()
        try:
            conn.executescript("""
                CREATE TABLE IF NOT EXISTS combat_damage_rules (
                    bot_id TEXT PRIMARY KEY,
                    name_zh TEXT DEFAULT '',
                    basic_override INTEGER DEFAULT 0,
                    basic_melee TEXT DEFAULT 'physical',
                    basic_ranged TEXT DEFAULT 'energy',
                    basic_hits_json TEXT DEFAULT '{}',
                    sp1_json TEXT DEFAULT '{}',
                    sp2_json TEXT DEFAULT '{}',
                    sp3_json TEXT DEFAULT '{}',
                    note TEXT DEFAULT '',
                    updated_at TEXT DEFAULT ''
                );
                CREATE TABLE IF NOT EXISTS combat_buff_rules (
                    mod_id TEXT PRIMARY KEY,
                    dispellable INTEGER DEFAULT 0,
                    stealable INTEGER DEFAULT 0,
                    note TEXT DEFAULT '',
                    updated_at TEXT DEFAULT ''
                );
                CREATE TABLE IF NOT EXISTS combat_debuff_rules (
                    mod_id TEXT PRIMARY KEY,
                    purifiable INTEGER DEFAULT 0,
                    is_dot INTEGER DEFAULT 0,
                    note TEXT DEFAULT '',
                    updated_at TEXT DEFAULT ''
                );
            """)
            cols = {r[1] for r in conn.execute("PRAGMA table_info(combat_damage_rules)").fetchall()}
            if "basic_hits_json" not in cols:
                conn.execute("ALTER TABLE combat_damage_rules ADD COLUMN basic_hits_json TEXT DEFAULT '{}'")
            seed_if_empty(conn, force=False)
            conn.commit()
        finally:
            conn.close()


def seed_if_empty(conn: sqlite3.Connection, force: bool = False):
    if not SEED_JSON.exists():
        return
    seed = json.loads(SEED_JSON.read_text(encoding="utf-8"))
    ts = now_str()

    if force or conn.execute("SELECT COUNT(*) FROM combat_damage_rules").fetchone()[0] == 0:
        if force:
            conn.execute("DELETE FROM combat_damage_rules")
        for b in seed.get("bots", []):
            bd = b.get("basic_default") or {}
            ovr = 1 if (bd.get("melee") or bd.get("ranged")) else 0
            conn.execute(
                """INSERT OR REPLACE INTO combat_damage_rules
                   (bot_id, name_zh, basic_override, basic_melee, basic_ranged, basic_hits_json, sp1_json, sp2_json, sp3_json, note, updated_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (
                    b["bot_id"],
                    b.get("name_zh", ""),
                    ovr,
                    bd.get("melee", "physical"),
                    bd.get("ranged", "energy"),
                    json.dumps(_default_basic_hits(bd.get("melee", "physical"), bd.get("ranged", "energy")), ensure_ascii=False),
                    json.dumps(_compute_default_sp(b.get("sp1", {}), "sp1"), ensure_ascii=False),
                    json.dumps(_compute_default_sp(b.get("sp2", {}), "sp2"), ensure_ascii=False),
                    json.dumps(_compute_default_sp(b.get("sp3", {}), "sp3"), ensure_ascii=False),
                    "",
                    ts,
                ),
            )

    if force or conn.execute("SELECT COUNT(*) FROM combat_buff_rules").fetchone()[0] == 0:
        if force:
            conn.execute("DELETE FROM combat_buff_rules")
        for x in seed.get("buffs", []):
            conn.execute(
                """INSERT OR REPLACE INTO combat_buff_rules
                   (mod_id, dispellable, stealable, note, updated_at)
                   VALUES (?, ?, ?, ?, ?)""",
                (x["id"], 1 if x.get("dispellable_default") else 0, 1 if x.get("stealable_default") else 0, "", ts),
            )

    if force or conn.execute("SELECT COUNT(*) FROM combat_debuff_rules").fetchone()[0] == 0:
        if force:
            conn.execute("DELETE FROM combat_debuff_rules")
        for x in seed.get("debuffs", []):
            conn.execute(
                """INSERT OR REPLACE INTO combat_debuff_rules
                   (mod_id, purifiable, is_dot, note, updated_at)
                   VALUES (?, ?, ?, ?, ?)""",
                (x["id"], 1 if x.get("purifiable_default") else 0, 1 if x.get("is_dot_default") else 0, "", ts),
            )


def read_all_truth(conn: sqlite3.Connection) -> dict:
    bots = {}
    for r in conn.execute("SELECT * FROM combat_damage_rules"):
        melee = r["basic_melee"] or "physical"
        ranged = r["basic_ranged"] or "energy"
        raw_hits = {}
        try:
            raw_hits = json.loads(r["basic_hits_json"] or "{}") if "basic_hits_json" in r.keys() else {}
        except Exception:
            raw_hits = {}
        hits = _default_basic_hits(melee, ranged)
        if isinstance(raw_hits, dict):
            for k in BASIC_ALL_KEYS:
                if raw_hits.get(k) in ("physical", "energy"):
                    hits[k] = raw_hits[k]
        bots[r["bot_id"]] = {
            "basic_override": bool(r["basic_override"]),
            "basic_melee": melee,
            "basic_ranged": ranged,
            "basic_hits": hits,
            "sp1": json.loads(r["sp1_json"] or "{}"),
            "sp2": json.loads(r["sp2_json"] or "{}"),
            "sp3": json.loads(r["sp3_json"] or "{}"),
            "note": r["note"] or "",
            "updated_at": r["updated_at"] or "",
        }
    buffs = {}
    for r in conn.execute("SELECT * FROM combat_buff_rules"):
        buffs[r["mod_id"]] = {
            "dispellable": bool(r["dispellable"]),
            "stealable": bool(r["stealable"]),
            "note": r["note"] or "",
            "updated_at": r["updated_at"] or "",
        }
    debuffs = {}
    for r in conn.execute("SELECT * FROM combat_debuff_rules"):
        debuffs[r["mod_id"]] = {
            "purifiable": bool(r["purifiable"]),
            "is_dot": bool(r["is_dot"]),
            "note": r["note"] or "",
            "updated_at": r["updated_at"] or "",
        }
    return {"version": 1, "bots": bots, "buffs": buffs, "debuffs": debuffs}


def upsert_bot(conn: sqlite3.Connection, bot_id: str, payload: dict):
    ts = now_str()
    melee = payload.get("basic_melee", "physical")
    ranged = payload.get("basic_ranged", "energy")
    hits = _default_basic_hits(melee, ranged)
    if isinstance(payload.get("basic_hits"), dict):
        for k in BASIC_ALL_KEYS:
            if payload["basic_hits"].get(k) in ("physical", "energy"):
                hits[k] = payload["basic_hits"][k]
    conn.execute(
        """INSERT INTO combat_damage_rules
           (bot_id, name_zh, basic_override, basic_melee, basic_ranged, basic_hits_json, sp1_json, sp2_json, sp3_json, note, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(bot_id) DO UPDATE SET
             basic_override=excluded.basic_override,
             basic_melee=excluded.basic_melee,
             basic_ranged=excluded.basic_ranged,
             basic_hits_json=excluded.basic_hits_json,
             sp1_json=excluded.sp1_json,
             sp2_json=excluded.sp2_json,
             sp3_json=excluded.sp3_json,
             note=excluded.note,
             updated_at=excluded.updated_at""",
        (
            bot_id,
            payload.get("name_zh", ""),
            1 if payload.get("basic_override") else 0,
            melee,
            ranged,
            json.dumps(hits, ensure_ascii=False),
            json.dumps(payload.get("sp1", {}), ensure_ascii=False),
            json.dumps(payload.get("sp2", {}), ensure_ascii=False),
            json.dumps(payload.get("sp3", {}), ensure_ascii=False),
            payload.get("note", ""),
            ts,
        ),
    )
    return ts


def upsert_buff(conn: sqlite3.Connection, mod_id: str, payload: dict, ts: str = None):
    ts = ts or now_str()
    conn.execute(
        """INSERT INTO combat_buff_rules (mod_id, dispellable, stealable, note, updated_at)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(mod_id) DO UPDATE SET
             dispellable=excluded.dispellable,
             stealable=excluded.stealable,
             note=excluded.note,
             updated_at=excluded.updated_at""",
        (mod_id, 1 if payload.get("dispellable") else 0, 1 if payload.get("stealable") else 0, payload.get("note", ""), ts),
    )
    return ts


def upsert_debuff(conn: sqlite3.Connection, mod_id: str, payload: dict, ts: str = None):
    ts = ts or now_str()
    conn.execute(
        """INSERT INTO combat_debuff_rules (mod_id, purifiable, is_dot, note, updated_at)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(mod_id) DO UPDATE SET
             purifiable=excluded.purifiable,
             is_dot=excluded.is_dot,
             note=excluded.note,
             updated_at=excluded.updated_at""",
        (mod_id, 1 if payload.get("purifiable") else 0, 1 if payload.get("is_dot") else 0, payload.get("note", ""), ts),
    )
    return ts


class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        print(f"[{datetime.now().strftime('%H:%M:%S')}] {fmt % args}")

    def _cors(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, PATCH, PUT, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization")
        self.send_header("Cache-Control", "no-store")

    def _send_json(self, code: int, obj: dict):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self._cors()
        self.end_headers()
        self.wfile.write(body)

    def _read_json(self) -> dict:
        n = int(self.headers.get("Content-Length", "0") or "0")
        raw = self.rfile.read(n) if n > 0 else b"{}"
        return json.loads(raw.decode("utf-8"))

    def do_OPTIONS(self):
        self.send_response(204)
        self._cors()
        self.end_headers()

    def do_GET(self):
        path = urllib.parse.urlparse(self.path).path
        if path == "/api/health":
            url, token = load_upstash_config()
            with DB_LOCK:
                conn = open_db()
                try:
                    counts = {
                        "bots": conn.execute("SELECT COUNT(*) FROM combat_damage_rules").fetchone()[0],
                        "buffs": conn.execute("SELECT COUNT(*) FROM combat_buff_rules").fetchone()[0],
                        "debuffs": conn.execute("SELECT COUNT(*) FROM combat_debuff_rules").fetchone()[0],
                    }
                finally:
                    conn.close()
            self._send_json(200, {
                "ok": True,
                "mode": "sqlite",
                "db_path": str(DEFAULT_DB),
                "counts": counts,
                "upstash_configured": bool(url and token),
            })
            return

        if path == "/api/truth":
            with DB_LOCK:
                conn = open_db()
                try:
                    data = read_all_truth(conn)
                finally:
                    conn.close()
            self._send_json(200, data)
            return

        # Static file serving under HERE
        rel = urllib.parse.unquote(path.lstrip("/")) or "truth_source.html"
        target = (HERE / rel).resolve()
        if not str(target).startswith(str(HERE.resolve())) or not target.is_file():
            self._send_json(404, {"error": f"Not found: {path}"})
            return
        mime, _ = mimetypes.guess_type(str(target))
        content = target.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", f"{mime or 'application/octet-stream'}" + ("; charset=utf-8" if (mime or "").startswith("text/") or mime == "application/javascript" else ""))
        self.send_header("Content-Length", str(len(content)))
        self._cors()
        self.end_headers()
        self.wfile.write(content)

    def do_PATCH(self):
        self._handle_write()

    def do_PUT(self):
        self._handle_write()

    def do_POST(self):
        self._handle_write()

    def _handle_write(self):
        path = urllib.parse.urlparse(self.path).path
        try:
            body = self._read_json()
        except Exception as e:
            self._send_json(400, {"ok": False, "error": f"Invalid JSON: {e}"})
            return

        try:
            if path.startswith("/api/truth/bot/"):
                bot_id = urllib.parse.unquote(path[len("/api/truth/bot/"):]).strip()
                with DB_LOCK:
                    conn = open_db()
                    try:
                        ts = upsert_bot(conn, bot_id, body)
                        conn.commit()
                    finally:
                        conn.close()
                self._send_json(200, {"ok": True, "bot_id": bot_id, "updated_at": ts})
                return

            if path.startswith("/api/truth/buff/"):
                mod_id = urllib.parse.unquote(path[len("/api/truth/buff/"):]).strip()
                with DB_LOCK:
                    conn = open_db()
                    try:
                        ts = upsert_buff(conn, mod_id, body)
                        conn.commit()
                    finally:
                        conn.close()
                self._send_json(200, {"ok": True, "mod_id": mod_id, "updated_at": ts})
                return

            if path == "/api/truth/buffs/bulk":
                items = body.get("items") or {}
                ts = now_str()
                with DB_LOCK:
                    conn = open_db()
                    try:
                        for mod_id, v in items.items():
                            upsert_buff(conn, mod_id, v, ts)
                        conn.commit()
                    finally:
                        conn.close()
                self._send_json(200, {"ok": True, "count": len(items), "updated_at": ts})
                return

            if path.startswith("/api/truth/debuff/"):
                mod_id = urllib.parse.unquote(path[len("/api/truth/debuff/"):]).strip()
                with DB_LOCK:
                    conn = open_db()
                    try:
                        ts = upsert_debuff(conn, mod_id, body)
                        conn.commit()
                    finally:
                        conn.close()
                self._send_json(200, {"ok": True, "mod_id": mod_id, "updated_at": ts})
                return

            if path == "/api/truth/debuffs/bulk":
                items = body.get("items") or {}
                ts = now_str()
                with DB_LOCK:
                    conn = open_db()
                    try:
                        for mod_id, v in items.items():
                            upsert_debuff(conn, mod_id, v, ts)
                        conn.commit()
                    finally:
                        conn.close()
                self._send_json(200, {"ok": True, "count": len(items), "updated_at": ts})
                return

            if path == "/api/truth/import":
                ts = now_str()
                with DB_LOCK:
                    conn = open_db()
                    try:
                        for bid, v in (body.get("bots") or {}).items():
                            upsert_bot(conn, bid, v)
                        for mid, v in (body.get("buffs") or {}).items():
                            upsert_buff(conn, mid, v, ts)
                        for mid, v in (body.get("debuffs") or {}).items():
                            upsert_debuff(conn, mid, v, ts)
                        conn.commit()
                    finally:
                        conn.close()
                self._send_json(200, {"ok": True, "updated_at": ts})
                return

            if path == "/api/truth/reset":
                with DB_LOCK:
                    conn = open_db()
                    try:
                        seed_if_empty(conn, force=True)
                        conn.commit()
                        data = read_all_truth(conn)
                    finally:
                        conn.close()
                self._send_json(200, {"ok": True, "data": data})
                return

            if path == "/api/upstash/push":
                with DB_LOCK:
                    conn = open_db()
                    try:
                        data = read_all_truth(conn)
                    finally:
                        conn.close()
                upstash_hset_batch(HASH_DAMAGE, data["bots"])
                upstash_hset_batch(HASH_BUFFS, data["buffs"])
                upstash_hset_batch(HASH_DEBUFFS, data["debuffs"])
                self._send_json(200, {
                    "ok": True,
                    "pushed": {
                        "bots": len(data["bots"]),
                        "buffs": len(data["buffs"]),
                        "debuffs": len(data["debuffs"]),
                    },
                })
                return

            if path == "/api/upstash/pull":
                remote_bots = upstash_hgetall(HASH_DAMAGE)
                remote_buffs = upstash_hgetall(HASH_BUFFS)
                remote_debuffs = upstash_hgetall(HASH_DEBUFFS)
                ts = now_str()
                with DB_LOCK:
                    conn = open_db()
                    try:
                        for bid, v in remote_bots.items():
                            upsert_bot(conn, bid, v)
                        for mid, v in remote_buffs.items():
                            upsert_buff(conn, mid, v, ts)
                        for mid, v in remote_debuffs.items():
                            upsert_debuff(conn, mid, v, ts)
                        conn.commit()
                        data = read_all_truth(conn)
                    finally:
                        conn.close()
                self._send_json(200, {
                    "ok": True,
                    "pulled": {
                        "bots": len(remote_bots),
                        "buffs": len(remote_buffs),
                        "debuffs": len(remote_debuffs),
                    },
                    "data": data,
                })
                return

            self._send_json(404, {"ok": False, "error": f"Unknown API: {path}"})
        except Exception as e:
            self._send_json(500, {"ok": False, "error": str(e)})


def main():
    if not DEFAULT_DB.exists():
        print(f"ERROR: DB not found: {DEFAULT_DB}")
        sys.exit(1)
    init_db_schema()
    server = ThreadingHTTPServer((HOST, PORT), Handler)
    print(f"TFTF Truth Source Server listening on http://{HOST}:{PORT}/truth_source.html")
    print(f"SQLite DB: {DEFAULT_DB}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopped.")


if __name__ == "__main__":
    main()
