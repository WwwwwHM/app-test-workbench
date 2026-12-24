// 动作执行层：把 LLM 产出的单个动作落到真实的手机预览 iframe 上（Playwright 驱动），并返回下一轮快照与观察摘要。
// 不写死任何 App 的全局对象：页面交互的差异（返回、直达路由、选择器等）全部来自 adapter 配置。
import { snapshotInPage } from './snapshot.mjs'

const DEFAULT_RELAUNCH_PATTERN = '^(/pages/[a-z0-9-]+/[a-z0-9-]+|#/[a-z0-9][a-z0-9/_-]*)'

export function appFrame(page) {
  const frames = page.frames().filter(frame => frame !== page.mainFrame() && !frame.isDetached())
  if (!frames.length) throw new Error('未找到手机预览 iframe，请确认工作台页面已加载完成')
  return frames[0]
}

function snapshotOptions(adapter) {
  const a = adapter || {}
  return {
    routeScript: a.routeScript || '',
    toastSelector: a.toastSelector || '',
    modalSelector: a.modalSelector || '',
    titleSelector: a.titleSelector || ''
  }
}

export async function takeSnapshot(page, adapter) {
  return await appFrame(page).evaluate(snapshotInPage, snapshotOptions(adapter))
}

/** iframe 内 CSS 坐标 → 工作台页面坐标（考虑设备缩放 / 旋转）。 */
async function toPagePoint(page, frame, x, y) {
  const box = await page.locator('#phone-frame').boundingBox()
  if (!box) throw new Error('手机屏幕不可见，无法定位坐标')
  const size = await frame.evaluate(() => ({ w: window.innerWidth, h: window.innerHeight }))
  return { x: box.x + (x / size.w) * box.width, y: box.y + (y / size.h) * box.height, size }
}

async function clickAt(page, frame, x, y) {
  const pt = await toPagePoint(page, frame, x, y)
  await page.mouse.click(pt.x, pt.y)
}

// 通过 iframe 内元素中心坐标 → 主页面鼠标点击；不直接用 frame locator.click（CSS zoom 下坐标会偏）
async function clickInFrame(page, frame, loc) {
  const center = await loc.evaluate(el => {
    const r = el.getBoundingClientRect()
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
  })
  await clickAt(page, frame, center.x, center.y)
  return center
}

function routeSummary(before, after) {
  const parts = []
  const b = before && before.route ? before.route.path : ''
  const a = after && after.route ? after.route.path : ''
  if (a && a !== b) parts.push('路由 ' + (b || '?') + ' → ' + a)
  if (after && after.toast) parts.push('出现提示「' + after.toast + '」')
  if (after && after.modal) parts.push('出现弹层「' + after.modal.slice(0, 90) + '」')
  return parts.join('；')
}

/**
 * 执行一个非 finish 动作。
 * @returns {{ok:boolean, observation:string, pointer?:{x:number,y:number}, after?:any, timings?:any}}
 */
export async function performAction(page, action, before, ctx = {}) {
  const frame = appFrame(page)
  const adapter = ctx.adapter || {}
  const emitPointer = (x, y) => {
    if (!Number.isFinite(Number(x)) || !Number.isFinite(Number(y))) return
    if (ctx.onPointer) ctx.onPointer(Number(x), Number(y))
  }
  const pointer = { x: 0, y: 0 }
  let ok = false
  let observation = ''
  let settleMs = 600
  const execStartedAt = Date.now()

  try {
    switch (action.action) {
      case 'click': {
        const target = action.target ? String(action.target).trim() : ''
        const meta = target && before ? (before.elements || []).find(item => item.id === target) : null
        if (target) {
          const loc = frame.locator('[data-wb-eid="' + target + '"]')
          const targetLoc = loc.first()
          const count = await loc.count().catch(() => 0)
          if (count > 0) {
            const center = await targetLoc.evaluate(el => {
              const r = el.getBoundingClientRect()
              return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
            }).catch(() => null)
            if (meta) emitPointer(meta.cx, meta.cy)
            else if (center) emitPointer(center.x, center.y)
            await clickInFrame(page, frame, targetLoc)
            ok = true
            observation = '已点击「' + (meta?.text || target) + '」（' + target + '）。'
          } else if (meta && meta.x != null) {
            const cx = meta.cx != null ? meta.cx : meta.x + meta.w / 2
            const cy = meta.cy != null ? meta.cy : meta.y + meta.h / 2
            emitPointer(cx, cy)
            await clickAt(page, frame, cx, cy)
            ok = true
            observation = '元素 ' + target + ' 已不在页面上，按上次快照坐标点击「' + (meta.text || target) + '」。'
          } else {
            ok = false
            observation = '未找到元素 ' + target + '（页面可能已刷新），请根据最新快照重试。'
          }
        } else if (Number.isFinite(Number(action.x)) && Number.isFinite(Number(action.y))) {
          const x = Number(action.x)
          const y = Number(action.y)
          emitPointer(x, y)
          await clickAt(page, frame, x, y)
          ok = true
          observation = '已按坐标点击 (' + x + ', ' + y + ')。'
        } else {
          ok = false
          observation = 'click 动作缺少 target 或 x/y 坐标。'
        }
        break
      }
      case 'type': {
        const target = action.target ? String(action.target).trim() : ''
        const text = action.text == null ? '' : String(action.text)
        const meta = target && before ? (before.elements || []).find(item => item.id === target) : null
        if (!target) { ok = false; observation = 'type 动作需要 target 指向一个输入框（快照里类型为 input/textarea 的元素）。'; break }
        const loc = frame.locator('[data-wb-eid="' + target + '"]').first()
        if (await loc.count().catch(() => 0) === 0) { ok = false; observation = '未找到输入框 ' + target + '，请根据最新快照重试。'; break }
        const info = await loc.evaluate(el => ({ tag: el.tagName.toLowerCase(), disabled: Boolean(el.disabled), readOnly: Boolean(el.readOnly) }))
        if (info.tag !== 'input' && info.tag !== 'textarea') {
          ok = false
          observation = '元素 ' + target + ' 是 <' + info.tag + '>，不是输入框；请选择快照中标记为 input/textarea 的元素。'
          break
        }
        if (info.disabled || info.readOnly) { ok = false; observation = '输入框 ' + target + ' 当前不可编辑。'; break }
        emitPointer(meta?.cx, meta?.cy)
        await clickInFrame(page, frame, loc)
        await loc.fill(text, { timeout: 4000 })
        if (action.submit) await loc.press('Enter')
        const actual = await loc.inputValue().catch(() => text)
        ok = true
        observation = '已在「' + (meta?.placeholder || meta?.text || target) + '」输入「' + actual.slice(0, 60) + '」' + (action.submit ? '并回车提交' : '') + '。'
        break
      }
      case 'swipe': {
        const direction = ['up', 'down', 'left', 'right'].includes(action.direction) ? action.direction : 'up'
        const distance = Math.max(80, Math.min(640, Number(action.distance) || 360))
        const size = await frame.evaluate(() => ({ w: window.innerWidth, h: window.innerHeight }))
        const cx = size.w / 2
        const cy = size.h * 0.55
        let x0 = cx, y0 = cy, x1 = cx, y1 = cy
        if (direction === 'up') { y0 = cy + distance / 2; y1 = cy - distance / 2 }
        else if (direction === 'down') { y0 = cy - distance / 2; y1 = cy + distance / 2 }
        else if (direction === 'left') { x0 = cx + distance / 2; x1 = cx - distance / 2 }
        else { x0 = cx - distance / 2; x1 = cx + distance / 2 }
        const p0 = await toPagePoint(page, frame, x0, y0)
        const p1 = await toPagePoint(page, frame, x1, y1)
        emitPointer(x0, y0)
        await page.mouse.move(p0.x, p0.y)
        await page.mouse.down()
        await page.mouse.move(p1.x, p1.y, { steps: 16 })
        await page.waitForTimeout(60)
        await page.mouse.up()
        ok = true
        observation = '已在屏幕中间向' + ({ up: '上', down: '下', left: '左', right: '右' }[direction]) + '滑动 ' + distance + 'px。'
        settleMs = 450
        break
      }
      case 'wait': {
        const ms = Math.max(100, Math.min(6000, Number(action.ms) || 800))
        await page.waitForTimeout(ms)
        ok = true
        observation = '已等待 ' + ms + 'ms。'
        settleMs = 120
        break
      }
      case 'back': {
        const res = await frame.evaluate(script => {
          try {
            if (script) {
              const result = new Function(script)()
              if (result && typeof result === 'object') return { ok: Boolean(result.ok), reason: result.reason ? String(result.reason) : '' }
              return { ok: result !== false }
            }
            if (window.history.length > 1) { window.history.back(); return { ok: true } }
            return { ok: false, reason: '当前没有可返回的上一页' }
          } catch (error) { return { ok: false, reason: String(error && error.message || error) } }
        }, adapter.backScript || '')
        ok = !!res.ok
        observation = ok ? '已触发系统返回。' : ('无法返回：' + res.reason + '。')
        break
      }
      case 'relaunch': {
        const raw = String(action.url || '').trim()
        const url = raw.startsWith('#') ? raw : (raw.startsWith('/') ? raw : '/' + raw)
        const pattern = adapter.relaunchPattern || DEFAULT_RELAUNCH_PATTERN
        let allowed = false
        try { allowed = new RegExp(pattern).test(url) } catch { allowed = false }
        if (!allowed) { ok = false; observation = 'relaunch 只允许跳转到配置允许的路由（当前规则 ' + pattern + '）。'; break }
        await frame.evaluate(payload => {
          if (payload.script) {
            new Function('url', payload.script)(payload.url)
          } else if (payload.url.startsWith('#')) {
            window.location.hash = payload.url.slice(1)
          } else {
            window.location.href = payload.url
          }
        }, { url, script: adapter.relaunchScript || '' })
        ok = true
        observation = '已直接跳转到 ' + url + '。'
        break
      }
      case 'assert': {
        const parts = []
        let passed = true
        const wantText = action.text == null ? '' : String(action.text)
        const wantRoute = action.route == null ? '' : String(action.route).replace(/^\/+/, '')
        if (wantText) {
          const haystack = (before?.text || '') + '\n' + (before?.toast || '') + '\n' + (before?.modal || '')
          const hitText = haystack.includes(wantText)
          if (!hitText) passed = false
          parts.push('文本「' + wantText + '」' + (hitText ? '存在' : '未出现'))
        }
        if (wantRoute) {
          const hitRoute = String(before?.route?.path || '').replace(/^\/+/, '') === wantRoute
          if (!hitRoute) passed = false
          parts.push('路由' + (hitRoute ? '为 ' : '应为 ') + wantRoute + '（当前 ' + (before?.route?.path || '未知') + '）')
        }
        if (!wantText && !wantRoute) { ok = false; observation = 'assert 需要 text 或 route 至少一项。'; break }
        ok = passed
        observation = '断言' + (passed ? '通过' : '失败') + '：' + parts.join('；') + '。'
        settleMs = 60
        break
      }
      default:
        ok = false
        observation = '不支持的动作类型「' + String(action.action) + '」。'
    }
  } catch (error) {
    ok = false
    observation = '执行出错：' + String(error && error.message || error).split('\n')[0].slice(0, 160)
  }

  const execMs = Date.now() - execStartedAt
  const settleStartedAt = Date.now()
  if (action.action !== 'assert') await page.waitForTimeout(settleMs)
  const settleWaitMs = Date.now() - settleStartedAt
  let after = null
  const snapStartedAt = Date.now()
  try { after = await takeSnapshot(page, adapter) } catch (error) { observation += '（快照失败：' + String(error.message || error).slice(0, 80) + '）' }
  const afterSnapshotMs = Date.now() - snapStartedAt

  if (after) {
    const change = routeSummary(before, after)
    if (change) observation += change + '。'
    else if (ok && ['click', 'type', 'back', 'relaunch'].includes(action.action)) observation += '页面未见明显变化。'
    if (after.scroll) {
      if (after.scroll.down) observation += '（页面下方还有内容，可 swipe up 查看）'
      else if (after.scroll.up) observation += '（页面上方还有内容，可 swipe down 查看）'
    }
  }

  return { ok, observation, pointer: (pointer.x || pointer.y) ? pointer : undefined, after, timings: { execMs, settleMs: settleWaitMs, afterSnapshotMs } }
}
