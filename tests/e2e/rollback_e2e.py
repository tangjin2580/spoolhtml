#!/usr/bin/env python3
"""回滚 e2e 探针对 spool#10 的写入，并完整还原其使用痕迹。

背景
----
Spoolman 的 use 接口是「增量累加」，每次写入都会刷新 last_used。
只把重量减回去，时间戳却留在原地 —— 料卷会永远显示「刚刚用过」，
而它其实从未上机。因此回滚必须同时清掉 first_used / last_used。

注意：PATCH /api/v1/spool/<id> 直接打 7912 端口，需要 Origin 白名单。
这里带 Origin + Host 头走网关的 /spools 反代（若网关放行），
失败时再回退到直连 7912。
"""
import json
import urllib.request
import urllib.error

# 目标地址：默认指向生产网关，可用环境变量 DASH 覆盖
import os
DASH = os.environ.get("DASH", "http://192.168.31.5:8088").rstrip("/")
SPOOLMAN = "http://192.168.31.5:7912"
SID = 10


def get(url):
    return json.loads(urllib.request.urlopen(url, timeout=20).read())


def put(url, payload, headers=None):
    h = {"Content-Type": "application/json"}
    if headers:
        h.update(headers)
    req = urllib.request.Request(url, data=json.dumps(payload).encode(), headers=h, method="PUT")
    return json.loads(urllib.request.urlopen(req, timeout=20).read())


def patch(url, payload, headers=None):
    h = {"Content-Type": "application/json"}
    if headers:
        h.update(headers)
    req = urllib.request.Request(url, data=json.dumps(payload).encode(), headers=h, method="PATCH")
    return json.loads(urllib.request.urlopen(req, timeout=20).read())


def spool_of(sid):
    d = get(f"{DASH}/spools")
    spools = d.get("spools", d) if isinstance(d, dict) else d
    for s in spools:
        if s.get("id") == sid:
            return s
    return None


def clear_timestamps(sid):
    """清空 first_used / last_used，让料卷回到「从未使用」的状态。"""
    # 走网关的反代路径（Host 与 Origin 一致才不会被 Spoolman 拒绝）
    for base, headers in (
        (DASH, {"Origin": DASH, "Host": "192.168.31.5:8088"}),
        (SPOOLMAN, {"Origin": SPOOLMAN, "Host": "192.168.31.5:7912"}),
    ):
        try:
            patch(f"{base}/api/v1/spool/{sid}" if base == SPOOLMAN else f"{base}/spools/{sid}",
                  {"first_used": None, "last_used": None}, headers)
            return base
        except urllib.error.HTTPError as e:
            print(f"  ! {base} 返回 {e.code}，尝试下一个入口")
        except Exception as e:  # noqa: BLE001
            print(f"  ! {base} 失败：{e}")
    return None


before = spool_of(SID)
if not before:
    raise SystemExit(f"找不到 spool#{SID}")
print(f"回滚前  used_weight={before.get('used_weight')}  "
      f"first_used={before.get('first_used')}  last_used={before.get('last_used')}")

print()
print("=== 1) 回滚重量（增量归零） ===")
if (before.get("used_weight") or 0) != 0:
    r = put(f"{DASH}/spool-use/{SID}", {"use_weight": -before["used_weight"]},
            {"Origin": "http://192.168.31.5:8088", "Host": "192.168.31.5:8088"})
    print("  used_weight =", r["used_weight"], "（应为 0.0）")
else:
    print("  已是 0，无需回滚")

print()
print("=== 2) 清除 first_used / last_used ===")
ok = clear_timestamps(SID)
print("  已通过", ok, "清除" if ok else "清除失败（需手动处理）")

print()
print("=== 3) spool#10 最终状态 ===")
after = spool_of(SID)
print(f"  used_weight   = {after.get('used_weight')}")
print(f"  remaining     = {after.get('remaining_weight')}")
print(f"  first_used    = {after.get('first_used')}")
print(f"  last_used     = {after.get('last_used')}")
print(f"  location      = {after.get('location')}")

print()
print("=== 4) 全部料卷现状 ===")
d = get(f"{DASH}/spools")
spools = d.get("spools", d) if isinstance(d, dict) else d
total = 0
for s in sorted(spools, key=lambda x: x["id"]):
    if not s.get("used_weight") and not s.get("last_used"):
        continue
    f = s.get("filament") or {}
    total += s.get("used_weight") or 0
    print("  id=%-3s %-24s loc=%-8s used=%-8s last_used=%s" % (
        s["id"], f"{f.get('vendor',{}).get('name','')} {f.get('name','')}"[:24],
        s.get("location"), s.get("used_weight"), s.get("last_used")))
print(f"  合计已用 = {round(total, 1)} g")
