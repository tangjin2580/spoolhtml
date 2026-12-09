#!/usr/bin/env python3
"""回滚 e2e 测试写入的 12.5g，并核验各料卷现状未被污染。"""
import json
import urllib.request

DASH = "http://127.0.0.1:8088"


def get(url):
    return json.loads(urllib.request.urlopen(url, timeout=20).read())


def put(url, payload, headers=None):
    h = {"Content-Type": "application/json"}
    if headers:
        h.update(headers)
    req = urllib.request.Request(url, data=json.dumps(payload).encode(), headers=h, method="PUT")
    return json.loads(urllib.request.urlopen(req, timeout=20).read())


print("=== 回滚 spool#10 的 12.5g ===")
r = put(f"{DASH}/spool-use/10", {"use_weight": -12.5},
        {"Origin": "http://192.168.31.5:8088", "Host": "192.168.31.5:8088"})
print("  used_weight =", r["used_weight"], "（应为 0.0）")

print()
print("=== 各料卷最终现状 ===")
d = get(f"{DASH}/spools")
spools = d.get("spools", d) if isinstance(d, dict) else d
total = 0
for s in sorted(spools, key=lambda x: x["id"]):
    if not s.get("used_weight"):
        continue
    f = s.get("filament") or {}
    total += s["used_weight"]
    print("  id=%-3s %-24s used=%-8s rem=%-8s last_used=%s" % (
        s["id"], f"{f.get('vendor',{}).get('name','')} {f.get('name','')}"[:24],
        s.get("used_weight"), s.get("remaining_weight"), s.get("last_used")))
print(f"  合计已用 = {round(total, 1)} g")

print()
print("=== 生产料卷 spool#6（本次打印用料）核验 ===")
for s in spools:
    if s.get("id") == 6:
        f = s.get("filament") or {}
        print(f"  {f.get('vendor',{}).get('name')} {f.get('name')}")
        print(f"  used_weight = {s.get('used_weight')} g（应为 288，未被 e2e 污染）")
        print(f"  remaining   = {s.get('remaining_weight')} g")
