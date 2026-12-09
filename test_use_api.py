#!/usr/bin/env python3
"""端到端验证补记通道：网关 PUT /spool-use/<id> → Spoolman use 接口（增量累加）。"""
import json
import urllib.request
import urllib.error

DASH = "http://127.0.0.1:8088"
SID = 10  # 未绑定槽位、used=0 的料卷，用完即回滚


def get(url):
    return json.loads(urllib.request.urlopen(url, timeout=20).read())


def put(url, payload):
    req = urllib.request.Request(url, data=json.dumps(payload).encode(),
                                 headers={"Content-Type": "application/json"}, method="PUT")
    try:
        r = urllib.request.urlopen(req, timeout=20)
        return r.status, json.loads(r.read())
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode("utf-8", "replace")


def updater_used(sid):
    d = get(f"{DASH}/spools")
    spools = d.get("spools", d) if isinstance(d, dict) else d
    for s in spools:
        if s.get("id") == sid:
            return s.get("used_weight")
    return None


print("写入前  updater 读到 used_weight =", updater_used(SID))

st, body = put(f"{DASH}/spool-use/{SID}", {"use_weight": 1})
print(f"PUT +1g  HTTP {st}  返回 used_weight = {body.get('used_weight') if isinstance(body, dict) else body}")
print("写入后  updater 读到 used_weight =", updater_used(SID))

st, body = put(f"{DASH}/spool-use/{SID}", {"use_weight": -1})
print(f"PUT -1g  HTTP {st}  返回 used_weight = {body.get('used_weight') if isinstance(body, dict) else body}")
print("回滚后  updater 读到 used_weight =", updater_used(SID))

# 非法输入应被 Spoolman 拒绝
st, body = put(f"{DASH}/spool-use/{SID}", {"use_weight": "abc"})
print(f"PUT 非法值 HTTP {st}  {str(body)[:120]}")

# 不存在的料卷
st, body = put(f"{DASH}/spool-use/999999", {"use_weight": 1})
print(f"PUT 不存在料卷 HTTP {st}  {str(body)[:120]}")
