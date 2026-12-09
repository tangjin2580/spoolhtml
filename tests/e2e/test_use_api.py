#!/usr/bin/env python3
"""端到端验证补记通道：网关 PUT /spool-use/<id> → Spoolman use 接口（增量累加）。

⚠️ 写保护
   本测试会真的写库。写入走 Spoolman 的 use 接口，除重量外还会刷新
   last_used —— 即使把重量加回去，「上次使用」的时间戳也回不去。
   因此测试结束后必须执行 rollback_e2e.py 完整还原 spool#10。

   只想验证接口连通性、不想动数据时，用 --dry 模式：
       python3 tests/e2e/test_use_api.py --dry
   dry 模式只发非法值和不存在的 id（都不会产生副作用），
   跳过 +/-1g 的累加验证。
"""
import json
import sys
import urllib.request
import urllib.error

# 目标地址：默认指向生产网关，可用环境变量 DASH 覆盖
import os
DASH = os.environ.get("DASH", "http://192.168.31.5:8088").rstrip("/")
SID = 10  # 未绑定槽位、used=0 的料卷，用完即回滚
DRY = "--dry" in sys.argv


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


print("模式：", "DRY（不产生真实写入）" if DRY else "实写（结束后请跑 rollback_e2e.py）")
print("写入前  updater 读到 used_weight =", updater_used(SID))

if not DRY:
    st, body = put(f"{DASH}/spool-use/{SID}", {"use_weight": 1})
    print(f"PUT +1g  HTTP {st}  返回 used_weight = {body.get('used_weight') if isinstance(body, dict) else body}")
    print("写入后  updater 读到 used_weight =", updater_used(SID))

    st, body = put(f"{DASH}/spool-use/{SID}", {"use_weight": -1})
    print(f"PUT -1g  HTTP {st}  返回 used_weight = {body.get('used_weight') if isinstance(body, dict) else body}")
    print("回滚后  updater 读到 used_weight =", updater_used(SID))

# 非法输入应被 Spoolman 拒绝（无副作用）
st, body = put(f"{DASH}/spool-use/{SID}", {"use_weight": "abc"})
print(f"PUT 非法值 HTTP {st}  {str(body)[:120]}")

# 不存在的料卷（无副作用）
st, body = put(f"{DASH}/spool-use/999999", {"use_weight": 1})
print(f"PUT 不存在料卷 HTTP {st}  {str(body)[:120]}")

if not DRY:
    print()
    print("⚠️  重量已平，但 last_used 已被刷新。请执行：python3 tests/e2e/rollback_e2e.py")
