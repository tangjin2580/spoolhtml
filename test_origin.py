#!/usr/bin/env python3
"""验证网关 /spool-use 路径在浏览器式 Origin 下可写入，并确认不匹配 Origin 被拒。"""
import json
import urllib.request
import urllib.error

DASH = "http://127.0.0.1:8088"
SID = 10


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
