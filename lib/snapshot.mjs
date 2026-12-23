// 在手机 iframe 内执行的页面快照函数（会被 Playwright frame.evaluate 序列化执行，必须自包含、不引用外部变量）。
// 产物：路由、可见文本、可交互元素（带临时 id，供 LLM 按 id 点击/输入）、提示条、弹层、滚动状态。
// 通过第二个参数 opts 接收 App 适配器配置（选择器 / 路由脚本），核心不写死任何 App 的类名或全局对象。
export function snapshotInPage(opts) {
  const options = opts || {}
  const EID = 'data-wb-eid'
  const MAX_ELEMENTS = 70
  const doc = document
  const win = window
  doc.querySelectorAll('[' + EID + ']').forEach(el => el.removeAttribute(EID))

  const clean = (value, max) => String(value == null ? '' : value).replace(/\s+/g, ' ').trim().slice(0, max || 60)

  const isVisible = (el) => {
    if (!el || !el.isConnected) return false
    const rect = el.getBoundingClientRect()
    if (rect.width < 2 || rect.height < 2) return false
    const style = win.getComputedStyle(el)
    if (style.visibility === 'hidden' || style.display === 'none') return false
    if (parseFloat(style.opacity || '1') === 0) return false
    return true
  }

  // Vue 3 运行时把 @click 监听挂在元素的 Symbol('_vei') invokers 上，这是判断“真可点”的最可靠信号。
  const hasVueClick = (el) => {
    try {
      const symbols = Object.getOwnPropertySymbols(el)
      for (const sym of symbols) {
        const desc = String(sym.description || sym)
        if (!desc || desc.indexOf('vei') < 0) continue
        const invokers = el[sym]
        if (invokers && Object.keys(invokers).some(key => /^on(Click|Tap|Mousedown|Touchstart)/i.test(key))) return true
      }
      if (typeof el.onclick === 'function') return true
      if (el.hasAttribute && el.hasAttribute('data-tab')) return true
    } catch (error) { /* 忽略 */ }
    return false
  }

  const INTERACTIVE_TAGS = { button: 1, a: 1, input: 1, textarea: 1, select: 1, summary: 1 }
  const INTERACTIVE_ROLES = /^(button|tab|link|checkbox|switch|radio|menuitem|option)$/
  const isInteractive = (el) => {
    const tag = el.tagName ? el.tagName.toLowerCase() : ''
    if (INTERACTIVE_TAGS[tag]) return true
    const role = el.getAttribute('role') || ''
    if (INTERACTIVE_ROLES.test(role)) return true
    if (hasVueClick(el)) return true
    try { if (win.getComputedStyle(el).cursor === 'pointer') return true } catch (error) { /* 忽略 */ }
    return false
  }

  const SENSITIVE_INPUT = /密码|password|验证码|支付密码|身份证/i
  const labelOf = (el, tag) => {
    if (tag === 'input' || tag === 'textarea') {
      const placeholder = el.getAttribute('placeholder') || ''
      const inputType = (el.getAttribute('type') || 'text').toLowerCase()
      // 凭据盲区：密码/验证码类输入框的值不进入快照、不发给模型
      const sensitive = inputType === 'password' || SENSITIVE_INPUT.test(placeholder + ' ' + (el.getAttribute('name') || ''))
      const value = sensitive ? '' : (el.value || '')
      return { text: sensitive ? placeholder : (value || placeholder), value: clean(value, 80), placeholder: clean(placeholder, 48), inputType, sensitive }
    }
    const text = el.innerText || el.textContent || ''
    return { text: clean(text, 56) }
  }

  const collected = []
  const all = doc.querySelectorAll('body *')
  for (let index = 0; index < all.length; index++) {
    const el = all[index]
    if (!isInteractive(el)) continue
    if (!isVisible(el)) continue
    const tag = el.tagName.toLowerCase()
    const rect = el.getBoundingClientRect()
    const viewW = win.innerWidth || 390
    const viewH = win.innerHeight || 800
    const inView = rect.bottom > 4 && rect.top < viewH - 4 && rect.right > 4 && rect.left < viewW - 4
    const label = labelOf(el, tag)
    const disabled = Boolean(el.disabled) || el.getAttribute('aria-disabled') === 'true'
    collected.push({
      el,
      tag,
      role: tag === 'input' || tag === 'textarea' ? tag : (el.getAttribute('role') || 'button'),
      text: label.text,
      value: label.value,
      placeholder: label.placeholder,
      inputType: label.inputType,
      sensitive: label.sensitive,
      x: Math.round(rect.left),
      y: Math.round(rect.top),
      w: Math.round(rect.width),
      h: Math.round(rect.height),
      inView,
      disabled
    })
  }

  // 屏幕内优先、从上到下排序，最多保留 70 个，避免提示词膨胀。
  collected.sort((a, b) => (Number(b.inView) - Number(a.inView)) || (a.y - b.y) || (a.x - b.x))
  const elements = []
  const chosen = collected.slice(0, MAX_ELEMENTS)
  for (let index = 0; index < chosen.length; index++) {
    const item = chosen[index]
    const id = 'e' + (index + 1)
    item.el.setAttribute(EID, id)
    const entry = {
      id,
      tag: item.tag,
      role: item.role,
      text: item.text,
      x: item.x,
      y: item.y,
      w: item.w,
      h: item.h,
      cx: Math.round(item.x + item.w / 2),
      cy: Math.round(item.y + item.h / 2),
      inView: item.inView
    }
    if (item.tag === 'input' || item.tag === 'textarea') {
      entry.value = item.value || ''
      entry.placeholder = item.placeholder || ''
      if (item.inputType) entry.inputType = item.inputType
      if (item.sensitive) entry.sensitive = true
    }
    if (item.disabled) entry.disabled = true
    elements.push(entry)
  }

  // 路由：优先用配置的 routeScript（表达式，返回字符串或 { path, query }），否则默认 hash 优先 / pathname + search。
  let route = { path: '', query: {} }
  try {
    let raw = null
    if (options.routeScript) raw = new Function('return (' + String(options.routeScript) + ')')()
    else raw = (win.location.hash && win.location.hash.length > 1) ? win.location.hash.slice(1) : (win.location.pathname + win.location.search)
    if (raw && typeof raw === 'object') {
      route = { path: String(raw.path || ''), query: raw.query || {} }
    } else if (raw != null) {
      const value = String(raw)
      const qIndex = value.indexOf('?')
      const pathPart = qIndex >= 0 ? value.slice(0, qIndex) : value
      const query = {}
      if (qIndex >= 0) {
        const queryPart = value.slice(qIndex + 1).split('#')[0]
        new URLSearchParams(queryPart).forEach((val, key) => { query[key] = val })
      }
      route = { path: pathPart, query }
    }
  } catch (error) {
    route = { path: '', query: {} }
  }

  const visibleText = (selector, max) => {
    if (!selector) return ''
    try {
      const nodes = Array.prototype.slice.call(doc.querySelectorAll(String(selector)))
      for (const node of nodes) {
        if (!isVisible(node)) continue
        const text = clean(node.innerText || node.textContent, max || 80)
        if (text) return text
      }
    } catch (error) { /* 选择器非法时忽略 */ }
    return ''
  }

  const toast = visibleText(options.toastSelector, 80)
  const modal = visibleText(options.modalSelector, 180)

  let title = ''
  if (options.titleSelector) title = visibleText(options.titleSelector, 40)
  if (!title) title = clean(doc.title || '', 40)

  // 页面可见文本：保留换行结构，过长时保留头尾（对话页最新消息在底部）。
  const rawLines = String(doc.body.innerText || '').split(/\n+/).map(line => line.replace(/\s+/g, ' ').trim()).filter(Boolean)
  let text = rawLines.join('\n')
  if (text.length > 3200) text = text.slice(0, 1400) + '\n…（中间省略）…\n' + text.slice(-1700)

  // 主要滚动容器是否还能继续滚动（帮助模型判断是否需要滑动）。
  let scrollDown = false
  let scrollUp = false
  try {
    const candidates = doc.querySelectorAll('div, main, section, ul, ol, [class*="scroll"], [data-scroll]')
    const limit = Math.min(candidates.length, 500)
    for (let index = 0; index < limit; index++) {
      const el = candidates[index]
      if (!isVisible(el)) continue
      const style = win.getComputedStyle(el)
      if (!/(auto|scroll)/.test(style.overflowY)) continue
      if (el.scrollHeight > el.clientHeight + 6) {
        if (el.scrollTop + el.clientHeight < el.scrollHeight - 6) scrollDown = true
        if (el.scrollTop > 6) scrollUp = true
      }
    }
    const rootScroller = doc.scrollingElement || doc.documentElement
    if (rootScroller && rootScroller.scrollHeight > win.innerHeight + 6) {
      if (rootScroller.scrollTop + win.innerHeight < rootScroller.scrollHeight - 6) scrollDown = true
      if (rootScroller.scrollTop > 6) scrollUp = true
    }
  } catch (error) { /* 忽略 */ }

  return {
    route,
    title,
    toast,
    modal,
    text,
    elements,
    scroll: { down: scrollDown, up: scrollUp },
    viewport: { w: win.innerWidth, h: win.innerHeight },
    totalInteractive: collected.length
  }
}
