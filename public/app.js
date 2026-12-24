// APP 测试工作台前端（配置驱动，不写死任何被测 App）：
//  - 手机模拟器：设备预设 / 缩放 / 旋转 / 状态栏 / 同源 iframe 内的通用触摸桥（涟漪、拖拽滚动、日志采集）
//  - 交互测试：点击、拖拽滚动、输入、元素拾取器、页面直达、模拟时钟、截屏
//  - AI 自动测试：选择用例 / 写目标 → 服务端 LLM Agent 驱动同一块手机屏，SSE 实时回传步骤与截图
//  - App 差异（路由、提示条、弹层、返回、重置、桥接扩展、时钟）全部来自 /api/config 的 adapter
const $ = id => document.getElementById(id)

const state = {
  config: null,
  device: null,
  zoom: 1,
  landscape: false,
  run: null,
  active: false,
  acting: false,
  logs: [],
  logFilter: 'all',
  picking: false,
  pickTarget: null,
  picked: null,
  runs: [],
  viewRunId: null,
  lastRoute: '',
  lastViewport: '',
  logRenderQueued: false
}

const LOG_LABEL = { route: '路由', net: '网络', ui: '交互', toast: '提示', error: '异常', console: '控制台', manual: '操作', ai: 'AI' }
const STATUS_LABEL = { running: '运行中', passed: '通过', failed: '未通过', aborted: '已中止', max_steps: '步数用尽', error: '运行出错' }

// ---------- 小工具 ----------
function pad2(n) { return String(n).padStart(2, '0') }
function fmtClock(ts) { const d = new Date(ts); return pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds()) }
function fmtMs(ms) { if (!ms && ms !== 0) return ''; return ms >= 1000 ? (ms / 1000).toFixed(1) + 's' : Math.round(ms) + 'ms' }
function escapeHtml(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]))
}
function toast(message, kind) {
  const host = $('toast-host')
  const item = document.createElement('div')
  item.className = 'wb-toast' + (kind === 'err' ? ' wb-toast--err' : kind === 'ok' ? ' wb-toast--ok' : '')
  item.textContent = message
  host.appendChild(item)
  setTimeout(() => item.remove(), 3600)
}
async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text)
    toast('已复制：' + text.slice(0, 48), 'ok')
  } catch (error) {
    const ta = document.createElement('textarea')
    ta.value = text
    document.body.appendChild(ta)
    ta.select()
    try { document.execCommand('copy'); toast('已复制', 'ok') } catch { toast('复制失败，请手动复制', 'err') }
    ta.remove()
  }
}

// ---------- iframe 访问 ----------
function appFrameEl() { return $('phone-frame') }
function appWin() { try { const f = appFrameEl(); return f ? f.contentWindow : null } catch (error) { return null } }
function appDoc() { const w = appWin(); try { return w ? w.document : null } catch (error) { return null } }
function adapter() { return (state.config && state.config.adapter) || {} }

// 在 App iframe 内执行配置脚本（函数体，可带参数名）
function runInApp(script, args) {
  const win = appWin()
  if (!win || !script) return undefined
  try {
    const names = Object.keys(args || {})
    const values = names.map(key => args[key])
    return new win.Function(...names, String(script))(...values)
  } catch (error) { return undefined }
}

function appVisibleText(selector, max) {
  const doc = appDoc()
  const win = appWin()
  if (!doc || !win || !selector) return ''
  try {
    const nodes = doc.querySelectorAll(String(selector))
    for (let index = 0; index < nodes.length; index++) {
      const el = nodes[index]
      const rect = el.getBoundingClientRect()
      if (rect.width < 2 || rect.height < 2) continue
      const cs = win.getComputedStyle(el)
      if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity || '1') === 0) continue
      const text = String(el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, max || 120)
      if (text) return text
    }
  } catch (error) { /* 忽略 */ }
  return ''
}

function appRoute() {
  const win = appWin()
  const a = adapter()
  if (!win) return null
  try {
    if (a.routeScript) {
      const raw = new win.Function('return (' + String(a.routeScript) + ')')()
      if (raw && typeof raw === 'object') return { path: String(raw.path || ''), query: raw.query || {} }
      const value = String(raw == null ? '' : raw)
      const qIndex = value.indexOf('?')
      const pathPart = qIndex >= 0 ? value.slice(0, qIndex) : value
      const query = {}
      if (qIndex >= 0) new win.URLSearchParams(value.slice(qIndex + 1).split('#')[0]).forEach((val, key) => { query[key] = val })
      return { path: pathPart, query }
    }
    const hash = win.location.hash || ''
    if (hash.length > 1) {
      const value = hash.slice(1)
      const qIndex = value.indexOf('?')
      const pathPart = qIndex >= 0 ? value.slice(0, qIndex) : value
      const query = {}
      if (qIndex >= 0) new win.URLSearchParams(value.slice(qIndex + 1)).forEach((val, key) => { query[key] = val })
      return { path: pathPart, query }
    }
    return { path: win.location.pathname + win.location.search, query: {} }
  } catch (error) { return null }
}

// ---------- 日志 ----------
function pushLog(type, text) {
  state.logs.push({ t: Date.now(), type, text: String(text == null ? '' : text) })
  if (state.logs.length > 500) state.logs.shift()
  $('log-count').textContent = String(state.logs.length)
  queueLogRender()
}
function logVisible(type) {
  const filter = state.logFilter
  if (filter === 'all') return true
  if (filter === 'error') return type === 'error' || type === 'console'
  if (filter === 'ui') return type === 'ui' || type === 'manual'
  return type === filter
}
function queueLogRender() {
  if (state.logRenderQueued) return
  state.logRenderQueued = true
  requestAnimationFrame(() => { state.logRenderQueued = false; renderLogs() })
}
function renderLogs() {
  const box = $('logs')
  const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 80
  const rows = state.logs.filter(item => logVisible(item.type))
  if (!rows.length) {
    box.innerHTML = '<div class="log-empty">暂无日志。点击、输入、切页面、发请求都会记录在这里。</div>'
    return
  }
  box.innerHTML = rows.map(item => `<div class="log-row log-row--${item.type}"><span class="log-row__t">${fmtClock(item.t)}</span><span class="log-tag">${LOG_LABEL[item.type] || item.type}</span><span class="log-row__text">${escapeHtml(item.text)}</span></div>`).join('')
  if (nearBottom) box.scrollTop = box.scrollHeight
}

// 供 iframe 桥接脚本调用（同源直接调用）
window.__wbEmit = function onBridgeEvent(ev) {
  if (!ev || !ev.type) return
  if (ev.type === 'route') {
    const detail = ev.detail || {}
    state.lastRoute = detail.path || ''
    $('route-text').textContent = state.lastRoute || '—'
    pushLog('route', ev.text)
  } else if (ev.type === 'viewport') {
    state.lastViewport = ev.text || ''
    $('viewport-text').textContent = state.lastViewport || '—'
  } else if (ev.type === 'ui' && ev.text && ev.text.indexOf('弹层') === 0) {
    $('modal-text').textContent = ev.text.replace(/^弹层出现：/, '')
    pushLog('ui', ev.text)
  } else if (ev.type === 'net' || ev.type === 'toast' || ev.type === 'error' || ev.type === 'console' || ev.type === 'ui') {
    pushLog(ev.type, ev.text)
  }
}

// ---------- 手机 iframe 通用触摸桥 ----------
function attachBridge() {
  const win = appWin()
  const doc = appDoc()
  if (!win || !doc || !doc.body) return false
  // 跳过初始 about:blank 与加载中的文档（同源导航可能复用 window，标记必须落在当前 document 上）
  if (doc.URL === 'about:blank' || doc.readyState !== 'complete') return false
  if (doc.documentElement.dataset.wbBridgeInstalled === '1') { win.__wbBridgeReady = true; return true }
  doc.documentElement.dataset.wbBridgeInstalled = '1'
  const a = adapter()

  const emit = (type, text, detail) => { try { window.__wbEmit({ type, text, detail: detail || null, t: Date.now() }) } catch (error) { /* 忽略 */ } }

  // 隐藏配置指定的壳层元素（例如预览壳顶部调试条），并注入触摸涟漪样式
  const hideCss = (a.hideSelectors || []).map(selector => String(selector) + '{display:none!important}').join('\n')
  const style = doc.createElement('style')
  style.id = 'wb-style'
  style.textContent = (hideCss ? hideCss + '\n' : '') +
    '.wb-ripple{position:fixed;width:36px;height:36px;margin:-18px 0 0 -18px;border-radius:50%;background:rgba(20,184,166,.32);border:2px solid rgba(20,184,166,.85);pointer-events:none;z-index:2147483646;animation:wb-rip .5s ease-out forwards}\n' +
    '@keyframes wb-rip{from{transform:scale(.3);opacity:1}to{transform:scale(1.6);opacity:0}}'
  ;(doc.head || doc.documentElement).appendChild(style)

  // 1) 点击涟漪
  doc.addEventListener('pointerdown', event => {
    if (event.pointerType === 'mouse' && event.button !== 0) return
    const dot = doc.createElement('div')
    dot.className = 'wb-ripple'
    dot.style.left = event.clientX + 'px'
    dot.style.top = event.clientY + 'px'
    ;(doc.body || doc.documentElement).appendChild(dot)
    setTimeout(() => dot.remove(), 540)
  }, true)

  // 2) 鼠标按住拖动 = 手指滑动滚动（把桌面鼠标模拟成触摸手势）
  const isEditable = target => target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
  const findScroller = node => {
    let el = node
    while (el && el !== doc.body && el !== doc.documentElement) {
      if (el.nodeType === 1) {
        const cs = win.getComputedStyle(el)
        if (/(auto|scroll)/.test(cs.overflowY) && el.scrollHeight > el.clientHeight + 4) return el
      }
      el = el.parentElement
    }
    const se = doc.scrollingElement || doc.documentElement
    return se && se.scrollHeight > win.innerHeight + 4 ? se : null
  }
  let drag = null
  let swallowClick = false
  doc.addEventListener('pointerdown', event => {
    if (event.pointerType === 'mouse' && event.button !== 0) return
    if (isEditable(event.target)) return
    drag = { x: event.clientX, y: event.clientY, sx: event.clientX, sy: event.clientY, scroller: null, moved: false, id: event.pointerId }
  }, true)
  doc.addEventListener('pointermove', event => {
    if (!drag || event.pointerId !== drag.id) return
    if (!drag.moved && Math.hypot(event.clientX - drag.sx, event.clientY - drag.sy) > 7) {
      drag.moved = true
      drag.scroller = findScroller(event.target)
      try { win.getSelection && win.getSelection().removeAllRanges() } catch (error) { /* 忽略 */ }
    }
    if (!drag.moved || !drag.scroller) return
    const dx = event.clientX - drag.x
    const dy = event.clientY - drag.y
    const cs = win.getComputedStyle(drag.scroller)
    const horizontal = Math.abs(dx) > Math.abs(dy) && /(auto|scroll)/.test(cs.overflowX) && drag.scroller.scrollWidth > drag.scroller.clientWidth + 4
    if (horizontal) drag.scroller.scrollLeft -= dx
    else drag.scroller.scrollTop -= dy
    drag.x = event.clientX
    drag.y = event.clientY
    event.preventDefault()
  }, true)
  const endDrag = () => {
    if (drag && drag.moved) {
      swallowClick = true
      setTimeout(() => { swallowClick = false }, 260)
    }
    drag = null
  }
  doc.addEventListener('pointerup', endDrag, true)
  doc.addEventListener('pointercancel', () => { drag = null }, true)
  doc.addEventListener('click', event => {
    if (!swallowClick) return
    swallowClick = false
    event.stopPropagation()
    event.preventDefault()
  }, true)

  // 3) App 专用桥接扩展（例如包装自有 mock 后端记录网络日志）
  if (a.bridgeScript && doc.documentElement.dataset.wbBridgeApplied !== '1') {
    doc.documentElement.dataset.wbBridgeApplied = '1'
    try {
      new win.Function('win', 'doc', 'emit', String(a.bridgeScript))(win, doc, emit)
    } catch (error) {
      emit('error', '桥接脚本执行失败：' + String(error && error.message || error))
    }
  }

  // 4) 控制台错误 / 未捕获异常
  ;['error', 'warn'].forEach(level => {
    const original = win.console[level] ? win.console[level].bind(win.console) : () => {}
    win.console[level] = function wrappedConsole(...args) {
      try {
        const text = args.map(item => typeof item === 'string' ? item : (item && item.message) || JSON.stringify(item)).join(' ').slice(0, 300)
        emit(level === 'error' ? 'error' : 'console', '[' + level + '] ' + text)
      } catch (error) { /* 忽略 */ }
      original(...args)
    }
  })
  win.addEventListener('error', event => emit('error', '页面异常：' + (event.message || (event.error && event.error.message) || 'unknown')))
  win.addEventListener('unhandledrejection', event => emit('error', '未处理异常：' + (event.reason && event.reason.message || event.reason || 'unknown')))

  // 5) 路由 / 提示条 / 弹层 / 视口 轮询（选择器与路由脚本全部来自 adapter）
  let lastRouteKey = ''
  let lastToast = ''
  let lastModal = ''
  let lastViewport = ''
  const tick = () => {
    try {
      const route = appRoute()
      if (route) {
        const query = route.query && Object.keys(route.query).length ? '?' + new URLSearchParams(route.query).toString() : ''
        const key = (route.path || '') + query
        if (key !== lastRouteKey) {
          const from = lastRouteKey
          lastRouteKey = key
          emit('route', '路由：' + (from || '（启动）') + ' → ' + key, { path: route.path, query: route.query || {} })
        }
      }
      const toastText = appVisibleText(a.toastSelector, 80)
      if (toastText && toastText !== lastToast) {
        lastToast = toastText
        emit('toast', '提示：' + toastText)
      } else if (!toastText) {
        lastToast = ''
      }
      const modalText = appVisibleText(a.modalSelector, 60)
      if (modalText !== lastModal) {
        lastModal = modalText
        if (modalText) emit('ui', '弹层出现：' + modalText)
      }
      const viewport = win.innerWidth + '×' + win.innerHeight
      if (viewport !== lastViewport) { lastViewport = viewport; emit('viewport', viewport) }
    } catch (error) { /* 页面刷新瞬间忽略 */ }
  }
  tick()
  win.setInterval(tick, 180)

  win.__wbBridgeReady = true
  emit('ui', '已连接 App 预览（触摸涟漪、拖拽滚动、日志采集已启用）')
  return true
}

function setupFrame() {
  const frame = appFrameEl()
  frame.addEventListener('load', () => {
    state.lastRoute = ''
    updateClockLabel(0)
    let tries = 0
    const timer = setInterval(() => {
      if (attachBridge() || ++tries > 60) clearInterval(timer)
    }, 120)
  })
  if (appDoc() && appDoc().readyState === 'complete') {
    let tries = 0
    const timer = setInterval(() => {
      if (attachBridge() || ++tries > 60) clearInterval(timer)
    }, 120)
  }
}

// ---------- 设备 / 缩放 / 旋转 ----------
function applyDevice() {
  const d = state.device
  if (!d) return
  const width = state.landscape ? d.height : d.width
  const height = state.landscape ? d.width : d.height
  const screen = $('phone-screen')
  screen.style.width = width + 'px'
  screen.style.height = height + 'px'
  const bar = $('statusbar')
  const noStatus = !d.statusHeight || d.os === 'web'
  bar.style.height = (d.statusHeight || 0) + 'px'
  bar.style.display = noStatus ? 'none' : ''
  bar.dataset.notch = d.notch
  bar.dataset.os = d.os
  $('phone').classList.toggle('phone--desktop', noStatus)
  $('phone').style.zoom = String(state.zoom)
}
function syncZoomSeg() {
  Array.prototype.slice.call($('zoom-seg').children).forEach(item => item.classList.toggle('active', Number(item.dataset.zoom) === state.zoom))
}
function updateClockLabel(offsetMs) {
  const hours = (Number(offsetMs) || 0) / 3600000
  const el = $('clock-offset')
  if (!el) return
  el.textContent = '偏移 ' + (Math.abs(hours) >= 24 ? (hours / 24).toFixed(2).replace(/\.?0+$/, '') + ' 天' : hours.toFixed(1).replace(/\.0$/, '') + ' 小时')
}

// ---------- 元素拾取器 ----------
function buildSelector(el) {
  const parts = []
  let node = el
  let depth = 0
  while (node && node.nodeType === 1 && node !== document.body && node !== document.documentElement && depth < 6) {
    let part = node.tagName.toLowerCase()
    if (node.id) { part += '#' + node.id; parts.unshift(part); break }
    const classes = typeof node.className === 'string' ? node.className.trim().split(/\s+/).filter(name => name && name.indexOf('wb-') !== 0).slice(0, 2) : []
    if (classes.length) part += '.' + classes.join('.')
    const parent = node.parentElement
    if (parent) {
      const siblings = Array.prototype.slice.call(parent.children).filter(child => child.tagName === node.tagName)
      if (siblings.length > 1) part += ':nth-of-type(' + (siblings.indexOf(node) + 1) + ')'
    }
    parts.unshift(part)
    node = node.parentElement
    depth++
  }
  return parts.join(' > ')
}
function describeElement(el) {
  const cls = typeof el.className === 'string' ? el.className.trim().split(/\s+/).slice(0, 3).join('.') : ''
  const text = (el.innerText || el.value || el.getAttribute('placeholder') || '').replace(/\s+/g, ' ').trim().slice(0, 24)
  return el.tagName.toLowerCase() + (cls ? '.' + cls : '') + (text ? ' 「' + text + '」' : '')
}
function readElementInfo(el) {
  const rect = el.getBoundingClientRect()
  const text = (el.innerText || el.value || el.getAttribute('placeholder') || '').replace(/\s+/g, ' ').trim().slice(0, 120)
  return {
    tag: el.tagName.toLowerCase(),
    cls: typeof el.className === 'string' ? el.className.trim() : '',
    text,
    selector: buildSelector(el),
    rect: { x: Math.round(rect.left), y: Math.round(rect.top), w: Math.round(rect.width), h: Math.round(rect.height) }
  }
}
function onPickMove(event) {
  const target = event.target
  if (!target || target.nodeType !== 1) return
  state.pickTarget = target
  const win = appWin()
  const frame = appFrameEl()
  const screen = $('phone-screen')
  if (!win || !frame || !screen) return
  const fr = frame.getBoundingClientRect()
  const sr = screen.getBoundingClientRect()
  const rect = target.getBoundingClientRect()
  const sx = fr.width / (win.innerWidth || 1)
  const sy = fr.height / (win.innerHeight || 1)
  const box = $('pick-box')
  const tip = $('pick-tip')
  const left = fr.left - sr.left + rect.left * sx
  const top = fr.top - sr.top + rect.top * sy
  box.hidden = false
  box.style.left = left + 'px'
  box.style.top = top + 'px'
  box.style.width = Math.max(2, rect.width * sx) + 'px'
  box.style.height = Math.max(2, rect.height * sy) + 'px'
  tip.hidden = false
  tip.textContent = describeElement(target)
  tip.style.left = Math.max(4, Math.min(left, sr.width - 220)) + 'px'
  tip.style.top = Math.max(4, top - 24) + 'px'
}
function onPickClick(event) {
  event.preventDefault()
  event.stopPropagation()
  event.stopImmediatePropagation()
  const target = state.pickTarget || event.target
  if (target && target.nodeType === 1) {
    const info = readElementInfo(target)
    state.picked = info
    $('picked-card').hidden = false
    $('picked-tag').textContent = info.tag + (info.cls ? '.' + info.cls.split(/\s+/).slice(0, 3).join('.') : '')
    $('picked-text').textContent = info.text || '（无文本）'
    $('picked-rect').textContent = `${info.rect.x}, ${info.rect.y} · ${info.rect.w}×${info.rect.h}`
    $('picked-selector').textContent = info.selector
    pushLog('manual', '拾取元素：' + info.selector + (info.text ? ' 「' + info.text.slice(0, 24) + '」' : ''))
  }
  setPicking(false)
}
function setPicking(on) {
  const doc = appDoc()
  if (on && (!doc || !appWin())) { toast('App 预览尚未就绪', 'err'); return }
  state.picking = on
  const btn = $('btn-pick')
  btn.classList.toggle('active', on)
  btn.textContent = on ? '退出拾取（Esc）' : '开启拾取'
  $('stage-foot').textContent = on
    ? '拾取模式：在手机屏上移动查看高亮元素，点击选中并查看选择器（不会触发页面点击）'
    : '点击 = 触摸 · 按住拖动 = 滑动滚动 · 键盘可直接输入 · 切到「元素拾取器」可查看选择器'
  if (on) {
    doc.addEventListener('mousemove', onPickMove, true)
    doc.addEventListener('click', onPickClick, true)
  } else {
    try {
      doc.removeEventListener('mousemove', onPickMove, true)
      doc.removeEventListener('click', onPickClick, true)
    } catch (error) { /* 忽略 */ }
    $('pick-box').hidden = true
    $('pick-tip').hidden = true
    state.pickTarget = null
  }
}

// ---------- 设备操作 ----------
function guardActive() {
  if (state.active) { toast('AI 自动测试运行中，先停止再操作', 'err'); return true }
  return false
}
function relaunchTo(url) {
  const win = appWin()
  if (!win) { toast('App 预览尚未就绪', 'err'); return false }
  const a = adapter()
  try {
    if (a.relaunchScript) {
      new win.Function('url', String(a.relaunchScript))(String(url))
      return true
    }
    if (String(url).startsWith('#')) {
      win.location.hash = String(url).slice(1)
    } else {
      win.location.href = String(url)
    }
    return true
  } catch (error) {
    toast('跳转失败：' + String(error && error.message || error), 'err')
    return false
  }
}
function advanceClock(ms) {
  const win = appWin()
  const a = adapter()
  if (!win) { toast('App 预览尚未就绪', 'err'); return }
  const next = runInApp(a.clockAddScript, { ms })
  updateClockLabel(typeof next === 'number' ? next : (Number(win.__wbMockClockOffsetMs) || 0) + ms)
  pushLog('manual', '模拟时钟前进 ' + (ms / 3600000) + ' 小时')
}
async function takeShot() {
  try {
    const response = await fetch('/api/screenshot', { method: 'POST' })
    const data = await response.json()
    if (!response.ok) throw new Error(data.error || '截屏失败')
    pushLog('manual', '已截屏：' + data.url)
    openLightbox(data.url)
  } catch (error) { toast(error.message, 'err') }
}

function bindControls() {
  $('device-select').addEventListener('change', event => {
    if (guardActive()) { event.target.value = state.device.id; return }
    state.device = state.config.devices.find(item => item.id === event.target.value) || state.config.devices[0]
    state.zoom = state.device.zoom || 1
    syncZoomSeg()
    applyDevice()
    pushLog('manual', '切换设备：' + state.device.name)
  })
  $('zoom-seg').addEventListener('click', event => {
    const btn = event.target.closest('button[data-zoom]')
    if (!btn) return
    state.zoom = Number(btn.dataset.zoom) || 1
    $('phone').style.zoom = String(state.zoom)
    Array.prototype.slice.call($('zoom-seg').children).forEach(item => item.classList.toggle('active', item === btn))
  })
  const rotate = () => {
    state.landscape = !state.landscape
    applyDevice()
    pushLog('manual', '旋转屏幕 → ' + (state.landscape ? '横屏' : '竖屏'))
  }
  $('btn-rotate').addEventListener('click', rotate)
  $('btn-rotate-top').addEventListener('click', rotate)

  $('btn-refresh').addEventListener('click', () => {
    if (guardActive()) return
    const win = appWin()
    if (!win) return
    win.location.reload()
    pushLog('manual', '刷新预览 iframe')
  })
  $('btn-reset').addEventListener('click', () => {
    if (guardActive()) return
    const win = appWin()
    if (!win) { toast('App 预览尚未就绪', 'err'); return }
    const a = adapter()
    try {
      if (a.clock) runInApp(a.clockResetScript, {})
      if (a.resetScript) new win.Function(String(a.resetScript))()
      else {
        try { win.localStorage.clear(); win.sessionStorage.clear() } catch (error) { /* 忽略 */ }
        win.location.reload()
      }
    } catch (error) {
      win.location.reload()
    }
    updateClockLabel(0)
    $('route-text').textContent = '—'
    $('modal-text').textContent = '—'
    pushLog('manual', '重置 App 数据')
  })
  $('btn-home').addEventListener('click', () => {
    if (guardActive()) return
    if (relaunchTo(state.config.app.homeUrl || '/')) pushLog('manual', '回到启动页')
  })
  $('btn-shot').addEventListener('click', takeShot)
  $('btn-back').addEventListener('click', () => {
    const win = appWin()
    if (!win) return
    const a = adapter()
    try {
      if (a.backScript) {
        const res = runInApp(a.backScript, {})
        if (res && res.ok === false) { toast('无法返回：' + (res.reason || '已在栈底')); return }
        pushLog('manual', '触发系统返回')
        return
      }
      if (win.history.length <= 1) { toast('没有可返回的上一页'); return }
      win.history.back()
      pushLog('manual', '触发系统返回')
    } catch (error) { toast('返回失败：' + String(error && error.message || error), 'err') }
  })
  $('btn-goto').addEventListener('click', () => {
    if (guardActive()) return
    const path = $('page-select').value
    if (!path) return
    if (relaunchTo(path)) pushLog('manual', '页面直达：' + path)
  })
  $('btn-clock-1h').addEventListener('click', () => advanceClock(3600 * 1000))
  $('btn-clock-1d').addEventListener('click', () => advanceClock(24 * 3600 * 1000))
  $('btn-clock-reset').addEventListener('click', () => {
    const win = appWin()
    if (!win) return
    runInApp(adapter().clockResetScript, {})
    updateClockLabel(0)
    pushLog('manual', '模拟时钟清零')
  })
  $('btn-pick').addEventListener('click', () => { if (!state.active) setPicking(!state.picking) })
  $('btn-copy-selector').addEventListener('click', () => { if (state.picked) copyText(state.picked.selector) })

  window.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      if (!$('lightbox').hidden) closeLightbox()
      else if (state.picking) setPicking(false)
    }
  })
}

// ---------- 灯箱 ----------
function openLightbox(src) {
  $('lightbox-img').src = src
  $('lightbox').hidden = false
}
function closeLightbox() {
  $('lightbox').hidden = true
  $('lightbox-img').src = ''
}
function bindLightbox() {
  $('lightbox').addEventListener('click', closeLightbox)
  document.addEventListener('click', event => {
    const shot = event.target.closest && event.target.closest('[data-shot]')
    if (shot) { openLightbox(shot.getAttribute('src')); return }
    const copy = event.target.closest && event.target.closest('[data-copy]')
    if (copy) copyText(copy.getAttribute('data-copy'))
  })
}

// ---------- 标签页 ----------
function switchTab(name) {
  Array.prototype.slice.call(document.querySelectorAll('#tabs .tab')).forEach(tab => tab.classList.toggle('active', tab.dataset.tab === name))
  Array.prototype.slice.call(document.querySelectorAll('.tabpane')).forEach(pane => { pane.hidden = pane.dataset.pane !== name })
  if (name === 'log') { renderLogs(); $('logs').scrollTop = $('logs').scrollHeight }
  if (name === 'report') {
    loadRuns().then(() => {
      const id = state.viewRunId || (state.runs[0] && state.runs[0].id)
      if (id) openReport(id, true)
    })
  }
}

// ---------- AI 自动测试 ----------
function buildCaseSelect() {
  const select = $('case-select')
  select.innerHTML = '<option value="">（自定义目标）</option>' + state.config.cases.map(item => `<option value="${escapeHtml(item.id)}">${escapeHtml(item.name)}</option>`).join('')
  if (state.config.cases.length) {
    select.value = state.config.cases[0].id
    applyCase(state.config.cases[0])
  }
}
function applyCase(item) {
  if (!item) return
  $('goal-input').value = item.goal || ''
  $('criteria-input').value = item.criteria || ''
  $('max-steps').value = item.maxSteps || 25
}
function keySourceLabel(source) {
  if (source === 'ui:workbench.local.json') return '界面保存（本机 workbench.local.json）'
  if (source === 'env:LLM_API_KEY') return '环境变量 LLM_API_KEY'
  if (source === 'env:DEEPSEEK_API_KEY') return '环境变量 DEEPSEEK_API_KEY'
  if (source === 'file:.env') return '.env 文件'
  return '未配置'
}
function refreshKeyButtons() {
  const llm = state.config && state.config.llm
  const savedByUi = Boolean(llm && llm.keySource === 'ui:workbench.local.json')
  const input = $('api-key-input')
  if (!input) return
  input.disabled = state.active
  $('btn-save-key').disabled = state.active
  $('btn-clear-key').disabled = state.active || !savedByUi
  $('btn-clear-key').title = savedByUi
    ? '清除界面保存的 Key，回退到环境变量 / .env'
    : (llm && llm.hasKey ? '当前 Key 来自 ' + keySourceLabel(llm.keySource) + '，不是界面保存的，无需清除' : '当前没有界面保存的 Key')
}
function updateLlmBadge() {
  const llm = state.config.llm
  const badge = $('llm-badge')
  const hint = $('llm-hint')
  const keyState = $('api-key-state')
  if (llm.hasKey) {
    badge.textContent = '模型 ' + llm.model
    badge.className = 'badge badge--llm ok'
    badge.title = llm.baseUrl + ' · Key 来源：' + llm.keySource
    keyState.textContent = '已配置 · ' + (llm.keySource === 'ui:workbench.local.json' ? '界面保存' : keySourceLabel(llm.keySource))
    keyState.className = 'keybox__state ok'
    hint.className = 'hint'
    hint.textContent = '模型 ' + llm.model + ' @ ' + llm.baseUrl + ' · Key 来源：' + keySourceLabel(llm.keySource) + ' · 输入：' + (llm.vision ? '截图 + DOM 快照' : 'DOM 快照（文本）')
  } else {
    badge.textContent = '未配置模型 Key'
    badge.className = 'badge badge--llm warn'
    keyState.textContent = '未配置'
    keyState.className = 'keybox__state warn'
    hint.className = 'hint err'
    hint.textContent = '未配置模型 API Key：在上方输入框粘贴 Key 并点「保存」立即生效（仅存本机 workbench.local.json，优先级高于环境变量 / .env）；也可设置环境变量 LLM_API_KEY / DEEPSEEK_API_KEY。'
  }
  refreshKeyButtons()
  if ($('btn-start')) $('btn-start').disabled = state.active || !llm.hasKey
  if ($('btn-plan')) $('btn-plan').disabled = state.active || !llm.hasKey
}
function applyLlmConfig(llm) {
  if (!llm) return
  state.config.llm = llm
  updateLlmBadge()
}
async function saveApiKeyFromUi() {
  const input = $('api-key-input')
  const value = input.value.trim()
  if (!value) { toast('请输入 API Key', 'err'); input.focus(); return }
  if (state.active) { toast('AI 自动测试运行中，先停止再修改 API Key', 'err'); return }
  const btn = $('btn-save-key')
  btn.disabled = true
  try {
    const response = await fetch('/api/llm/key', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ apiKey: value })
    })
    const data = await response.json().catch(() => ({}))
    if (!response.ok) throw new Error(data.error || ('保存失败（HTTP ' + response.status + '）'))
    input.value = ''
    applyLlmConfig(data.llm)
    toast('API Key 已保存到本机并在本次会话立即生效', 'ok')
    pushLog('manual', '已保存模型 API Key（来源：' + keySourceLabel(data.llm && data.llm.keySource) + '）')
  } catch (error) {
    toast('保存 API Key 失败：' + error.message, 'err')
  } finally {
    btn.disabled = state.active
    refreshKeyButtons()
  }
}
async function clearApiKeyFromUi() {
  if (state.active) { toast('AI 自动测试运行中，先停止再清除 API Key', 'err'); return }
  const btn = $('btn-clear-key')
  btn.disabled = true
  try {
    const response = await fetch('/api/llm/key', { method: 'DELETE' })
    const data = await response.json().catch(() => ({}))
    if (!response.ok) throw new Error(data.error || ('清除失败（HTTP ' + response.status + '）'))
    applyLlmConfig(data.llm)
    $('api-key-input').value = ''
    if (data.removed) {
      toast(data.llm && data.llm.hasKey ? '已清除界面保存的 Key，回退到 ' + keySourceLabel(data.llm.keySource) : '已清除界面保存的 API Key', 'ok')
      pushLog('manual', '已清除界面保存的模型 API Key' + (data.llm && data.llm.hasKey ? '（回退到 ' + keySourceLabel(data.llm.keySource) + '）' : ''))
    } else {
      toast('界面没有保存的 API Key')
    }
  } catch (error) {
    toast('清除 API Key 失败：' + error.message, 'err')
  } finally {
    refreshKeyButtons()
  }
}
function describeAction(action, targetLabel) {
  switch (action.action) {
    case 'click': return action.target ? '点击 ' + action.target + (targetLabel ? '「' + targetLabel + '」' : '') : '点击坐标 (' + action.x + ', ' + action.y + ')'
    case 'type': return '在 ' + (action.target || '?') + ' 输入「' + String(action.text || '').slice(0, 28) + '」' + (action.submit ? ' + 回车' : '')
    case 'swipe': return '向' + ({ up: '上', down: '下', left: '左', right: '右' }[action.direction] || action.direction) + '滑动 ' + (action.distance || 360) + 'px'
    case 'wait': return '等待 ' + (action.ms || 800) + 'ms'
    case 'back': return '系统返回'
    case 'relaunch': return '直达 ' + action.url
    case 'assert': return '断言 ' + [action.text ? '文本「' + action.text + '」' : '', action.route ? '路由 ' + action.route : ''].filter(Boolean).join(' ')
    case 'finish': return '结束测试（' + (action.verdict === 'pass' ? '通过' : '未通过') + '）'
    case 'verify': return '独立验收判定（驳回）'
    case 'invalid': return '模型输出无法解析'
    default: return String(action.action || '未知动作')
  }
}
function timingsText(t) {
  if (!t) return ''
  const parts = []
  if (t.snapshotMs) parts.push('快照 ' + fmtMs(t.snapshotMs))
  if (t.llmMs) parts.push('模型 ' + fmtMs(t.llmMs))
  if (t.verifyMs) parts.push('判定 ' + fmtMs(t.verifyMs))
  if (t.execMs) parts.push('执行 ' + fmtMs(t.execMs))
  if (t.settleMs) parts.push('等待 ' + fmtMs(t.settleMs))
  if (t.afterSnapshotMs) parts.push('复快照 ' + fmtMs(t.afterSnapshotMs))
  if (t.screenshotMs) parts.push('截图 ' + fmtMs(t.screenshotMs))
  return parts.join(' · ')
}
function phaseText(phase) {
  if (phase === 'thinking') return '模型思考中（看快照、决定下一步）…'
  if (phase === 'acting') return '正在执行动作…'
  if (phase === 'verifying') return '独立验收判定员核对最终页面…'
  return '处理结果…'
}
function stepHtml(step, run) {
  const action = step.action || {}
  const chip = action.action || '?'
  const shot = step.screenshot
    ? `<img class="step__shot" loading="lazy" data-shot src="/runs/${encodeURIComponent(run.id)}/${encodeURIComponent(step.screenshot)}" alt="第 ${step.n} 步截图" />`
    : ''
  const flags = []
  if (step.gate && step.gate.decision === 'deny') flags.push(`<span class="step__flag step__flag--gate" title="${escapeHtml(step.gate.reason || step.gate.rule || '')}">⛔ 安全闸门拦截</span>`)
  else if (step.gate && step.gate.note) flags.push(`<span class="step__flag step__flag--gate-ok" title="${escapeHtml(step.gate.note)}">🛡 ${escapeHtml(step.gate.note)}</span>`)
  if (step.verify) {
    const v = step.verify
    if (v.pass) flags.push('<span class="step__flag step__flag--verify-ok" title="独立验收判定员核对通过">✅ 独立验收通过</span>')
    else flags.push(`<span class="step__flag step__flag--verify-no" title="${escapeHtml([...(v.missing || []), ...(v.reasons || [])].join('；'))}">❌ 独立验收驳回</span>`)
  }
  const timings = timingsText(step.timings)
  return `<div class="step ${step.ok ? 'step--ok' : 'step--err'}">
    <div class="step__head">
      <span class="step__n">${pad2(step.n)}</span>
      <span class="action-chip action-chip--${escapeHtml(chip)}">${escapeHtml(chip)}</span>
      <span class="step__desc">${escapeHtml(describeAction(action, step.targetLabel))}</span>
      <span class="step__ms">${fmtMs(step.ms)}</span>
    </div>
    ${flags.length ? `<div class="step__flags">${flags.join('')}</div>` : ''}
    ${step.thought ? `<div class="step__thought">${escapeHtml(step.thought)}</div>` : ''}
    <div class="step__obs">${step.ok ? '✓' : '✗'} ${escapeHtml(step.observation || '')}</div>
    ${timings ? `<div class="step__timings">${escapeHtml(timings)}</div>` : ''}
    ${shot}
  </div>`
}
function activeStepHtml(current) {
  return `<div class="step step--active"><div class="step__active-text"><span class="spinner"></span>第 ${current.n} 步 · ${phaseText(current.phase)}</div></div>`
}
function renderSteps(run, container, autoScroll) {
  const nearBottom = container.scrollHeight - container.scrollTop - container.clientHeight < 140
  const parts = (run.steps || []).map(step => stepHtml(step, run))
  if (run.status === 'running' && run.current && ['thinking', 'acting', 'verifying'].includes(run.current.phase)) {
    const last = run.steps && run.steps.length ? run.steps[run.steps.length - 1].n : 0
    if (run.current.n > last) parts.push(activeStepHtml(run.current))
  }
  container.innerHTML = parts.join('') || '<div class="run-empty">等待第一步动作…</div>'
  if (autoScroll && nearBottom) container.scrollTop = container.scrollHeight
}
function renderRun(run) {
  if (!run) return
  state.run = run
  $('run-empty').hidden = true
  $('run-view').hidden = false
  $('run-goal').textContent = run.goal
  const duration = run.status === 'running' ? '进行中' : ((run.durationMs || 0) / 1000).toFixed(1) + 's'
  const tokens = run.usage ? (run.usage.prompt_tokens || 0) + (run.usage.completion_tokens || 0) : 0
  $('run-meta').textContent = `${run.model || ''} · ${run.id} · ${duration} · 步数 ${(run.steps || []).length}/${run.maxSteps} · tokens ${tokens}`
  const statusEl = $('run-status')
  statusEl.className = 'run-status ' + run.status
  if (run.status === 'running') {
    const cur = run.current
    const text = cur ? `第 ${cur.n} 步 · ${phaseText(cur.phase)}` : '正在准备（重置 App）…'
    statusEl.innerHTML = `<span class="spinner"></span><span>${escapeHtml(text)}</span>`
  } else {
    const icon = { passed: '✅', failed: '❌', aborted: '⏹', max_steps: '⚠️', error: '⚠️' }[run.status] || '•'
    statusEl.innerHTML = `<span>${icon} ${escapeHtml(STATUS_LABEL[run.status] || run.status)}</span>`
  }
  renderSteps(run, $('steps'), true)
  const verdict = $('verdict')
  if (run.status === 'running') {
    verdict.hidden = true
  } else {
    verdict.hidden = false
    verdict.className = 'verdict verdict--' + run.status
    const title = { passed: '✅ 测试通过', failed: '❌ 测试未通过', aborted: '⏹ 已中止', max_steps: '⚠️ 步数用尽（未确认通过）', error: '⚠️ 运行出错' }[run.status] || run.status
    const extras = []
    if (run.gateBlocked) extras.push(`安全闸门拦截 ${run.gateBlocked} 次`)
    if (run.verifyRejects) extras.push(`独立验收驳回 ${run.verifyRejects} 次`)
    if (run.verify) extras.push('验收判定员：' + (run.verify.pass ? '通过' : '未通过'))
    verdict.innerHTML = `<div class="verdict__title">${title}</div>
      <div class="verdict__summary">${escapeHtml(run.summary || '')}</div>
      <div class="verdict__meta">${(run.steps || []).length} 步 · ${((run.durationMs || 0) / 1000).toFixed(1)}s · 模型调用 ${run.usage ? run.usage.calls : 0} 次 · tokens ${tokens}${extras.length ? ' · ' + escapeHtml(extras.join(' · ')) : ''}</div>
      <div class="verdict__actions"><button type="button" class="link" id="verdict-report">查看完整报告 →</button></div>`
    const link = $('verdict-report')
    if (link) link.addEventListener('click', () => openReport(run.id))
  }
}
function setActive(active) {
  state.active = active
  $('phone').classList.toggle('phone--ai', active)
  const badge = $('run-badge')
  badge.textContent = active ? 'AI 运行中' : '空闲'
  badge.className = 'badge badge--idle ' + (active ? 'running' : '')
  $('btn-start').disabled = active || !(state.config && state.config.llm && state.config.llm.hasKey)
  $('btn-stop').disabled = !active
  if ($('btn-plan')) $('btn-plan').disabled = active || !(state.config && state.config.llm && state.config.llm.hasKey)
  refreshKeyButtons()
  ;['btn-refresh', 'btn-reset', 'btn-home', 'btn-goto', 'device-select', 'page-select', 'btn-pick'].forEach(id => {
    const el = $(id)
    if (el) el.disabled = active
  })
  if (!active && state.picking) setPicking(false)
}
function showAiRipple(x, y) {
  const win = appWin()
  const frame = appFrameEl()
  const layer = $('ripple-layer')
  if (!win || !frame || !layer) return
  const vw = win.innerWidth || 390
  const vh = win.innerHeight || 800
  const dot = document.createElement('div')
  dot.className = 'ripple ripple--ai'
  dot.style.left = (x / vw * frame.clientWidth) + 'px'
  dot.style.top = (frame.offsetTop + y / vh * frame.clientHeight) + 'px'
  layer.appendChild(dot)
  setTimeout(() => dot.remove(), 620)
}

function connectSse() {
  const source = new EventSource('/api/events')
  source.onmessage = event => {
    let msg = null
    try { msg = JSON.parse(event.data) } catch (error) { return }
    if (!msg || !msg.type) return
    if (msg.type === 'hello') {
      if (msg.run) renderRun(msg.run)
      setActive(Boolean(msg.active) || Boolean(msg.run && msg.run.status === 'running'))
    } else if (msg.type === 'run') {
      renderRun(msg.run)
      setActive(msg.run.status === 'running')
    } else if (msg.type === 'llm') {
      if (msg.llm) applyLlmConfig(msg.llm)
    } else if (msg.type === 'run_note') {
      pushLog('ai', msg.text)
    } else if (msg.type === 'pointer') {
      showAiRipple(msg.x, msg.y)
    } else if (msg.type === 'acting') {
      state.acting = Boolean(msg.on)
      $('phone').classList.toggle('phone--acting', state.acting)
      if (state.acting) pushLog('ai', 'AI 正在操作手机屏…')
    } else if (msg.type === 'run_done') {
      setActive(false)
      renderRun(msg.run)
      if (!state.viewRunId || state.viewRunId === msg.run.id) state.viewRunId = msg.run.id
      loadRuns().then(() => { if (state.viewRunId) openReport(state.viewRunId, true) })
    }
  }
  source.onerror = () => { /* EventSource 自动重连 */ }
}

function bindAiPanel() {
  $('case-select').addEventListener('change', event => {
    const item = state.config.cases.find(entry => entry.id === event.target.value)
    if (item) applyCase(item)
    else { $('goal-input').value = ''; $('criteria-input').value = ''; $('max-steps').value = 25 }
  })
  $('btn-start').addEventListener('click', startRun)
  $('btn-stop').addEventListener('click', async () => {
    try {
      const response = await fetch('/api/run/stop', { method: 'POST' })
      const data = await response.json()
      if (data.ok) { toast('已请求停止，等待当前动作结束…'); pushLog('ai', '请求停止自动测试') }
      else toast(data.message || '当前没有运行中的测试')
    } catch (error) { toast('停止失败：' + error.message, 'err') }
  })
  $('btn-llm-ping').addEventListener('click', async () => {
    const hint = $('llm-hint')
    hint.className = 'hint'
    hint.textContent = '正在请求模型…'
    try {
      const response = await fetch('/api/llm/ping', { method: 'POST' })
      const data = await response.json()
      if (data.ok) { hint.className = 'hint ok'; hint.textContent = `模型连通 ✓ ${data.model} · ${data.ms}ms · 返回 ${data.content}` }
      else { hint.className = 'hint err'; hint.textContent = '模型不可用：' + data.error }
    } catch (error) { hint.className = 'hint err'; hint.textContent = '请求失败：' + error.message }
  })
  $('btn-plan').addEventListener('click', startPlan)
  $('btn-doctor').addEventListener('click', runDoctor)
  $('btn-save-key').addEventListener('click', saveApiKeyFromUi)
  $('btn-clear-key').addEventListener('click', clearApiKeyFromUi)
  $('api-key-input').addEventListener('keydown', event => {
    if (event.key === 'Enter') { event.preventDefault(); saveApiKeyFromUi() }
  })
}
async function startPlan() {
  const caseId = $('case-select').value
  const goal = $('goal-input').value.trim()
  if (!goal) { toast('请先填写测试目标或选择内置用例', 'err'); return }
  if (!state.config.llm.hasKey) { toast('未配置模型 Key，无法预演', 'err'); return }
  const view = $('plan-view')
  view.hidden = false
  view.innerHTML = '<div class="plan-card__head"><span class="spinner"></span>预演中：只看当前页面规划下一步，不执行动作…</div>'
  const btn = $('btn-plan')
  btn.disabled = true
  try {
    const response = await fetch('/api/plan', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ caseId: caseId || undefined, goal, criteria: $('criteria-input').value.trim() })
    })
    const data = await response.json()
    if (!response.ok) throw new Error(data.error || '预演失败')
    const plan = data.plan || {}
    const action = plan.action || {}
    const detail = describeAction(action, plan.targetLabel)
    const extra = []
    if (action.action === 'type' && action.text != null) extra.push('输入内容：' + action.text)
    if (plan.targetRect) extra.push('目标位置：' + plan.targetRect.x + ', ' + plan.targetRect.y + ' · ' + plan.targetRect.w + '×' + plan.targetRect.h)
    view.innerHTML = `<div class="plan-card__head">🧪 Dry-run 预演（未执行任何动作）· ${escapeHtml(plan.model || '')} · ${fmtMs(plan.ms)}</div>
      <div class="plan-card__route">当前页面：<code>${escapeHtml(plan.route || '—')}</code></div>
      <div class="plan-card__thought">💭 ${escapeHtml(plan.thought || '（无思考）')}</div>
      <div class="plan-card__action">下一步：<span class="action-chip action-chip--${escapeHtml(action.action || '')}">${escapeHtml(action.action || '?')}</span> ${escapeHtml(detail)}</div>
      ${extra.length ? `<div class="plan-card__extra">${escapeHtml(extra.join(' · '))}</div>` : ''}`
    pushLog('ai', 'Dry-run 预演：' + detail)
  } catch (error) {
    view.innerHTML = `<div class="plan-card__head">预演失败：${escapeHtml(error.message)}</div>`
  } finally {
    btn.disabled = state.active || !(state.config && state.config.llm && state.config.llm.hasKey)
  }
}
async function runDoctor() {
  const view = $('doctor-view')
  view.hidden = false
  view.innerHTML = '<div class="doctor-row"><span class="spinner"></span><span class="doctor-row__detail">正在自检…</span></div>'
  try {
    const response = await fetch('/api/doctor')
    const data = await response.json()
    const failed = (data.checks || []).filter(item => !item.ok && !item.optional).length
    const rows = (data.checks || []).map(item => `<div class="doctor-row ${item.ok ? 'ok' : 'err'}"><span class="doctor-row__mark">${item.ok ? '✓' : '✗'}</span><span class="doctor-row__label">${escapeHtml(item.label)}</span><span class="doctor-row__detail">${escapeHtml(item.detail)}</span></div>`).join('')
    view.innerHTML = `<div class="doctor-head ${data.ok ? 'ok' : 'err'}">${data.ok ? '✓ 自检通过' : '✗ 自检发现 ' + failed + ' 项问题'} · v${escapeHtml(data.version || '')}</div>${rows}`
  } catch (error) {
    view.innerHTML = `<div class="doctor-row err"><span class="doctor-row__mark">✗</span><span class="doctor-row__detail">自检失败：${escapeHtml(error.message)}</span></div>`
  }
}
async function startRun() {
  const caseId = $('case-select').value
  const goal = $('goal-input').value.trim()
  if (!goal) { toast('请先填写测试目标或选择内置用例', 'err'); return }
  if (!state.config.llm.hasKey) { toast('未配置模型 Key，无法运行', 'err'); return }
  const payload = {
    caseId: caseId || undefined,
    goal,
    criteria: $('criteria-input').value.trim(),
    maxSteps: Number($('max-steps').value) || 25,
    resetFirst: $('reset-first').checked,
    device: { id: state.device.id, name: state.device.name, width: state.device.width, height: state.device.height }
  }
  $('btn-start').disabled = true
  try {
    const response = await fetch('/api/run', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) })
    const data = await response.json()
    if (!response.ok) { toast(data.error || '启动失败', 'err'); $('btn-start').disabled = state.active; return }
    setActive(true)
    pushLog('ai', '开始自动测试：' + goal.slice(0, 70))
    switchTab('ai')
  } catch (error) {
    toast('启动失败：' + error.message, 'err')
    $('btn-start').disabled = state.active
  }
}

// ---------- 测试报告 ----------
async function loadRuns() {
  try {
    const response = await fetch('/api/runs')
    const data = await response.json()
    state.runs = data.runs || []
    renderReportList()
  } catch (error) { /* 忽略 */ }
}
function renderReportList() {
  const box = $('report-list')
  if (!state.runs.length) {
    box.innerHTML = '<div class="log-empty" style="padding:8px">还没有历史报告</div>'
    return
  }
  box.innerHTML = state.runs.map(run => `<button type="button" class="report-item ${run.id === state.viewRunId ? 'active' : ''}" data-run="${escapeHtml(run.id)}">
    <span class="report-item__dot ${escapeHtml(run.status)}"></span>
    <span class="report-item__main">
      <div class="report-item__goal">${escapeHtml(run.goal)}</div>
      <div class="report-item__meta">${escapeHtml(STATUS_LABEL[run.status] || run.status)} · ${run.stepCount}/${run.maxSteps} 步 · ${run.startedAt ? run.startedAt.replace('T', ' ').slice(0, 19) : ''}</div>
    </span>
  </button>`).join('')
  Array.prototype.slice.call(box.querySelectorAll('.report-item')).forEach(item => {
    item.addEventListener('click', () => openReport(item.dataset.run))
  })
}
async function openReport(id, silent) {
  state.viewRunId = id
  renderReportList()
  try {
    const response = await fetch('/api/runs/' + encodeURIComponent(id))
    const data = await response.json()
    if (!response.ok) throw new Error(data.error || '加载报告失败')
    renderReportDetail(data.run)
    if (!silent) switchTab('report')
  } catch (error) {
    $('report-detail').innerHTML = `<div class="run-empty">${escapeHtml(error.message)}</div>`
  }
}
function renderReportDetail(run) {
  const detail = $('report-detail')
  const tokens = run.usage ? (run.usage.prompt_tokens || 0) + (run.usage.completion_tokens || 0) : 0
  detail.innerHTML = `
    <div class="report-section-title">${escapeHtml(STATUS_LABEL[run.status] || run.status)} · ${escapeHtml(run.id)}</div>
    <div class="report-block">
      ${run.appName ? `<div class="kv"><span>App</span><div>${escapeHtml(run.appName)}</div></div>` : ''}
      <div class="kv"><span>目标</span><div>${escapeHtml(run.goal)}</div></div>
      ${run.criteria ? `<div class="kv"><span>验收</span><div>${escapeHtml(run.criteria)}</div></div>` : ''}
      <div class="kv"><span>结论</span><div>${escapeHtml(run.summary || '—')}</div></div>
      <div class="kv"><span>模型</span><div>${escapeHtml(run.model || '')} · 步数 ${(run.steps || []).length}/${run.maxSteps} · ${((run.durationMs || 0) / 1000).toFixed(1)}s · tokens ${tokens}</div></div>
      ${run.gateBlocked ? `<div class="kv"><span>安全闸门</span><div>拦截 ${run.gateBlocked} 次高风险/敏感动作</div></div>` : ''}
      ${run.verifyRejects ? `<div class="kv"><span>验收驳回</span><div>独立验收判定驳回 ${run.verifyRejects} 次</div></div>` : ''}
      ${run.verify ? `<div class="kv"><span>验收判定</span><div>${escapeHtml(run.verify.pass ? '通过' : '未通过')}${run.verify.reasons && run.verify.reasons.length ? ' · 理由：' + escapeHtml(run.verify.reasons.join('；')) : ''}${run.verify.missing && run.verify.missing.length ? ' · 缺少证据：' + escapeHtml(run.verify.missing.join('；')) : ''}</div></div>` : ''}
      <div class="kv"><span>开始</span><div>${escapeHtml(run.startedAt || '')}</div></div>
      ${run.device ? `<div class="kv"><span>设备</span><div>${escapeHtml(run.device.name || '')}</div></div>` : ''}
      ${run.error ? `<div class="kv"><span>错误</span><div style="color:#fca5a5">${escapeHtml(run.error)}</div></div>` : ''}
    </div>
    <div class="report-section-title">步骤（${(run.steps || []).length}）</div>
    <div class="report-steps">${(run.steps || []).map(step => stepHtml(step, run)).join('') || '<div class="run-empty">没有执行步骤</div>'}</div>
    <div class="row">
      <a class="link" href="/runs/${encodeURIComponent(run.id)}/report.md" target="_blank" rel="noreferrer">打开 report.md</a>
      <span class="link" data-copy="runs/${escapeHtml(run.id)}/report.json">复制报告路径</span>
    </div>`
}

// ---------- 初始化 ----------
function buildStaticSelects() {
  $('device-select').innerHTML = state.config.devices.map(item => `<option value="${escapeHtml(item.id)}">${escapeHtml(item.name)}</option>`).join('')
  $('device-select').value = state.device.id
  $('page-select').innerHTML = state.config.pages.map(path => `<option value="${escapeHtml(path)}">${escapeHtml(path)}</option>`).join('')
}

async function init() {
  try {
    const response = await fetch('/api/config')
    state.config = await response.json()
  } catch (error) {
    document.body.innerHTML = '<div style="padding:40px;color:#fca5a5">无法连接工作台服务端：' + escapeHtml(error.message) + '</div>'
    return
  }
  state.device = state.config.devices.find(item => item.id === (state.config.app.device || '')) || state.config.devices[0]
  state.zoom = state.device.zoom || 1
  syncZoomSeg()
  document.title = state.config.app.name + ' · APP 测试工作台'
  $('app-badge').textContent = state.config.app.name
  $('app-badge').title = state.config.configSource || ''
  $('pane-clock').hidden = !(state.config.adapter && state.config.adapter.clock)
  $('pane-pages').hidden = !(state.config.pages && state.config.pages.length)
  buildStaticSelects()
  applyDevice()
  buildCaseSelect()
  updateLlmBadge()
  bindControls()
  bindLightbox()
  bindAiPanel()
  $('tabs').addEventListener('click', event => {
    const tab = event.target.closest('.tab')
    if (tab) switchTab(tab.dataset.tab)
  })
  $('log-filters').addEventListener('click', event => {
    const chip = event.target.closest('.chip')
    if (!chip) return
    state.logFilter = chip.dataset.type
    Array.prototype.slice.call($('log-filters').children).forEach(item => item.classList.toggle('active', item === chip))
    renderLogs()
  })
  $('btn-clear-log').addEventListener('click', () => {
    state.logs = []
    $('log-count').textContent = '0'
    renderLogs()
  })
  setupFrame()
  $('phone-frame').src = state.config.app.url
  connectSse()
  loadRuns()
  renderLogs()
  setActive(false)
  if (!new URLSearchParams(location.search).has('window')) {
    setTimeout(() => toast('这是额外打开的窗口：手动交互可用；LLM 自动测试会在 npm run workbench 自动弹出的主窗口里执行'), 700)
  }
  window.__wbReady = true
}

init()
