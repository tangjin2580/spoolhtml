#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""按日期区间 dump 打印相关实体历史，用于人工核对任务边界。"""
import sqlite3
import json
import sys
import datetime

DB = "/opt/1panel/apps/home-assistant/home-assistant/data/home-assistant_v2.db"
PREFIX = "sensor.x2d_20p5bj681002331_"
TZ = datetime.timezone(datetime.timedelta(hours=8))

c = sqlite3.connect("file:%s?mode=ro" % DB, uri=True)

# 参数：起止日期（YYYY-MM-DD）
d0 = sys.argv[1] if len(sys.argv) > 1 else "2026-11-28"
d1 = sys.argv[2] if len(sys.argv) > 2 else "2026-11-30"

lo = datetime.datetime.fromisoformat(d0 + "T00:00:00").replace(tzinfo=TZ).timestamp()
hi = datetime.datetime.fromisoformat(d1 + "T23:59:59").replace(tzinfo=TZ).timestamp()


def fmt(ts):
    return datetime.datetime.fromtimestamp(ts, TZ).strftime("%m-%d %H:%M:%S")


def hist(suffix):
    rows = c.execute(
        """SELECT st.last_updated_ts, st.state, st.attributes_id
           FROM states st JOIN states_meta sm ON st.metadata_id=sm.metadata_id
           WHERE sm.entity_id=? AND st.last_updated_ts BETWEEN ? AND ?
           ORDER BY st.last_updated_ts""",
        (PREFIX + suffix, lo, hi)).fetchall()
    out = []
    for ts, st, aid in rows:
        attrs = {}
        if aid:
            r = c.execute("SELECT shared_attrs FROM state_attributes WHERE attributes_id=?",
                          (aid,)).fetchone()
            if r:
                try:
                    attrs = json.loads(r[0]) or {}
                except Exception:
                    attrs = {}
        out.append((ts, st, attrs))
    return out


for suffix in ("print_status", "start_time", "end_time", "task_name",
               "print_weight", "print_length"):
    print("=" * 80)
    print(suffix)
    print("=" * 80)
    for ts, st, attrs in hist(suffix):
        extra = ""
        if suffix in ("print_weight", "print_length"):
            extra = str({k: v for k, v in attrs.items() if k.startswith("AMS")})
        elif suffix == "task_name":
            extra = str(attrs.get("ams_mapping"))
        print("  %s  %-46s %s" % (fmt(ts), st[:44], extra))
    print()
