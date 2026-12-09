"""打印历史采集与查询服务。

零外部依赖，只用 Python 标准库：
  - http.server  提供 REST API
  - sqlite3     持久化打印历史
  - urllib       轮询 Home Assistant 实体状态

设计要点：
  1. 任务边界用 start_time 判定（打印机每分钟级更新，精确到秒，唯一标识一次任务）。
  2. print_weight 在打印开始后 1 分钟内跳到终值并保持不变，所以它是「本次任务总重」。
  3. AMS 分槽用量从 print_weight 实体的 extra attributes 里读，形如 {"AMS 1 Tray 1": 205.93}。
  4. 任务结束时（print_status 变 finish/failed）补写 end_time 与最终用量。
"""

import json
import math
import os
import re
import sqlite3
import threading
import time
import urllib.error
import urllib.request
from urllib.parse import parse_qsl
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

# ─────────────────────────── 配置 ───────────────────────────

HA_URL = os.environ.get("HA_URL", "http://192.168.31.251:8123").rstrip("/")
HA_TOKEN = os.environ.get("HA_TOKEN", "")
PRINTER_PREFIX = os.environ.get("PRINTER_PREFIX", "x2d_20p5bj681002331")
PRINTER_NAME = os.environ.get("PRINTER_NAME", "X2D")
DB_PATH = os.environ.get("DB_PATH", "/data/print_history.db")
PORT = int(os.environ.get("PORT", "8090"))
POLL_INTERVAL = int(os.environ.get("POLL_INTERVAL", "30"))
# 唯一键用的时间桶粒度（秒）
# 起点归一化粒度（秒）
BUCKET_SECONDS = 60
# 合并窗口（秒）：同名任务且起始时间相差在该窗口内 => 视为同一次打印。
# 取 10 分钟：足够覆盖两路数据源的起点偏差，又不会误并相邻两次同名打印。
MERGE_WINDOW = 600

ENT = "sensor.%s_" % PRINTER_PREFIX
E_STATUS = ENT + "print_status"
E_TASK = ENT + "task_name"
E_START = ENT + "start_time"
E_END = ENT + "end_time"
E_WEIGHT = ENT + "print_weight"
E_LENGTH = ENT + "print_length"
E_PROGRESS = ENT + "print_progress"
E_LAYER = ENT + "current_layer"
E_TOTAL_LAYER = ENT + "total_layer_count"

# 终态：出现这些即认为任务已结束
FINAL_STATES = {"finish", "failed", "idle", "offline", "unavailable"}
# 视为「正在跑」的状态
ACTIVE_STATES = {"running", "prepare", "slicing", "pause"}

_stop = threading.Event()
_db_lock = threading.Lock()


def log(msg):
    print("[%s] %s" % (datetime.now().strftime("%Y-%m-%d %H:%M:%S"), msg), flush=True)


# ─────────────────────────── 数据库 ───────────────────────────

SCHEMA = """
CREATE TABLE IF NOT EXISTS print_history (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    serial        TEXT NOT NULL,
    task_name     TEXT,
    start_time    TEXT,
    end_time      TEXT,
    start_ts      REAL,
    end_ts        REAL,
    duration_min  REAL,
    status        TEXT,
    total_weight  REAL,
    total_length  REAL,
    progress      INTEGER,
    layer         INTEGER,
    total_layer   INTEGER,
    nozzle        TEXT,
    ams_usage     TEXT,
    weight_final  INTEGER DEFAULT 1,
    bucket        REAL,
    source        TEXT DEFAULT 'live',
    created_at    TEXT,
    updated_at    TEXT
);
CREATE INDEX IF NOT EXISTS idx_ph_start ON print_history(start_ts DESC);
CREATE INDEX IF NOT EXISTS idx_ph_task  ON print_history(task_name);
CREATE INDEX IF NOT EXISTS idx_ph_merge  ON print_history(serial, task_name, start_ts);
"""


def db():
    c = sqlite3.connect(DB_PATH, timeout=20)
    c.row_factory = sqlite3.Row
    return c


def init_db():
    os.makedirs(os.path.dirname(DB_PATH), exist_ok=True)
    with db() as c:
        c.executescript(SCHEMA)
    log("数据库就绪: %s" % DB_PATH)


# ─────────────────────────── HA 访问 ───────────────────────────

def ha_state(entity_id):
    """读单个实体状态，失败返回 None。"""
    url = "%s/api/states/%s" % (HA_URL, entity_id)
    req = urllib.request.Request(url)
    if HA_TOKEN:
        req.add_header("Authorization", "Bearer " + HA_TOKEN)
    try:
        with urllib.request.urlopen(req, timeout=15) as r:
            return json.loads(r.read().decode("utf-8"))
    except Exception as e:
        log("读 %s 失败: %s" % (entity_id, e))
        return None


def iso_to_ts(s):
    """ISO8601 -> epoch 秒；失败返回 None。"""
    if not s:
        return None
    try:
        return datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp()
    except Exception:
        return None


def parse_ams_usage(attrs):
    """从 print_weight / print_length 的 attributes 里抽 AMS 分槽数据。

    形如 {"AMS 1 Tray 1": 205.93}，单位随实体不同（g / m）。
    返回 {"trays": {"1": {"unit": 1, "tray": 1, "weight": 205.93, "length": ...}}, ...}
    """
    out = {}
    if not attrs:
        return out
    for k, v in attrs.items():
        m = re.match(r"^AMS\s+(\d+)\s+Tray\s+(\d+)$", k)
        if not m:
            continue
        try:
            val = float(v)
        except (TypeError, ValueError):
            continue
        unit, tray = int(m.group(1)), int(m.group(2))
        key = "%d-%d" % (unit, tray)
        out[key] = {"unit": unit, "tray": tray, "weight": val}
    return out


# ─────────────────────────── 采集 ───────────────────────────

class Collector(threading.Thread):
    """轮询 HA，把打印任务写入历史库。

    判定逻辑：
      - start_time 变化 => 新任务开始，落一条 running 记录
      - 同 start_time 且 print_status 变终态 => 补写 end_time / 最终重量
      - print_weight 的 AMS 分槽属性只在云端数据里，取最后一次非空值
    """

    daemon = True

    def __init__(self):
        super().__init__(name="collector")
        self.task_minute = None      # 当前任务的 start_time 整分钟部分
        self.task_start_ts = None    # 当前任务锁定的精确起点
        self.task_start_iso = None   # 当前任务锁定的 start_time 原值
        self.task_name = None        # 当前任务名
        self.last_logged_minute = None
        self.ams_cache = {}
        self.weight_cache = 0.0
        self.length_cache = 0.0
        self.ams_weight_cache = {}
        self.ams_length_cache = {}

    def run(self):
        log("采集器启动，轮询间隔 %ds" % POLL_INTERVAL)
        while not _stop.is_set():
            try:
                self.tick()
            except Exception as e:
                log("采集异常: %s" % e)
            _stop.wait(POLL_INTERVAL)
        log("采集器停止")

    def tick(self):
        st = ha_state(E_STATUS)
        if not st:
            return
        status = (st.get("state") or "").strip()
        if status in ("unknown", "", "unavailable"):
            return

        task = ha_state(E_TASK)
        start = ha_state(E_START)
        end = ha_state(E_END)

        task_name = (task or {}).get("state") or ""
        ams_map = ((task or {}).get("attributes") or {}).get("ams_mapping") or []
        start_raw = (start or {}).get("state") or ""
        end_time = (end or {}).get("state") or ""

        # print_weight / print_length：任务开始后跳到终值并保持
        w = ha_state(E_WEIGHT)
        if w:
            try:
                self.weight_cache = float(w.get("state") or 0)
            except (TypeError, ValueError):
                pass
            aw = parse_ams_usage(w.get("attributes"))
            if aw:
                self.ams_weight_cache = aw
        lm = ha_state(E_LENGTH)
        if lm:
            try:
                self.length_cache = float(lm.get("state") or 0)
            except (TypeError, ValueError):
                pass
            al = parse_ams_usage(lm.get("attributes"))
            if al:
                self.ams_length_cache = al

        # 合并 AMS 用量：重量为主，长度补充
        ams_usage = {}
        for key, v in self.ams_weight_cache.items():
            ams_usage[key] = dict(v)
        for key, v in self.ams_length_cache.items():
            if key in ams_usage:
                ams_usage[key]["length"] = v["weight"]
            else:
                ams_usage[key] = dict(v)
                ams_usage[key]["length"] = v["weight"]
                ams_usage[key].pop("weight", None)

        prog = ha_state(E_PROGRESS)
        layer = ha_state(E_LAYER)
        tl = ha_state(E_TOTAL_LAYER)
        nozzle = ha_state(ENT + "active_nozzle")

        progress = int(float((prog or {}).get("state") or 0)) if prog else 0
        cur_layer = int(float((layer or {}).get("state") or 0)) if layer else 0
        tot_layer = int(float((tl or {}).get("state") or 0)) if tl else 0
        noz = (nozzle or {}).get("state") or ""

        st_ts = iso_to_ts(start_raw)
        end_ts = iso_to_ts(end_time)

        # ── 起点稳定化 ──
        # start_time 实体在任务开始时被写入两次：先写整分钟值（切 slicing 时），
        # 再写精确到秒的值（切 running 时），之后就稳定不变了。
        # 回填脚本取的是「值最接近 slicing 时刻」的那个 —— 也就是精确值。
        # 采集器这里取「当前观察到的值」，任务跑起来后它就是那个精确值，
        # 两边一致；若采集器恰好在两次写入之间读到整分钟值，
        # 下一轮读到的精确值会覆盖它（同一分钟内）。
        if start_raw and start_raw != "unknown":
            minute = start_raw[:16]          # YYYY-MM-DDTHH:MM
            if self.task_minute != minute:
                # 换任务了：重置
                self.task_minute = minute
                self.task_start_ts = st_ts
                self.task_start_iso = start_raw
                self.task_name = task_name
            else:
                # 同一任务：优先采用精确到秒的值（秒位非 0）
                new_sec = start_raw[17:19] if len(start_raw) >= 19 else "00"
                old_iso = self.task_start_iso or ""
                old_sec = old_iso[17:19] if len(old_iso) >= 19 else "00"
                if new_sec != "00" and old_sec == "00":
                    # 之前记的是整分钟值，现在拿到精确值 -> 换用精确值
                    self.task_start_ts = st_ts
                    self.task_start_iso = start_raw
                st_ts = self.task_start_ts or st_ts
                start_raw = self.task_start_iso or start_raw
                if not self.task_name and task_name:
                    self.task_name = task_name
        else:
            # 实体暂时没有有效值时，沿用上一次
            st_ts = self.task_start_ts
            start_raw = self.task_start_iso or ""

        if not start_raw:
            return
        if not task_name:
            task_name = self.task_name or "未知任务"

        # ── 新任务判定 ──
        if self.task_minute and self.task_minute != self.last_logged_minute:
            self.last_logged_minute = self.task_minute

        # 结束时间：终态时优先用 end_time 实体，否则用当前时刻。
        # 注意：end_time 实体在打印过程中就是「预计结束时刻」，
        # 不能当成已打印时长用，所以未结束时 end_ts 留空。
        finished = status in ("finish", "failed")
        if finished:
            final_end = end_time if end_time and end_time != "unknown" else None
            final_ts = iso_to_ts(final_end) if final_end else time.time()
            if st_ts and final_ts and final_ts > st_ts:
                duration = round((final_ts - st_ts) / 60.0, 1)
            else:
                duration = None
        else:
            final_end = None
            final_ts = None
            # 进行中：已打印时长 = 现在 - 起点
            duration = round((time.time() - st_ts) / 60.0, 1) if st_ts else None

        rec = {
            "serial": PRINTER_PREFIX,
            "task_name": task_name or "未知任务",
            "start_time": start_raw,
            "end_time": final_end,
            "start_ts": st_ts,
            "end_ts": final_ts,
            "duration_min": duration,
            "status": "completed" if status == "finish" else (
                "failed" if status == "failed" else "running"),
            "total_weight": self.weight_cache,
            "total_length": self.length_cache,
            "progress": progress,
            "layer": cur_layer,
            "total_layer": tot_layer,
            "nozzle": noz,
            "ams_usage": json.dumps(ams_usage, ensure_ascii=False),
            "source": "live",
            "weight_final": 1 if status in ("completed", "running") else 0,
        }
        self.upsert(rec)

    def upsert(self, rec):
        """按 (serial, task_name, 时间邻近) 幂等写入；已存在则更新可变字段。

        不用固定的时间桶做唯一键：同一个任务在采集器与 recorder 回填两条路径下
        拿到的起始时刻会差几十秒（打印机切 slicing 与切 running 时分别写了一次
        start_time），固定桶会把同一次打印分裂成两条，也可能把相邻两次同名打印
        错误合并。

        改为「同名 + 起始时间相差在 MERGE_WINDOW 内」即视为同一次打印：
          - 能把两路数据源对同一次打印的记录合并；
          - 又不会把间隔超过 MERGE_WINDOW 的两次同名打印混为一谈。
        """
        now = datetime.now().isoformat(timespec="seconds")
        wf = int(rec.get("weight_final", 1))
        # ams_usage 允许传入 dict 或已序列化的字符串，统一成字符串
        ams = rec.get("ams_usage")
        if isinstance(ams, (dict, list)):
            ams = json.dumps(ams, ensure_ascii=False)
        elif not ams:
            ams = "{}"
        st_ts = rec.get("start_ts")
        if not st_ts:
            st_ts = iso_to_ts(rec.get("start_time")) or time.time()
        bucket = math.floor(st_ts / BUCKET_SECONDS) * BUCKET_SECONDS
        name = rec["task_name"]
        with _db_lock, db() as c:
            cur = c.execute(
                """SELECT id, start_ts FROM print_history
                   WHERE serial=? AND task_name=?
                     AND start_ts BETWEEN ? AND ?
                   ORDER BY ABS(start_ts - ?) LIMIT 1""",
                (rec["serial"], name,
                 st_ts - MERGE_WINDOW, st_ts + MERGE_WINDOW, st_ts))
            row = cur.fetchone()
            if row:
                # 已存在：合并两路数据源的信息。
                # 起始时间取更早的那个（更接近真实开始）；
                # 结束信息只在收到终态时补齐，运行中不覆盖已完成数据；
                # 重量取较大值（失败任务的预估终值常小于实际完成值）。
                old_ts = row["start_ts"]
                keep_ts = min(old_ts, st_ts) if old_ts else st_ts
                c.execute(
                    """UPDATE print_history SET
                         start_ts=?, start_time=COALESCE(start_time, ?),
                         end_time=CASE WHEN ?='running' THEN NULL
                                      ELSE COALESCE(?, end_time) END,
                         -- 运行中的任务要把旧的结束信息清掉：
                         -- 回填时曾把「预计结束时刻」写进来，留着会让时长算错。
                         end_ts=CASE WHEN ?='running' THEN NULL
                                     ELSE COALESCE(?, end_ts) END,
                         duration_min=COALESCE(?, duration_min),
                         status=CASE WHEN status='completed' AND ?='running'
                                     THEN status ELSE ? END,
                         total_weight=CASE WHEN total_weight > ? THEN total_weight
                                           ELSE ? END,
                         total_length=CASE WHEN total_length > ? THEN total_length
                                           ELSE ? END,
                         progress=?, layer=?,
                         total_layer=?, nozzle=?, ams_usage=?, weight_final=?,
                         updated_at=?
                       WHERE id=?""",
                    (keep_ts, rec["start_time"],
                     rec["status"], rec["end_time"],
                     rec["status"], rec["end_ts"],
                     rec["duration_min"],
                     rec["status"], rec["status"],
                     rec["total_weight"], rec["total_weight"],
                     rec["total_length"], rec["total_length"],
                     rec["progress"], rec["layer"],
                     rec["total_layer"], rec["nozzle"], ams, wf, now,
                     row["id"]))
                return row["id"], False
            cur = c.execute(
                """INSERT INTO print_history
                   (serial, task_name, start_time, end_time, start_ts, end_ts,
                    duration_min, status, total_weight, total_length, progress,
                    layer, total_layer, nozzle, ams_usage, weight_final, source,
                    created_at, updated_at, bucket)
                   VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (rec["serial"], rec["task_name"], rec["start_time"], rec["end_time"],
                 st_ts, rec["end_ts"], rec["duration_min"], rec["status"],
                 rec["total_weight"], rec["total_length"], rec["progress"],
                 rec["layer"], rec["total_layer"], rec["nozzle"], ams,
                 wf, rec["source"], now, now, bucket))
            return cur.lastrowid, True


# ─────────────────────────── API ───────────────────────────

class Handler(BaseHTTPRequestHandler):
    server_version = "PrintHistory/1.0"

    def log_message(self, fmt, *args):
        pass  # 静默访问日志

    def _send(self, code, obj):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        self._send(204, {})

    def do_GET(self):
        path = self.path.split("?")[0]
        q = self.path.split("?")[1] if "?" in self.path else ""
        # 必须做 URL 解码：浏览器把中文模型名编码成 %E6%94%B6 这样的形式，
        # 不解码的话 LIKE 永远匹配不到（表现为「搜索无结果」）。
        params = dict(parse_qsl(q, keep_blank_values=True)) if q else {}

        if path in ("/", "/health"):
            return self._send(200, {"ok": True, "service": "print-history"})
        if path == "/api/prints":
            return self._send(200, self.query_prints(params))
        if path == "/api/stats":
            return self._send(200, self.query_stats(params))
        if path.startswith("/api/prints/"):
            try:
                pid = int(path.rsplit("/", 1)[1])
            except ValueError:
                return self._send(400, {"error": "非法 id"})
            with db() as c:
                row = c.execute("SELECT * FROM print_history WHERE id=?", (pid,)).fetchone()
            if not row:
                return self._send(404, {"error": "未找到"})
            return self._send(200, dict(row))
        return self._send(404, {"error": "not found"})

    def do_POST(self):
        path = self.path.split("?")[0]
        length = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(length) if length else b"{}"
        try:
            body = json.loads(raw.decode("utf-8") or "{}")
        except Exception:
            return self._send(400, {"error": "非法 JSON"})

        if path == "/api/prints":
            return self._send(200, self.create_print(body))
        if path == "/api/import":
            return self._send(200, self.import_prints(body))
        return self._send(404, {"error": "not found"})

    # ── 查询 ──
    @staticmethod
    def _filter_clauses(p, extra_from=None, extra_to=None):
        """构造 WHERE 片段与参数。

        extra_from / extra_to 用于「近 N 天」这类二次切片：
        传入时覆盖 p 里的 from / to，两者取更严格的那个。
        """
        where, args = [], []
        if p.get("q"):
            where.append("task_name LIKE ?")
            args.append("%" + p["q"] + "%")
        if p.get("status"):
            where.append("status = ?")
            args.append(p["status"])
        if p.get("serial"):
            where.append("serial = ?")
            args.append(p["serial"])
        lo = float(p["from"]) if p.get("from") else None
        hi = float(p["to"]) if p.get("to") else None
        if extra_from is not None:
            lo = extra_from if lo is None else max(lo, extra_from)
        if extra_to is not None:
            hi = extra_to if hi is None else min(hi, extra_to)
        if lo is not None:
            where.append("start_ts >= ?")
            args.append(lo)
        if hi is not None:
            where.append("start_ts <= ?")
            args.append(hi)
        return where, args

    def query_prints(self, p):
        # 分页参数：page（1 起）+ page_size。
        # 旧的 limit / offset 仍然可用（page 优先），方便旧调用方兼容。
        limit = min(int(p.get("limit", 100)), 1000)
        offset = int(p.get("offset", 0))
        page_size = int(p.get("page_size", 0) or 0)
        page = int(p.get("page", 0) or 0)
        if page_size > 0:
            limit = min(page_size, 500)
        if page > 0:
            offset = (page - 1) * limit
        where, args = self._filter_clauses(p)
        sql = "SELECT * FROM print_history"
        if where:
            sql += " WHERE " + " AND ".join(where)
        sql += " ORDER BY start_ts DESC LIMIT ? OFFSET ?"
        args += [limit, offset]
        with db() as c:
            rows = [dict(r) for r in c.execute(sql, args).fetchall()]
            total = c.execute(
                "SELECT COUNT(*) FROM print_history" +
                (" WHERE " + " AND ".join(where) if where else ""),
                args[:-2]).fetchone()[0]
        for r in rows:
            r["ams_usage"] = json.loads(r["ams_usage"]) if r.get("ams_usage") else {}
        pages = max(1, (total + limit - 1) // limit) if limit else 1
        return {
            "total": total, "count": len(rows), "prints": rows,
            "page": page if page > 0 else (offset // limit + 1 if limit else 1),
            "page_size": limit, "pages": pages,
        }

    def query_stats(self, p):
        """统计接口：支持与列表完全一致的筛选条件（q / status / from / to）。

        返回的 recent 是「近 7 / 30 天」切片，同样带上 q / status 条件，
        这样前端不必把全量记录拉下来自己算。
        """
        where, args = self._filter_clauses(p)
        cond = (" WHERE " + " AND ".join(where)) if where else ""
        with db() as c:
            row = c.execute(
                """SELECT COUNT(*) n, COALESCE(SUM(total_weight),0) w,
                          COALESCE(SUM(duration_min),0) d,
                          COUNT(DISTINCT task_name) m,
                          COALESCE(SUM(CASE WHEN status IN
                                ('failed','cancelled','interrupted')
                              THEN 1 ELSE 0 END),0) bad
                   FROM print_history""" + cond, args).fetchone()
            top = c.execute(
                """SELECT task_name, COUNT(*) n, COALESCE(SUM(total_weight),0) w
                   FROM print_history""" + cond +
                " GROUP BY task_name ORDER BY n DESC, w DESC LIMIT 20", args).fetchall()
            # 近 N 天切片：只叠加时间下界，保留 q / status 等其它条件
            now = time.time()
            recent = {}
            for key, days in (("d7", 7), ("d30", 30)):
                w2, a2 = self._filter_clauses(p, extra_from=now - days * 86400)
                c2 = (" WHERE " + " AND ".join(w2)) if w2 else ""
                r2 = c.execute(
                    """SELECT COUNT(*) n, COALESCE(SUM(total_weight),0) w,
                              COALESCE(SUM(duration_min),0) d
                       FROM print_history""" + c2, a2).fetchone()
                recent[key] = {"count": r2["n"], "weight": round(r2["w"], 2),
                               "duration_min": round(r2["d"], 1)}
        return {
            "count": row["n"], "total_weight": round(row["w"], 2),
            "total_duration_min": round(row["d"], 1),
            "distinct_models": row["m"], "abnormal": row["bad"],
            "top_models": [dict(r) for r in top],
            "recent": recent,
        }

    # ── 写入 ──
    def create_print(self, body):
        now = datetime.now().isoformat(timespec="seconds")
        start_time = body.get("start_time") or now
        st_ts = iso_to_ts(start_time) or time.time()
        end_time = body.get("end_time")
        end_ts = iso_to_ts(end_time)
        duration = body.get("duration_min")
        if duration is None and end_ts:
            duration = round((end_ts - st_ts) / 60.0, 1)
        rec = {
            "serial": body.get("serial") or PRINTER_PREFIX,
            "task_name": body.get("task_name") or "手工记录",
            "start_time": start_time,
            "end_time": end_time,
            "start_ts": st_ts,
            "end_ts": end_ts,
            "duration_min": duration,
            "status": body.get("status") or "completed",
            "total_weight": float(body.get("total_weight") or 0),
            "total_length": float(body.get("total_length") or 0),
            "progress": int(body.get("progress") or 100),
            "layer": int(body.get("layer") or 0),
            "total_layer": int(body.get("total_layer") or 0),
            "nozzle": body.get("nozzle") or "",
            "ams_usage": json.dumps(body.get("ams_usage") or {}, ensure_ascii=False),
            "source": body.get("source") or "manual",
            "weight_final": int(body.get("weight_final", 1)),
        }
        col = Collector()
        pid, created = col.upsert(rec)
        return {"id": pid, "created": created}

    def import_prints(self, body):
        """批量导入（用于从 HA recorder 回填历史）。"""
        items = body.get("prints") or []
        col = Collector()
        n_new = n_upd = 0
        for it in items:
            try:
                _, created = col.upsert(it)
                if created:
                    n_new += 1
                else:
                    n_upd += 1
            except Exception as e:
                log("导入失败: %s" % e)
        return {"imported": len(items), "created": n_new, "updated": n_upd}


def main():
    init_db()
    Collector().start()
    srv = ThreadingHTTPServer(("0.0.0.0", PORT), Handler)
    srv.daemon_threads = True
    log("HTTP 服务监听 :%d" % PORT)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        _stop.set()
        srv.shutdown()


if __name__ == "__main__":
    main()
