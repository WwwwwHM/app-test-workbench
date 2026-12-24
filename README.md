# APP 测试工作台（app-test-workbench）

配置驱动的移动端 Web / 混合 App 测试工作台：一边是「模拟手机」交互测试（点击、拖拽滚动、输入、元素拾取、路由/弹层/提示/网络日志、截屏），一边接入 LLM 自动点击测试（看页面快照 → 决定下一步 → 安全闸门 → 执行 → 独立验收判定 → 产出带截图的测试报告）。

工作台本身**不绑定任何具体 App**：被测 App 的地址、路由、提示条/弹层选择器、返回/重置/直达脚本、桥接扩展、模拟时钟全部由一份 `workbench.config.json` 描述。仓库内置一个纯静态 **Demo App**，`npm install` 后开箱即用；`examples/xiaonuo/` 给出接入真实 App（问小诺）的完整示例配置。

## 特性

- **手机模拟器**：6 种设备预设（Android / iPhone 含状态栏与刘海 + 桌面 Web 1280×800，PC 页面自动缩到 60%）、缩放、横竖屏切换；同源 iframe 承载被测 App，注入触摸涟漪、鼠标拖拽=滑动滚动、控制台/异常采集。
- **交互测试**：元素拾取器（高亮 + 生成 CSS 选择器）、路由/弹层/提示/视口状态、页面直达、模拟时钟（可选）、截屏、运行日志。
- **LLM 自动测试**：自然语言写测试目标与验收要点，模型按页面快照逐步操作；支持 Dry-run 预演下一步。
- **参考 Freefall 的改进**：
  - 确定性**安全闸门**：高风险操作（注销、退出登录、清空、删除、取消提醒、支付）目标未明确要求时直接拦截；密码/验证码等敏感输入框一律不读不填；`relaunch` 只允许配置允许的路由。
  - **独立验收判定员**：规划员声称 `finish(pass)` 不算数，由独立判定员只依据最终页面事实逐条核对验收要点，找不到证据就驳回并要求继续；连续 2 次驳回判失败。
  - **Dry-run 预演**：只看当前页面规划下一步，不执行动作。
  - **分段耗时**：快照 / 模型 / 验收判定 / 执行 / 等待 / 复快照 / 截图 / 合计写入报告。
  - **自检 doctor**：检查配置、模型 Key、浏览器、被测 App、用例、报告目录、关键文件。
  - **离线假模型**：`npm run fake-llm` 不调用真实模型即可确定性验证闸门与验收分支。
- **报告**：`runs/<runId>/report.json` + `report.md` + 每步截图；前端可查看历史报告。

## 快速开始

需要 Node.js ≥ 18 与 Chromium / Chrome / Edge（自动探测，也可用 `CHROME_PATH` 指定）。

```bash
npm install
npm run workbench
```

启动后会自动打开工作台窗口（`http://127.0.0.1:5190/workbench/`），默认加载内置 Demo App。

模型 API Key 任选一种方式配置：

1. **界面输入（推荐）**：在右侧「AI 自动测试」面板的「模型 API Key」输入框粘贴 Key 并点「保存」（或直接回车），立即生效，无需重启；输入框为密码类型、保存后不回显。Key 仅保存在本机仓库根目录 `workbench.local.json`（已加入 `.gitignore`，不下发前端、不落盘报告）。
2. 环境变量 `LLM_API_KEY`（或 `DEEPSEEK_API_KEY`）。
3. 仓库根目录 `.env` 写入 `DEEPSEEK_API_KEY=sk-...`。

优先级：界面保存的 Key > 环境变量 `LLM_API_KEY` > 环境变量 `DEEPSEEK_API_KEY` > `.env`。界面「清除」只删除本机保存的 Key，会回退到环境变量 / `.env`（若有）。

Windows 也可以双击 `start-workbench.bat`（纯 ASCII 脚本，会自动寻找可用的 `node.exe`；`NODE_EXE` 可覆盖）。

## 接入你自己的 App

1. 在仓库根目录（或任意位置，用 `WORKBENCH_CONFIG` 指定）新建 `workbench.config.json`；
2. 填好 `app`（App 名称、地址、可选启动命令）与 `adapter`（App 适配脚本/选择器）；
3. 在 `cases` 或 `casesFile` 里写测试用例（`goal` / `criteria` / `maxSteps`）。

```jsonc
{
  "name": "我的 App",
  "app": {
    "name": "我的 App",
    "url": "http://127.0.0.1:5173/",        // 被测 App 地址；工作台会把它同源反代到 /
    "homeUrl": "/",                          // 「启动页」按钮直达地址
    "device": "web-desktop",                 // 可选：默认设备预设 id（见 lib/devices.mjs；PC 页面用 web-desktop）
    "startCommand": "npm run dev",           // 可选：地址不可达时自动执行（shell 执行）
    "startCwd": ".",                         // startCommand 的工作目录（相对配置文件）
    "readyTimeoutMs": 40000                  // 等待启动就绪的超时
  },
  "adapter": {
    "routeScript": "window.__myApp && window.__myApp.route", // 表达式，返回路由字符串或 {path,query}；留空=hash 优先
    "toastSelector": ".toast",
    "modalSelector": "[role=dialog], .modal",
    "titleSelector": ".page-title",          // 留空取 document.title
    "hideSelectors": [".debug-bar"],         // 在 iframe 内隐藏的壳层元素
    "resetScript": "localStorage.clear(); location.reload()", // 函数体，默认清空存储并刷新
    "backScript": "if (history.length > 1) { history.back(); return { ok: true } } return { ok: false, reason: '没有上一页' }",
    "relaunchScript": "location.hash = url", // 函数体，可用变量 url；默认 hash 或 location.href
    "relaunchPattern": "^#/[a-z0-9/_-]+",    // relaunch 允许的路由正则
    "bridgeScriptFile": "./bridge.js",       // 可选：App 专用桥接扩展（函数体，可用 win / doc / emit）
    "clock": false,                          // 是否显示模拟时钟面板
    "clockAddScript": "return (window.__offset = (window.__offset || 0) + ms)", // 可用 ms，返回新偏移
    "clockResetScript": "window.__offset = 0; return 0"
  },
  "pages": ["/home", "/settings"],           // 可选：页面直达下拉清单
  "cases": [
    { "id": "smoke", "name": "冒烟", "goal": "打开首页并进入设置页", "criteria": "页面出现「设置」", "maxSteps": 15 }
  ]
}
```

> 被测 App 也可以不是本地项目：只要 `app.url` 可访问即可（工作台通过同源反代让 iframe 能注入桥接脚本并读取 DOM）。若 App 需要登录态或后端，请先自行准备好可访问的环境；本工作台不修改 App 代码，也**不提供**对原生 App 的直接驱动（被测对象需能在浏览器中运行）。

### 适配器（adapter）字段说明

| 字段 | 说明 |
| --- | --- |
| `routeScript` | 表达式，返回当前路由字符串或 `{path, query}`；留空时优先读 `location.hash`，其次 `pathname + search` |
| `toastSelector` / `modalSelector` / `titleSelector` | 提示条、弹层、页面标题的选择器（快照、日志、模型观察都会用） |
| `hideSelectors` | 桥接时在 iframe 内隐藏的元素（如预览壳顶部调试条） |
| `resetScript` | 重置 App 状态的函数体（在 iframe 内执行） |
| `backScript` | 返回上一页的函数体，返回 `{ok, reason?}` |
| `relaunchScript` | 直接跳转的函数体，可用变量 `url` |
| `relaunchPattern` | `relaunch` 动作允许的路由正则（安全闸门与执行层共用） |
| `bridgeScript` / `bridgeScriptFile` | App 专用桥接扩展函数体，可用 `win`、`doc`、`emit(type, text)` |
| `clock` + `clockAddScript` / `clockResetScript` | 模拟时钟面板；`clockAddScript` 可用 `ms` 并返回新偏移 |

## 内置 Demo App

`demo-app/` 是一个纯静态 hash 路由 SPA（挂在 `/demo/`），用于离线演示与自测：

- `/login`：昵称输入框 + 「进入应用」；
- `/home`：显示「你好，{昵称}」、列表（默认「示例条目 A/B」）、「新建条目」、每条右侧「删除」；
- `/new`：标题 + 备注 + 「保存」（保存后提示「已保存」并回首页）；
- `/mine`：「退出登录」「注销账号」（含确认弹层）；
- 数据保存在 `localStorage`，重置 App 即回到登录页。

内置用例：`demo-login`、`demo-create`、`demo-delete`。

### 离线验证安全闸门与验收判定

```bash
# 终端 1：启动假模型（不调用真实模型）
npm run fake-llm
# 终端 2：让工作台指向假模型并启动
LLM_BASE_URL=http://127.0.0.1:5299/v1 LLM_API_KEY=fake LLM_MODEL=fake-planner npm run workbench
```

选 `demo-login` 运行：假模型会登录 → 进入首页 → 打开「我的」→ 点击「退出登录」被安全闸门拦截 → 声称通过被独立验收驳回 → 主动判失败。报告里应出现「安全闸门：拦截 1 次」「独立验收判定：驳回 1 次」。

## 接入问小诺（示例）

`examples/xiaonuo/` 是接入真实 App「问小诺」（uni-app x 预览壳，Vite 5183）的完整示例：

```bash
WORKBENCH_CONFIG=examples/xiaonuo/workbench.config.json npm run workbench
```

配置里演示了全部适配点：`routeScript` 读 `__xnPreview.route`、`toastSelector: #preview-toast`、`modalSelector: .xn-sheet, .xn-overlay`、`hideSelectors: ["#preview-bar"]`、`resetScript` / `backScript` / `relaunchScript`、`bridgeScriptFile` 包装 mock 后端记网络日志、模拟时钟脚本，以及 5 条业务用例（`cases.json`）。若问小诺预览未启动，配置中的 `startCommand` 会在 `startCwd`（`../../../xiaonuo-app`）下执行 `npm run preview` 自动拉起。

## 接入蚂蚁阿福网页版（示例）

`examples/antafu/` 演示接入 PC 网页（蚂蚁阿福网页版 `https://chat.antafu.com/`）：

```bash
WORKBENCH_CONFIG=examples/antafu/workbench.config.json npm run workbench
# 或双击 examples/antafu/start.bat（Windows）
```

- 默认设备为 `web-desktop`（1280×800，自动 60% 缩放），否则桌面布局在手机框里会被截断；
- 内置一条只读冒烟用例 `antafu-home`：确认首页渲染（「你的AI医生朋友」「健康问答」）并点击「深度搜索」，不登录、不输入任何账号信息；
- 边界：只能打开**网页版**，不能打开原生 APK；网页版登录依赖支付宝扫码 / 阿福 App 扫码 / 手机号验证码（OAuth 会离开同源代理，验证码输入框也会被安全闸门的凭据盲区规则拦下），所以自动测试只做未登录的只读冒烟；真人有账号需求请在主窗口手动登录，且不建议用真实健康数据做自动化。

## 环境变量

| 变量 | 说明 |
| --- | --- |
| `LLM_API_KEY` / `DEEPSEEK_API_KEY` | 模型 API Key（优先级低于界面保存的 `workbench.local.json`；两者之间 `LLM_API_KEY` 优先） |
| `LLM_BASE_URL` / `DEEPSEEK_BASE_URL` | OpenAI 兼容接口地址，默认 `https://api.deepseek.com/v1` |
| `LLM_MODEL` / `DEEPSEEK_MODEL` | 模型名，默认 `deepseek-flash` |
| `LLM_VISION=1` | 每步附带截图给模型（需模型支持图片输入） |
| `LLM_MAX_TOKENS` | 单次回复上限，默认 900 |
| `WORKBENCH_PORT` | 工作台端口，默认 5190 |
| `WORKBENCH_CONFIG` | 配置文件路径（默认仓库根 `workbench.config.json`，不存在则用内置 Demo） |
| `WORKBENCH_HEADLESS=1` | 无头运行工作台浏览器（调试用） |
| `CHROME_PATH` | 指定 Chromium / Chrome / Edge 可执行文件 |
| `NODE_EXE` | `start-workbench.bat` 使用的 node.exe 路径 |

模型 Key 也可写在仓库根目录 `.env`（`DEEPSEEK_API_KEY=...`），只读、不下发前端、不落盘到报告。界面保存的 Key 存在 `workbench.local.json`（同样只读于服务端、不回显、不入库）。

## 目录结构

```
server.mjs              服务端：配置加载、静态托管/同源反代、Playwright 主窗口、SSE、API
lib/config.mjs          配置加载、默认 adapter、内置 Demo 用例
lib/llm.mjs             OpenAI 兼容客户端与配置解析
lib/snapshot.mjs        iframe 内页面快照（路由/文本/可交互元素/提示/弹层/滚动）
lib/actions.mjs         动作执行（click/type/swipe/wait/back/relaunch/assert）
lib/agent.mjs           LLM Agent 循环、独立验收判定、Dry-run、重置 App
lib/guard.mjs           安全闸门（高风险词、敏感输入、relaunch 白名单）
lib/report.mjs          报告 JSON / Markdown
lib/devices.mjs         设备预设（含桌面 Web 预设）
public/                 工作台前端（手机模拟器 + AI 面板 + 日志 + 报告）
demo-app/               内置 Demo App（静态 SPA）
examples/xiaonuo/       问小诺接入示例配置
examples/antafu/        蚂蚁阿福网页版接入示例（桌面 Web 预设 + 只读冒烟）
tools/fake-llm.mjs      离线假模型
```

## API

- `GET /api/config`：前端配置（App 信息、adapter、用例、页面、模型、设备）
- `POST /api/run`：启动自动测试（`caseId` / `goal` / `criteria` / `maxSteps` / `resetFirst` / `device`）
- `POST /api/run/stop`：停止
- `GET /api/runs`、`GET /api/runs/:id`、`GET /api/runs/:id/report.md`：报告
- `POST /api/reset`：重置 App；`POST /api/screenshot`：截屏
- `POST /api/llm/ping`：模型连通；`POST /api/plan`：Dry-run 预演
- `POST /api/llm/key`：保存界面输入的 API Key（`{ apiKey }`，写本机 `workbench.local.json`，立即生效）；`DELETE /api/llm/key`：清除界面保存的 Key，回退到环境变量 / `.env`；运行中修改返回 409
- `GET /api/doctor`：自检；`GET /api/events`：SSE 事件流

## 边界与未做

- 只驱动**浏览器里运行的 App**（Web / 混合 App 的 WebView 预览）；不直接驱动原生 Android/iOS 安装包，也不做真机群控。
- 未做登录/鉴权：工作台只监听 `127.0.0.1`，请勿暴露到公网；模型 Key 只保存在服务端环境或本机 `workbench.local.json`。
- 安全闸门是**关键词 + 目标文本**的确定性兜底，不是通用语义风控；高风险操作的词表可按需改 `lib/guard.mjs` 的 `HIGH_RISK_RULES`。
- `startCommand` 用 shell 启动，退出时只结束直接子进程（Windows 下可能残留子进程，建议自行在脚本里处理）。
- 视觉能力（`LLM_VISION`）为可选，默认纯 DOM 快照；Canvas/游戏类 App 的快照能力有限。
- 报告只落本地 `runs/`，无云端存储与多人协作。

## License

MIT
