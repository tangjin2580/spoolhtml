#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""从 HA recorder 回溯历史打印任务，导出为 JSON 供导入。

在 HA 主机（192.168.31.251）上执行。

策略：
  1. 用 print_status 的状态迁移切出任务区间（slicing/prepare/running → finish/failed）。
     这是唯一能把「相邻的两次打印」分开的可靠信号。
  2. start_time / end_time 实体只用来「定位」精确的起止时刻，
     候选必须落在区间附近（±2 小时），从而排除打印机残留的旧值。
  3. 仍在进行中的任务，区间延伸到当下，保证能取到最新的重量。
  4. print_weight / print_length 取区间内最大值；AMS 分槽属性给出各槽位分摊。

输出：print_history_import.json
"""

import json
import math
import re
import sqlite3
import datetime
import sys

DB = "/opt/1panel/apps/home-assistant/home-assistant/data/home-assistant_v2.db"
PREFIX = "sensor.x2d_20p5bj681002331_"
SERIAL = "x2d_20p5bj681002331"
OUT = "/tmp/print_history_import.json"
TZ = datetime.timezone(datetime.timedelta(hours=8))   # Asia/Shanghai
NEAR = 2 * 3600        # 候选时间与区间边界的最大容差

c = sqlite3.connect("file:%s?mode=ro" % DB, uri=True)


def q(sql, args=()):
    return c.execute(sql, args).fetchall()


def entity_hist(suffix):
    eid = PREFIX + suffix
    rows = q(
        """SELECT st.last_updated_ts, st.state, st.attributes_id
           FROM states st JOIN states_meta sm ON st.metadata_id=sm.metadata_id
           WHERE sm.entity_id=? ORDER BY st.last_updated_ts""", (eid,))
    out = []
    for ts, st, aid in rows:
        attrs = {}
        if aid:
            r = q("SELECT shared_attrs FROM state_attributes WHERE attributes_id=?", (aid,))
            if r:
                try:
                    attrs = json.loads(r[0][0]) or {}
                except Exception:
                    attrs = {}
        out.append((ts, st, attrs))
    return out


def iso_to_ts(s):
    if not s or s in ("unknown", "unavailable"):
        return None
    try:
        return datetime.datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp()
    except Exception:
        return None


def fmt(ts):
    if not ts:
        return "—"
    return datetime.datetime.fromtimestamp(ts, TZ).strftime("%Y-%m-%d %H:%M")


status_hist = entity_hist("print_status")
task_hist = entity_hist("task_name")
start_hist = entity_hist("start_time")
end_hist = entity_hist("end_time")
weight_hist = entity_hist("print_weight")
length_hist = entity_hist("print_length")
prog_hist = entity_hist("print_progress")
layer_hist = entity_hist("current_layer")
tlayer_hist = entity_hist("total_layer_count")

print("载入：status=%d task=%d weight=%d" %
      (len(status_hist), len(task_hist), len(weight_hist)), file=sys.stderr)


def parse_ams(attrs):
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
        out["%s-%s" % (m.group(1), m.group(2))] = {
            "unit": int(m.group(1)), "tray": int(m.group(2)), "value": val}
    return out


def pick_time(hist, anchor, lo_bound=None, hi_bound=None):
    """在候选中挑「值的时间」最接近 anchor 的一个。

    lo_bound / hi_bound 限定值的合法区间，用来剔除残留的旧值。
    """
    best = None
    for t, s, a in hist:
        vts = iso_to_ts(s)
        if vts is None:
            continue
        if lo_bound is not None and vts < lo_bound:
            continue
        if hi_bound is not None and vts > hi_bound:
            continue
        d = abs(vts - anchor)
        if d > NEAR:
            continue
        if best is None or d < best[0]:
            best = (d, s, vts)
    if best is None:
        return None, None
    return best[1], best[2]


def pick_name(lo, hi):
    name = None
    for t, s, a in task_hist:
        if lo <= t <= hi and s and s != "unknown":
            name = s
    if not name:
        for t, s, a in task_hist:
            if t <= lo and s and s != "unknown":
                name = s
            else:
                break
    return name


def pick_num(hist, lo, hi):
    best = 0.0
    ams = {}
    for t, s, a in hist:
        if not (lo <= t <= hi):
            continue
        try:
            v = float(s)
        except (TypeError, ValueError):
            continue
        if v > best:
            best = v
        pa = parse_ams(a)
        if pa:
            ams = pa
    return best, ams


def last_int(hist, lo, hi):
    val = 0
    for t, s, a in hist:
        if lo <= t <= hi:
            try:
                val = int(float(s))
            except (TypeError, ValueError):
                pass
    return val


# ── 1. 按 print_status 切任务区间 ──
# 只有 finish / failed / idle 能作为任务终点。
# unavailable / offline 是断线抖动（打印机重连时会连着报 finish/offline），
# 用它们收尾会把一个任务腰斩成两段。
BOUNDARY = {"slicing", "prepare", "running", "pause"}
TERMINAL = {"finish", "failed", "idle"}
LOOKAHEAD = 300

states = [(ts, st) for ts, st, a in status_hist]
segments = []
seg_start = None
for i, (ts, st) in enumerate(states):
    if st in BOUNDARY:
        if seg_start is None:
            seg_start = ts
    elif st in TERMINAL:
        if seg_start is not None:
            end_ts, end_st = ts, st
            # unavailable 之后常补一个 finish，向后前瞻取真正的终态
            for j in range(i + 1, len(states)):
                if states[j][0] - ts > LOOKAHEAD:
                    break
                if states[j][1] in ("finish", "failed"):
                    end_ts, end_st = states[j][0], states[j][1]
                    break
            segments.append((seg_start, end_ts, end_st))
            seg_start = None

if seg_start is not None:
    segments.append((seg_start, states[-1][0], "running"))

print("切出 %d 个任务区间" % len(segments), file=sys.stderr)

# ── 2. 提取 ──
now_ts = datetime.datetime.now(TZ).timestamp()
prints = []

for lo, hi, final_status in segments:
    open_task = final_status == "running"
    eff_hi = max(hi, lo + 1)
    if open_task:
        eff_hi = max(eff_hi, now_ts)

    name = pick_name(lo, eff_hi)
    if not name:
        continue

    # 起点：start_time 实体中「值最接近区间起点」的有效值。
    # 打印机切 slicing 时写整分钟值、切 running 时写精确秒值，
    # 后者更贴近真实开始时刻，取「最接近」即可稳定命中。
    cands = []
    for t, s, a in start_hist:
        vts = iso_to_ts(s)
        if vts is None:
            continue
        if vts < lo - NEAR or vts > hi + NEAR:
            continue
        d = abs(vts - lo)
        if d > NEAR:
            continue
        cands.append((d, vts, s))
    start_iso = st_ts = None
    if cands:
        best = min(cands, key=lambda x: x[0])
        start_iso, st_ts = best[2], best[1]
    if st_ts is None:
        st_ts = lo
        start_iso = datetime.datetime.fromtimestamp(lo, datetime.UTC).isoformat()

    # 终点：end_time 实体中，值最接近区间终点且 >= 起点
    end_iso, en_ts = pick_time(end_hist, hi,
                               lo_bound=st_ts, hi_bound=hi + NEAR)
    if open_task:
        # 还在打印：end_time 实体给出的是「预计结束时刻」，
        # 不是已打印时长，不能写进历史，否则时长会算错。
        end_iso, en_ts = None, None
    elif en_ts is None:
        en_ts = hi

    weight, ams_w = pick_num(weight_hist, lo, eff_hi)
    length, ams_l = pick_num(length_hist, lo, eff_hi)

    ams = {}
    for k, v in ams_w.items():
        ams[k] = {"unit": v["unit"], "tray": v["tray"], "weight": v["value"]}
    for k, v in ams_l.items():
        if k in ams:
            ams[k]["length"] = v["value"]
        else:
            ams[k] = {"unit": v["unit"], "tray": v["tray"], "length": v["value"]}

    if final_status == "finish":
        status = "completed"
    elif final_status == "failed":
        status = "failed"
    elif final_status == "idle":
        status = "cancelled"
    elif final_status in ("offline", "unavailable"):
        status = "interrupted"
    else:
        status = "running"

    # 重量语义：正常完成的打印，重量是实际消耗；
    # 失败/取消的任务，Bambu Cloud 上报的是切片预估终值，参考价值有限。
    weight_final = status in ("completed", "running")

    duration = None
    if en_ts and en_ts > st_ts:
        duration = round((en_ts - st_ts) / 60.0, 1)

    # 与采集器一致的时间桶（5 分钟），保证同一任务在两边能合并
    bucket = math.floor(st_ts / 300) * 300

    prints.append({
        "serial": SERIAL,
        "task_name": name,
        "start_time": start_iso,
        "end_time": end_iso,
        "start_ts": st_ts,
        "end_ts": en_ts,
        "duration_min": duration,
        "status": status,
        "total_weight": weight,
        "total_length": length,
        "progress": last_int(prog_hist, lo, eff_hi),
        "layer": last_int(layer_hist, lo, eff_hi),
        "total_layer": last_int(tlayer_hist, lo, eff_hi),
        "nozzle": "",
        "ams_usage": ams,
        "source": "recorder",
        "weight_final": weight_final,
        "bucket": bucket,
    })

print("提取到 %d 条记录" % len(prints), file=sys.stderr)

with open(OUT, "w", encoding="utf-8") as f:
    json.dump({"prints": prints}, f, ensure_ascii=False, indent=1)

print("=" * 106)
print("%-17s %-40s %-11s %-9s %-8s" % ("开始时间", "任务名", "状态", "重量g", "时长m"))
print("=" * 106)
for p in sorted(prints, key=lambda x: x["start_ts"] or 0):
    print("%-17s %-40s %-11s %-9s %-8s" % (
        fmt(p["start_ts"]), p["task_name"][:38], p["status"],
        ("%.2f" % p["total_weight"]) if p["total_weight"] else "—",
        ("%.0f" % p["duration_min"]) if p["duration_min"] else "—"))
print("=" * 106)
print("合计 %d 条，总用量 %.1f g" % (len(prints), sum(p["total_weight"] for p in prints)))
print("输出: %s" % OUT)
