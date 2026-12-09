#!/usr/bin/env python3
"""验证网关 /spool-use 路径在浏览器式 Origin 下可写入，并确认不匹配 Origin 被拒。

⚠️ 写保护
   通过的用例会真的写库（+1g/次），并刷新 Spoolman 的 last_used。
   即使最后把重量减回去，「上次使用」时间戳也回不去，料卷会被永久污染。
   因此：
     - 默认用 --dry：只跑「应被拒绝」的用例（403/404），不产生任何副作用；
       校验通过路径请用 tests/e2e/test_use_api.py --dry。
     - 实写模式（--write）需显式开启，结束后必须跑 rollback_e2e.py 完整还原。
"""
import json
import sys
import urllib.request
import urllib.error

# 目标地址：默认指向生产网关，可用环境变量 DASH 覆盖
import os
DASH = os.environ.get("DASH", "http://192.168.31.5:8088").rstrip("/")
SID = 10
WRITE = "--write" in sys.argv


def put(url, payload, headers):
    req = urllib.request.Request(url, data=json.dumps(payload).encode(),
                                 headers=headers, method="PUT")
    try:
        r = urllib.request.urlopen(req, timeout=20)
        return r.status, json.loads(r.read())
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode("utf-8", "replace")


def case(label, origin, host, expect):
    h = {"Content-Type": "application/json"}
    if origin is not None:
        h["Origin"] = origin
    if host is not None:
        h["Host"] = host
    st, body = put(f"{DASH}/spool-use/{SID}", {"use_weight": 1}, h)
    used = body.get("used_weight") if isinstance(body, dict) else str(body)[:80]
    ok = "✓" if str(st) == expect else "✗"
    print(f"  {ok} {label:<46} HTTP {st} (期望 {expect})  used_weight={used}")
    return st


if not WRITE:
    print("模式：DRY（只跑应被拒绝的用例，不产生写入）")
    print()
    print("=== Origin 校验矩阵（拒绝路径） ===")
    case("跨源 evil.com", "http://evil.example.com", "192.168.31.5:8088", "403")
    print()
    print("通过路径请用：python3 tests/e2e/test_use_api.py --dry")
    raise SystemExit(0)

print("模式：实写（结束后请跑 rollback_e2e.py）")
print()
print("=== Origin 校验矩阵（spool#10，+1g） ===")
case("同源 IP:8088", "http://192.168.31.5:8088", "192.168.31.5:8088", "200")
case("同源 localhost:8088", "http://127.0.0.1:8088", "127.0.0.1:8088", "200")
case("跨源 evil.com", "http://evil.example.com", "192.168.31.5:8088", "403")
case("无 Origin（非浏览器客户端）", None, "192.168.31.5:8088", "200")

print()
print("=== 回滚 ===")
req = urllib.request.Request(f"{DASH}/spool-use/{SID}", data=json.dumps({"use_weight": -4}).encode(),
                             headers={"Content-Type": "application/json"}, method="PUT")
r = urllib.request.urlopen(req, timeout=20)
print("  回滚 -4g 后 used_weight =", json.loads(r.read())["used_weight"])
print("  ⚠️  last_used 仍被刷新，请执行：python3 tests/e2e/rollback_e2e.py")
