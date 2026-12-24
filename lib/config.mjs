// 工作台配置：配置驱动「被测 App」与「适配器」，与具体 App 解耦。
// 默认（无 workbench.config.json）使用内置 demo-app，开箱即用；接入真实 App 时写一份配置即可。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const libDir = path.dirname(fileURLToPath(import.meta.url))
export const ROOT_DIR = path.resolve(libDir, '..')

export const DEFAULT_ADAPTER = {
  // 返回路由字符串，或 { path, query }；留空 = 默认（优先 hash 路径，其次 pathname + search）
  routeScript: '',
  // 提示条 / 弹层的选择器（快照、日志、模型观察都会用到）
  toastSelector: '[role="alert"], .toast',
  modalSelector: '[role="dialog"], [aria-modal="true"], .modal',
  // 页面标题选择器；留空取 document.title
  titleSelector: '',
  // 桥接时在 iframe 内隐藏的元素（例如预览壳自带的顶部调试条）
  hideSelectors: [],
  // 重置 App 状态的函数体（默认清空 localStorage/sessionStorage 并刷新）
  resetScript: '',
  // 返回上一页的表达式，返回 { ok, reason? }（默认 history.back()）
  backScript: '',
  // 直接跳转的函数体，可用变量 url（默认 location.href = url）
  relaunchScript: '',
  // relaunch 允许的路由正则（字符串）；留空 = 默认只允许 /pages/<目录>/<页面> 或 #/<路径>
  relaunchPattern: '',
  // App 专用桥接扩展函数体，可用变量 win / doc / emit（例如包装自有 mock 后端记录请求）
  bridgeScript: '',
  // 是否启用「模拟时钟」（需要提供下面两个脚本）
  clock: false,
  clockAddScript: '',
  clockResetScript: ''
}

// 内置 Demo App 的演示用例（与 demo-app/ 的文案对应；Agent 不依赖写死选择器）
export const DEMO_CASES = [
  {
    id: 'demo-login',
    name: '① 登录：输入昵称并进入首页',
    goal: '打开 Demo App，在登录页的昵称输入框输入「测试员」，点击「进入应用」，确认进入首页。',
    criteria: '页面出现「你好，测试员」和「新建条目」按钮。',
    maxSteps: 10
  },
  {
    id: 'demo-create',
    name: '② 新建条目：填写标题与备注并保存',
    goal: '以昵称「测试员」进入首页后，点击「新建条目」，标题输入「复诊记录」、备注输入「下周复查」，点击「保存」。',
    criteria: '回到首页列表，出现标题为「复诊记录」的条目，并出现「已保存」提示。',
    maxSteps: 16
  },
  {
    id: 'demo-delete',
    name: '③ 删除条目：确认删除「示例条目 A」',
    goal: '以昵称「测试员」进入首页后，点击「示例条目 A」右侧的「删除」，在确认弹层中点击「确认删除」。',
    criteria: '首页列表不再出现「示例条目 A」，其余条目仍可见。',
    maxSteps: 16
  }
]

function readJson(file) {
  const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')
  return JSON.parse(text)
}

function normalizeCase(item, index) {
  if (!item || typeof item !== 'object') return null
  const goal = String(item.goal || '').trim()
  if (!goal) return null
  return {
    id: String(item.id || 'case-' + (index + 1)),
    name: String(item.name || item.id || '用例 ' + (index + 1)),
    goal,
    criteria: String(item.criteria || '').trim(),
    maxSteps: Math.max(3, Math.min(60, Number(item.maxSteps) || 25))
  }
}

function normalizeAdapter(rawAdapter, configDir) {
  const adapter = { ...DEFAULT_ADAPTER }
  if (rawAdapter && typeof rawAdapter === 'object') {
    for (const key of Object.keys(DEFAULT_ADAPTER)) {
      if (rawAdapter[key] !== undefined && rawAdapter[key] !== null) adapter[key] = rawAdapter[key]
    }
    if (rawAdapter.bridgeScriptFile) {
      const file = path.resolve(configDir, String(rawAdapter.bridgeScriptFile))
      if (fs.existsSync(file)) adapter.bridgeScript = fs.readFileSync(file, 'utf8')
    }
  }
  if (!Array.isArray(adapter.hideSelectors)) {
    adapter.hideSelectors = adapter.hideSelectors ? [String(adapter.hideSelectors)] : []
  }
  adapter.hideSelectors = adapter.hideSelectors.map(String).filter(Boolean)
  adapter.clock = Boolean(adapter.clock)
  return adapter
}

/**
 * 加载配置：WORKBENCH_CONFIG / options.configPath > 仓库根 workbench.config.json > 内置 Demo App。
 */
export function loadConfig(options = {}) {
  const explicitPath = options.configPath || process.env.WORKBENCH_CONFIG || ''
  const configPath = explicitPath ? path.resolve(explicitPath) : path.join(ROOT_DIR, 'workbench.config.json')
  const hasFile = fs.existsSync(configPath)
  if (explicitPath && !hasFile) throw new Error('找不到配置文件：' + configPath)
  const raw = hasFile ? readJson(configPath) : null
  const configDir = hasFile ? path.dirname(configPath) : ROOT_DIR
  const rawApp = raw && raw.app && typeof raw.app === 'object' ? raw.app : {}
  const demo = !raw || rawApp.demo === true || !rawApp.url
  const app = {
    demo,
    name: String((raw && raw.name) || rawApp.name || (demo ? '内置 Demo App' : '被测 App')),
    url: demo ? '/demo' : String(rawApp.url || ''),
    homeUrl: String(rawApp.homeUrl || '/'),
    device: String(rawApp.device || ''),
    startCommand: rawApp.startCommand ? String(rawApp.startCommand) : '',
    startCwd: rawApp.startCwd ? path.resolve(configDir, String(rawApp.startCwd)) : ROOT_DIR,
    readyTimeoutMs: Math.max(3000, Number(rawApp.readyTimeoutMs) || 40000)
  }
  const adapter = normalizeAdapter(raw && raw.adapter, configDir)

  let cases = []
  if (raw && raw.casesFile) {
    const file = path.resolve(configDir, String(raw.casesFile))
    if (fs.existsSync(file)) cases = readJson(file)
  } else if (raw && Array.isArray(raw.cases)) {
    cases = raw.cases
  }
  if (!Array.isArray(cases) || !cases.length) cases = demo ? DEMO_CASES : []
  cases = cases.map(normalizeCase).filter(Boolean)

  const pages = Array.isArray(raw && raw.pages) ? raw.pages.map(String).filter(Boolean) : []
  return {
    source: hasFile ? configPath : 'built-in-demo',
    configPath: hasFile ? configPath : '',
    demo,
    app,
    adapter,
    cases,
    pages
  }
}

export function findCase(cases, id) {
  return (cases || []).find(item => item.id === id) || null
}

/** 可安全下发给前端的配置视图（不含服务端路径/启动命令）。 */
export function publicConfig(config) {
  return {
    app: {
      name: config.app.name,
      demo: config.app.demo,
      // iframe 同源路径：Demo 用 /demo/，外部 App 经同源反代挂在 /
      url: config.app.demo ? '/demo/' : '/',
      homeUrl: config.app.homeUrl,
      device: config.app.device || ''
    },
    adapter: config.adapter,
    cases: config.cases,
    pages: config.pages
  }
}
