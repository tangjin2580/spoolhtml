# 纺车工 Spoolman · 3D 打印耗材管理控制台

基于 [Spoolman](https://github.com/DonkeyKong80/Spoolman) 的 3D 打印耗材管理系统前端。
纯静态 ES Modules 应用，无构建框架依赖；对接 Spoolman / Home Assistant / 历史记录三个后端服务。

线上地址：`http://192.168.31.5:8088`

---

## 功能

| 页面 | 说明 |
|---|---|
| **总览** | 耗材总数 / 库存总重量 / 可用耗材 / 已绑定托盘 / 低库存五项核心指标；当前打印任务（进度、层数、预计完成、喷嘴、本次用料、AMS 槽位与耗材检测异常）；库存可视化（材料类型环形图、容量条、真实耗材色分布、低库存清单、AMS 槽位用料）；最近活动时间线（消耗 / 新增 / 修改 / 打印任务） |
| **托盘** | AMS 与外轴槽位状态、每槽耗材与剩余量、展开收起 |
| **消耗** | 耗材消耗图表、按材料 / 品牌 / 颜色统计、补记本次消耗 |
| **库存** | 耗材清单与材料视角盘点，支持 `?focus=<id>` 定位高亮 |
| **历史** | 打印任务记录与统计，多级筛选与分页 |

- 四套主题：**昼白（默认）/ 深夜 / 日落 / 晨曦**，暖橙色相统一品牌色
- 全部指标取自真实 API，不生成任何伪造统计值

---

## 目录结构

```
src/                 源码（改这里）
├── index.html       单页骨架
├── css/             01-tokens → 14-pager 分层样式
└── js/
    ├── core/        dom / api / icons / spools / hash 等基础设施
    ├── modules/     各功能页（stats / print / activity / inventory / theme …）
    ├── router.js    hash 路由（#/view/sub?focus=id）
    └── render.js    渲染调度
web/                 构建产物 = 部署物（勿直接改）
tools/               build.js 构建、check-*.js 静态检查、serve.js 本地服务、截图工具
tests/
├── probes/          CDP headless 回归探针（16 个）
└── e2e/             Python 端到端测试（补记通道 / Origin 校验 / 回滚核验）
legacy/              旧版单文件实现归档（index.html + dashboard.* + custom.*）
assets/              字体
gateway/             nginx 反代配置 + compose（部署到 NAS）
history/             历史记录服务（Python）+ compose
```

---

## 开发

```bash
npm install          # 仅探针需要 ws
npm run build        # src/ → web/（改完源码必须执行）
npm run check        # 循环依赖 / 漏 import / 导出名校验
npm run serve        # http://127.0.0.1:8097 ，静态读 web/，API 转发到 NAS
npm test             # 跑全部回归探针（需本地 Chrome）
```

> ⚠️ `tools/serve.js` 的静态根是 **`web/`**（构建产物），不是 `src/`。
> 改完源码忘了 `npm run build`，本地页面不会变。

---

## 部署到 NAS

```bash
node tools/build.js
tar -cf - -C web index.html css js | ssh -p 8022 lixin@192.168.31.5 \
  'cd /vol1/1000/Dockers/spoolman-updater/web && tar -xf - && find . -name "._*" -delete && chmod -R 644 index.html css js'
```

**只有 `index.html` 变了才需要重建容器**：

```bash
ssh -p 8022 lixin@192.168.31.5 'cd /vol1/1000/Dockers/spoolman-updater && docker compose up -d --force-recreate spoolman-updater'
```

原因：compose 中 `./web/index.html:/app/wwwroot/index.html:ro` 是**单文件 bind mount**，
容器启动时锁定 inode，tar 解包换 inode 后容器仍读旧内容。目录挂载的 `css/`、`js/` 无此问题。

---

## 回归探针

全部为 CDP headless 脚本，位于 `tests/probes/`，输出 JSON：

```bash
node tests/probes/ov_probe.js      http://192.168.31.5:8088   # 总览专项（指标卡/环形图/响应式/主题）
node tests/probes/regress_probe.js http://192.168.31.5:8088   # 全局回归
node tests/probes/theme_probe.js   http://192.168.31.5:8088   # 主题切换 / 持久化
node tests/probes/print_probe.js   http://192.168.31.5:8088   # 打印任务 + 补记弹窗
node tests/probes/act_pager_probe.js http://192.168.31.5:8088 # 活动流分页
node tests/probes/tray_probe.js    http://192.168.31.5:8088   # 托盘展开收起
node tests/probes/nav_probe.js     http://192.168.31.5:8088   # 导航胶囊
node tests/probes/route_probe.js   http://192.168.31.5:8088   # hash 路由
```

Python 端到端测试位于 `tests/e2e/`（需服务已启动）：

```bash
python3 tests/e2e/test_use_api.py    # 补记通道：网关 PUT → Spoolman use
python3 tests/e2e/test_origin.py     # Origin 校验：匹配放行 / 不匹配拒绝
python3 tests/e2e/rollback_e2e.py    # 回滚写入并核验料卷未被污染
```

> 输出请**重定向到文件再解析**，不要 `| head`（SIGPIPE 会造成假失败）。
> 探针截图统一输出到系统临时目录 `/tmp`，不会弄脏项目根；
> 需要归档时用 `SHOT_DIR=<目录> node <probe>.js <base>` 指定输出位置。

---

## 设计约定

- **色彩三分**：品牌橙 `--accent` 只用于交互与强调（进度条、按钮、当前项、hover）；
  状态色 `--ok / --warn / --danger` 只用于语义（充足=绿、偏低=琥珀、告急=红）；
  材料分类色与真实耗材 HEX 属第三类，不可与状态色混用
- **顶栏规格**：按钮统一 28px 高、透明底、`--txt-2` 文字，hover → `--txt` + `--hover` 底
- **CSS 特异性**：`02-layout.css` 的 `.topbar-tools button`（0,1,1）会压过子组件（0,1,0），
  顶栏内子组件需写成 `.theme-picker .theme-item`（0,2,0）
- **border-box**：项目全局 `border-box`，第三方组件里 `width:2px + border:2px` 的圆点
  会被压成 2px 见方，需显式声明 `box-sizing` 或一次性算好总尺寸
- 图表优先手写 SVG，不引图表库；代码注释用中文

---

## 技术栈

原生 ES Modules + hash 路由 · CSS 自定义属性多主题 · 手写 SVG 环形图 · CDP 无头回归
