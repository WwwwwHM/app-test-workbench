// LLM 自动点击测试 Agent：快照 → 让模型决策下一个动作 → 安全闸门 → 在手机 iframe 上执行 → 观察变化 → 循环。
// 参考 Freefall 的 Planner / Decider 拆分与安全门：规划员负责下一步，独立验收判定员负责核对 finish(pass)，
// 确定性安全闸门在模型之外兜底（高风险操作、敏感输入、非法路由）。
// 不写死任何 App：被测 App 名称与页面适配全部由调用方通过 appName / adapter 传入。
import fs from 'node:fs'
import path from 'node:path'
import { chatCompletion } from './llm.mjs'
import { appFrame, performAction, takeSnapshot } from './actions.mjs'
import { checkAction } from './guard.mjs'
import { persistRun } from './report.mjs'

function buildSystemPrompt(appName) {
  const target = appName ? '「' + appName + '」' : '被测'
  return `你是一名严谨的移动端 App 自动化测试员，操作一部模拟手机上的${target} App（页面数据由本地预览或测试环境提供）。每一轮你会收到：测试目标、验收要点、当前页面路由、页面可见文本、可交互元素列表（每个元素带 id，如 e12，以及中心坐标）、上一步结果和最近操作历史。

你只能输出一个 JSON 对象（不要 Markdown 代码块，不要任何多余文字），结构如下：
{"thought":"一句中文：判断依据 + 下一步打算","action":"click|type|swipe|wait|back|relaunch|assert|finish", ...}

各动作需要的字段：
- click：{"action":"click","target":"e12"} 点击元素；仅当目标不在元素列表时才用 {"action":"click","x":195,"y":420}（坐标相对手机屏幕左上角）
- type：{"action":"type","target":"e5","text":"要输入的内容","submit":false} 在输入框输入；submit=true 表示输入后回车提交
- swipe：{"action":"swipe","direction":"up|down|left|right","distance":360} 在屏幕中间滑动；up 表示手指上滑（查看下方内容），down 表示手指下滑
- wait：{"action":"wait","ms":1000} 等待页面变化（例如异步加载）
- back：{"action":"back"} 系统返回上一页
- relaunch：{"action":"relaunch","url":"/目标路由"} 直接跳转（仅当明确需要或页面卡死时使用，url 必须符合当前 App 的路由格式）
- assert：{"action":"assert","text":"必须出现的文本","route":"目标路由"} 断言（text 与 route 至少给一项）
- finish：{"action":"finish","verdict":"pass|fail","summary":"结论与证据"} 目标达成或确认无法达成时结束

规则：
1. 每轮只输出一个动作。优先点击快照里列出的元素 id，不要凭空猜测坐标或不存在的文本。
2. 每次点击/输入后，下一轮先根据新的路由、页面文本、提示（toast/弹层）确认变化，再决定下一步；同一个无效动作不要连续重复超过 2 次。
3. 严格围绕测试目标与验收要点操作，不擅自做目标之外的高风险操作（注销账号、清空数据、退出登录、删除、取消提醒、支付等），除非目标明确要求。安全闸门会直接拦截这类动作。
4. 只有从页面文本或路由确认验收要点满足时，才可以 finish 且 verdict=pass，summary 要写出你看到的证据。提交 pass 后会由独立的验收判定员核对最终页面，找不到证据会被驳回并要求继续；被驳回后不要原样再次 finish(pass)。
5. 出现二次确认弹层或提示时，按提示点击对应按钮完成确认。
6. 输入框（input/textarea）必须用 type 动作填写，不要用 click 去点输入框；密码/验证码输入框不会被填写。
7. 页面较长、目标不在屏幕内时，用 swipe up 向下滚动查看。
8. 不要输出任何 JSON 以外的内容。`
}

const VERIFIER_SYSTEM_PROMPT = `你是一名独立的验收判定员（Decider），不参与操作，只根据给定事实判断测试是否达成目标。
你只能输出一个 JSON 对象（不要 Markdown 代码块，不要多余文字）：
{"pass": true|false, "reasons": ["依据1","依据2"], "missing": ["未满足的验收要点或缺少的证据"]}

判定规则：
1. 只依据【最终页面事实】【最近操作与结果】【验收要点】判断；不要相信规划员的一面之词，必须有页面文本、路由或提示作为证据。
2. 验收要点中的每一条都要能在页面事实或操作结果中找到证据，才算 pass=true；任何一条看不到证据就 pass=false，并把缺的证据写进 missing。
3. 规划员声称完成但页面没显示、或路由不对，不算通过。
4. 判定要严格但不过度：页面文案与验收要点措辞不同但语义等价时，视为满足。
5. 不要输出 JSON 以外的内容。`

const ALLOWED_ACTIONS = ['click', 'type', 'swipe', 'wait', 'back', 'relaunch', 'assert', 'finish']

function pad(n) {
  return String(n).padStart(2, '0')
}

function addUsage(run, usage) {
  run.usage.calls += 1
  if (usage) {
    run.usage.prompt_tokens += usage.prompt_tokens || 0
    run.usage.completion_tokens += usage.completion_tokens || 0
  }
}

function formatElement(el) {
  const kind = el.tag === 'input' || el.tag === 'textarea'
    ? (el.tag + (el.inputType && el.inputType !== 'text' ? ':' + el.inputType : ''))
    : (el.role || 'button')
  let label
  if (el.tag === 'input' || el.tag === 'textarea') {
    if (el.sensitive) label = '值=（敏感，已隐藏） 占位="' + String(el.placeholder || '').slice(0, 30) + '"'
    else label = '值="' + String(el.value || '').slice(0, 40) + '" 占位="' + String(el.placeholder || '').slice(0, 30) + '"'
  } else {
    label = '「' + String(el.text || '').slice(0, 48) + '」'
  }
  const flags = []
  if (el.disabled) flags.push('禁用')
  if (!el.inView) flags.push('屏幕外')
  if (el.sensitive) flags.push('敏感')
  return el.id + ' | ' + kind + ' | ' + label + ' | (' + el.cx + ',' + el.cy + ')' + (flags.length ? ' | ' + flags.join(',') : '')
}

function routeText(snapshot) {
  if (!snapshot || !snapshot.route) return '（未知）'
  const query = snapshot.route.query && Object.keys(snapshot.route.query).length ? '?' + new URLSearchParams(snapshot.route.query).toString() : ''
  return snapshot.route.path + query
}

function buildUserText({ run, snapshot, lastObservation, history, stepNo }) {
  const lines = []
  lines.push('【测试目标】')
  lines.push(run.goal)
  lines.push('')
  lines.push('【验收要点】')
  lines.push(run.criteria || '（未提供，请按测试目标自行判断）')
  lines.push('')
  lines.push('【当前进度】第 ' + stepNo + ' / ' + run.maxSteps + ' 步')
  lines.push('【当前路由】' + routeText(snapshot) + (snapshot.title ? ' · 页面标题「' + snapshot.title + '」' : ''))
  lines.push('【上一步结果】' + lastObservation)
  if (snapshot.toast) lines.push('【当前提示 toast】' + snapshot.toast)
  if (snapshot.modal) lines.push('【当前弹层】' + snapshot.modal)
  if (snapshot.scroll && (snapshot.scroll.down || snapshot.scroll.up)) {
    lines.push('【滚动状态】' + (snapshot.scroll.down ? '下方还有内容 ' : '') + (snapshot.scroll.up ? '上方还有内容' : ''))
  }
  lines.push('')
  lines.push('【页面可见文本】')
  lines.push(snapshot.text || '（空）')
  lines.push('')
  lines.push('【可交互元素】（共 ' + snapshot.elements.length + ' 个，格式：id | 类型 | 文本 | 中心坐标）')
  if (snapshot.elements.length) lines.push(snapshot.elements.map(formatElement).join('\n'))
  else lines.push('（当前页面没有识别到可交互元素）')
  lines.push('')
  lines.push('【最近操作】')
  if (history.length) lines.push(history.slice(-8).join('\n'))
  else lines.push('（尚无操作）')
  lines.push('')
  lines.push('请输出下一步动作 JSON。')
  return lines.join('\n')
}

function buildMessages({ run, snapshot, lastObservation, history, stepNo, imageFile, appName }) {
  const userText = buildUserText({ run, snapshot, lastObservation, history, stepNo })
  let userContent = userText
  if (imageFile) {
    try {
      const dataUrl = 'data:image/png;base64,' + fs.readFileSync(imageFile).toString('base64')
      userContent = [{ type: 'text', text: userText }, { type: 'image_url', image_url: { url: dataUrl } }]
    } catch { /* 图片读取失败则退回纯文本 */ }
  }
  return [
    { role: 'system', content: buildSystemPrompt(appName) },
    { role: 'user', content: userContent }
  ]
}

function parseJsonObject(content) {
  if (!content) return null
  let text = String(content).trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '')
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  try {
    const data = JSON.parse(text.slice(start, end + 1))
    return data && typeof data === 'object' && !Array.isArray(data) ? data : null
  } catch { return null }
}

export function parseActionJson(content) {
  const data = parseJsonObject(content)
  if (!data) return null
  let name = String(data.action || '').toLowerCase().trim()
  if (!ALLOWED_ACTIONS.includes(name)) {
    const alt = String(data.type || data.name || data.op || '').toLowerCase().trim()
    if (ALLOWED_ACTIONS.includes(alt)) name = alt
  }
  if (!ALLOWED_ACTIONS.includes(name)) return null
  const action = { ...data, action: name }
  if (name === 'type') action.text = action.text == null ? '' : String(action.text)
  if (name === 'click') {
    if (action.target != null) action.target = String(action.target).trim()
    if (action.x != null) action.x = Number(action.x)
    if (action.y != null) action.y = Number(action.y)
  }
  if (name === 'swipe') {
    action.direction = ['up', 'down', 'left', 'right'].includes(action.direction) ? action.direction : 'up'
    action.distance = Number(action.distance) || 360
  }
  if (name === 'wait') action.ms = Number(action.ms) || 800
  if (name === 'finish') action.verdict = action.verdict === 'pass' ? 'pass' : 'fail'
  return { thought: String(data.thought || data.reason || '').slice(0, 300), action }
}

export function describeAction(action, targetLabel) {
  switch (action.action) {
    case 'click': return action.target ? '点击 ' + action.target + (targetLabel ? '「' + targetLabel + '」' : '') : '点击坐标 (' + action.x + ',' + action.y + ')'
    case 'type': return '在 ' + (action.target || '?') + ' 输入「' + String(action.text || '').slice(0, 24) + '」' + (action.submit ? ' + 回车' : '')
    case 'swipe': return '向' + ({ up: '上', down: '下', left: '左', right: '右' }[action.direction] || action.direction) + '滑动 ' + (action.distance || 360) + 'px'
    case 'wait': return '等待 ' + (action.ms || 800) + 'ms'
    case 'back': return '系统返回'
    case 'relaunch': return '直达 ' + action.url
    case 'assert': return '断言 ' + [action.text ? '文本「' + action.text + '」' : '', action.route ? '路由 ' + action.route : ''].filter(Boolean).join(' ')
    case 'finish': return '结束测试（' + (action.verdict === 'pass' ? '通过' : '未通过') + '）'
    case 'verify': return '独立验收判定（驳回）'
    default: return String(action.action || '未知动作')
  }
}

/** 把 App 重置到首次启动状态：优先执行 adapter.resetScript，否则清空本地存储并刷新 iframe。 */
export async function resetApp(page, adapter = {}) {
  const frame = appFrame(page)
  const script = adapter.resetScript || ''
  await frame.evaluate(payload => {
    if (payload.script) {
      try { new Function(payload.script)(); return { ran: true } } catch (error) { return { ran: false, error: String(error && error.message || error) } }
    }
    try { window.localStorage.clear(); window.sessionStorage.clear() } catch (error) { /* 忽略 */ }
    window.location.reload()
    return { ran: true }
  }, { script }).catch(() => { /* 刷新导致上下文销毁属正常 */ })
  await page.waitForTimeout(600)
  const nextFrame = appFrame(page)
  await nextFrame.waitForLoadState('domcontentloaded', { timeout: 15000 }).catch(() => {})
  await nextFrame.waitForFunction(() => document.readyState === 'complete' && !!document.body && document.body.children.length > 0, null, { timeout: 15000 }).catch(() => {})
  await page.waitForTimeout(500)
  await nextFrame.waitForFunction(() => !!window.__wbBridgeReady, null, { timeout: 5000 }).catch(() => {})
}

async function saveShot(page, runDir, name) {
  const startedAt = Date.now()
  try {
    fs.mkdirSync(runDir, { recursive: true })
    const file = path.join(runDir, name)
    await page.locator('#phone-frame').screenshot({ path: file, type: 'png', timeout: 10000 })
    return { name, ms: Date.now() - startedAt }
  } catch (error) {
    return { name: '', ms: Date.now() - startedAt }
  }
}

/**
 * 独立验收判定员（Decider）：只核对最终页面事实与验收要点，不执行动作。
 */
export async function verifyRun({ run, snapshot, history, summary, llmConfig, signal }) {
  const facts = []
  facts.push('【测试目标】')
  facts.push(run.goal)
  facts.push('')
  facts.push('【验收要点】')
  facts.push(run.criteria || '（未提供；请按测试目标判断是否达成）')
  facts.push('')
  facts.push('【规划员声称的结论】')
  facts.push(summary || '（未提供）')
  facts.push('')
  facts.push('【最终页面事实】')
  facts.push('路由：' + routeText(snapshot))
  if (snapshot.title) facts.push('页面标题：' + snapshot.title)
  if (snapshot.toast) facts.push('当前提示 toast：' + snapshot.toast)
  if (snapshot.modal) facts.push('当前弹层：' + snapshot.modal)
  facts.push('页面可见文本：')
  facts.push(snapshot.text || '（空）')
  facts.push('')
  facts.push('【最近操作与结果】')
  facts.push(history.length ? history.slice(-10).join('\n') : '（无）')
  facts.push('')
  facts.push('请逐条核对验收要点并输出判定 JSON。')
  const reply = await chatCompletion(llmConfig, [
    { role: 'system', content: VERIFIER_SYSTEM_PROMPT },
    { role: 'user', content: facts.join('\n') }
  ], { json: true, signal, maxTokens: 400, temperature: 0 })
  const data = parseJsonObject(reply.content) || {}
  const reasons = Array.isArray(data.reasons) ? data.reasons.map(String).filter(Boolean).slice(0, 4) : (data.reason ? [String(data.reason)] : [])
  const missing = Array.isArray(data.missing) ? data.missing.map(String).filter(Boolean).slice(0, 4) : []
  const pass = data.pass === true
  if (!pass && !reasons.length && !missing.length) missing.push('判定员未给出具体理由（按未通过处理）')
  return { pass, reasons, missing, ms: reply.ms, model: reply.model, usage: reply.usage || {}, raw: String(reply.content || '').slice(0, 300) }
}

/**
 * Dry-run 预演：只让模型看当前页面并规划下一步，不执行任何动作（参考 Freefall 的 dry-run 模式）。
 */
export async function planNext({ page, goal, criteria, llmConfig, signal, adapter, appName }) {
  const snapshot = await takeSnapshot(page, adapter)
  const messages = buildMessages({
    run: { goal, criteria, maxSteps: 1 }, snapshot,
    lastObservation: '（演练模式 Dry-run：只规划下一步，不执行任何动作）', history: [], stepNo: 1, imageFile: '', appName
  })
  const reply = await chatCompletion(llmConfig, messages, { json: true, signal, maxTokens: 600 })
  const parsed = parseActionJson(reply.content)
  if (!parsed) throw new Error('模型输出无法解析为动作 JSON：' + String(reply.content || '').slice(0, 120))
  const meta = parsed.action.target ? (snapshot.elements || []).find(item => item.id === parsed.action.target) : null
  return {
    thought: parsed.thought,
    action: parsed.action,
    targetLabel: meta ? (meta.text || meta.placeholder || '') : '',
    targetRect: meta ? { x: meta.x, y: meta.y, w: meta.w, h: meta.h } : null,
    route: snapshot.route ? snapshot.route.path : '',
    model: reply.model,
    ms: reply.ms,
    usage: reply.usage || {}
  }
}

/**
 * @param {{ page: import('playwright-core').Page, run: any, runDir: string, llmConfig: any, broadcast: (event:any)=>void, signal: AbortSignal, adapter?: any, appName?: string }} options
 */
export async function runAgent({ page, run, runDir, llmConfig, broadcast, signal, adapter = {}, appName = '' }) {
  const startedAt = Date.now()
  const emit = () => broadcast({ type: 'run', run })
  const history = []
  let snapshot = null
  let lastObservation = '（测试开始，尚未执行动作）'
  let lastShotFile = ''
  let finished = false
  let snapshotMs = 0

  try {
    const snapStarted = Date.now()
    snapshot = await takeSnapshot(page, adapter)
    snapshotMs = Date.now() - snapStarted
    run.initialRoute = snapshot.route ? snapshot.route.path : ''
    emit()

    for (let stepNo = 1; stepNo <= run.maxSteps; stepNo++) {
      if (signal.aborted) { run.status = 'aborted'; run.summary = run.summary || '用户手动停止'; break }
      run.current = { n: stepNo, phase: 'thinking' }
      emit()
      const stepStarted = Date.now()
      const messages = buildMessages({ run, snapshot, lastObservation, history, stepNo, imageFile: llmConfig.vision ? lastShotFile : '', appName })
      const reply = await chatCompletion(llmConfig, messages, { json: true, signal })
      addUsage(run, reply.usage)
      let parsed = parseActionJson(reply.content)
      if (!parsed) {
        const repairMessages = [
          ...messages,
          { role: 'assistant', content: reply.content || '' },
          { role: 'user', content: '你上一条回复不是合法的动作 JSON。请只输出一个符合格式的 JSON 对象，不要任何其他文字。' }
        ]
        const repair = await chatCompletion(llmConfig, repairMessages, { json: true, signal, maxTokens: 500 }).catch(() => null)
        if (repair) {
          addUsage(run, repair.usage)
          parsed = parseActionJson(repair.content)
        }
      }
      if (!parsed) {
        const totalMs = Date.now() - stepStarted
        run.steps.push({
          n: stepNo, thought: '', action: { action: 'invalid' }, ok: false,
          observation: '模型输出无法解析为动作 JSON，本步跳过。', llmMs: reply.ms, ms: totalMs,
          screenshot: '', routeBefore: snapshot.route ? snapshot.route.path : '', routeAfter: snapshot.route ? snapshot.route.path : '',
          timings: { snapshotMs, llmMs: reply.ms, totalMs }
        })
        history.push(stepNo + '. 输出无法解析 → ✗ 跳过')
        lastObservation = '失败：上一步你的输出不是合法 JSON，请严格只输出一个 JSON 对象。'
        run.current = { n: stepNo, phase: 'done' }
        emit()
        continue
      }

      const { thought, action } = parsed
      const meta = action.target ? (snapshot.elements || []).find(item => item.id === action.target) : null
      const targetLabel = meta ? (meta.text || meta.placeholder || '') : ''

      // 确定性安全闸门（模型之外兜底）
      const gate = checkAction(action, meta, { goal: run.goal, criteria: run.criteria, adapter })
      if (gate.decision === 'deny') {
        const shot = await saveShot(page, runDir, 'step-' + pad(stepNo) + '-blocked.png')
        if (shot.name) lastShotFile = path.join(runDir, shot.name)
        const observation = '安全闸门拦截：' + (gate.reason || gate.rule)
        const totalMs = Date.now() - stepStarted
        run.steps.push({
          n: stepNo, thought, action, targetLabel, ok: false, observation, gate,
          llmMs: reply.ms, ms: totalMs, screenshot: shot.name,
          routeBefore: snapshot.route ? snapshot.route.path : '', routeAfter: snapshot.route ? snapshot.route.path : '',
          timings: { snapshotMs, llmMs: reply.ms, screenshotMs: shot.ms, totalMs }
        })
        run.gateBlocked = (run.gateBlocked || 0) + 1
        history.push(stepNo + '. ' + describeAction(action, targetLabel) + ' → ✗ ' + observation)
        if (history.length > 12) history.shift()
        lastObservation = observation + '。请换一个不涉及高风险操作的步骤继续测试目标。'
        run.current = { n: stepNo, phase: 'done' }
        emit()
        continue
      }

      if (action.action === 'finish') {
        const verdict = action.verdict === 'pass' ? 'pass' : 'fail'
        const summary = String(action.summary || '').slice(0, 500)

        // 规划员说 pass 不算数：交给独立验收判定员核对最终页面
        if (verdict === 'pass') {
          run.current = { n: stepNo, phase: 'verifying' }
          emit()
          let check = null
          try {
            check = await verifyRun({ run, snapshot, history, summary, llmConfig, signal })
            addUsage(run, check.usage)
          } catch (error) {
            if (signal.aborted) throw error
            check = { pass: false, reasons: [], missing: ['独立验收判定调用失败：' + String(error && error.message || error).slice(0, 120)], ms: 0, model: '' }
          }
          const rejectsBefore = run.verifyRejects || 0
          run.verify = { pass: check.pass, reasons: check.reasons, missing: check.missing, ms: check.ms, model: check.model, rejects: rejectsBefore }
          if (!check.pass) {
            const detail = [...check.missing, ...check.reasons].filter(Boolean).join('；') || '验收要点未在最终页面中找到证据'
            run.verifyRejects = rejectsBefore + 1
            run.verify.rejects = run.verifyRejects
            const shot = await saveShot(page, runDir, 'step-' + pad(stepNo) + '-verify-reject.png')
            if (shot.name) lastShotFile = path.join(runDir, shot.name)
            const totalMs = Date.now() - stepStarted
            run.steps.push({
              n: stepNo, thought, action: { action: 'verify', verdict: 'reject', summary }, targetLabel: '', ok: false,
              observation: '独立验收判定未通过：' + detail, verify: run.verify,
              llmMs: reply.ms, ms: totalMs, screenshot: shot.name,
              routeBefore: snapshot.route ? snapshot.route.path : '', routeAfter: snapshot.route ? snapshot.route.path : '',
              timings: { snapshotMs, llmMs: reply.ms, verifyMs: check.ms, screenshotMs: shot.ms, totalMs }
            })
            history.push(stepNo + '. finish(pass) → ✗ 独立验收判定未通过：' + detail)
            if (history.length > 12) history.shift()
            lastObservation = '独立验收判定未通过：' + detail + '。请根据最新页面继续操作补齐证据；若确认无法达成，请 finish(fail) 并说明原因。不要原样再次 finish(pass)。'
            if (run.verifyRejects >= 2) {
              run.status = 'failed'
              run.verdict = 'fail'
              run.summary = '独立验收判定两次未通过：' + detail
              finished = true
            }
            run.current = { n: stepNo, phase: 'done' }
            emit()
            continue
          }
        }

        const shot = await saveShot(page, runDir, 'step-' + pad(stepNo) + '-finish.png')
        if (shot.name) lastShotFile = path.join(runDir, shot.name)
        const totalMs = Date.now() - stepStarted
        const verifiedText = verdict === 'pass' && run.verify && run.verify.pass ? '（独立验收判定通过）' : ''
        run.steps.push({
          n: stepNo, thought, action, targetLabel: '', ok: verdict === 'pass',
          observation: '结束测试：' + (verdict === 'pass' ? '通过' : '未通过') + verifiedText + (summary ? ' — ' + summary : ''),
          verify: verdict === 'pass' ? run.verify : undefined,
          llmMs: reply.ms, ms: totalMs, screenshot: shot.name,
          routeBefore: snapshot.route ? snapshot.route.path : '', routeAfter: snapshot.route ? snapshot.route.path : '',
          timings: { snapshotMs, llmMs: reply.ms, verifyMs: verdict === 'pass' && run.verify ? run.verify.ms : 0, screenshotMs: shot.ms, totalMs }
        })
        run.status = verdict === 'pass' ? 'passed' : 'failed'
        run.verdict = verdict
        run.summary = summary || (verdict === 'pass' ? '测试通过' : '测试未通过')
        run.current = { n: stepNo, phase: 'done' }
        emit()
        finished = true
        break
      }

      run.current = { n: stepNo, phase: 'acting' }
      emit()
      // 告诉页面「AI 正在操作」，桥接层据此区分 AI 点击与用户手动接管
      broadcast({ type: 'acting', on: true })
      let result
      try {
        result = await performAction(page, action, snapshot, {
          adapter,
          onPointer: (x, y) => broadcast({ type: 'pointer', x, y })
        })
      } finally {
        broadcast({ type: 'acting', on: false })
      }
      const shot = await saveShot(page, runDir, 'step-' + pad(stepNo) + '.png')
      if (shot.name) lastShotFile = path.join(runDir, shot.name)
      const totalMs = Date.now() - stepStarted
      const timings = {
        snapshotMs,
        llmMs: reply.ms,
        execMs: result.timings ? result.timings.execMs : 0,
        settleMs: result.timings ? result.timings.settleMs : 0,
        afterSnapshotMs: result.timings ? result.timings.afterSnapshotMs : 0,
        screenshotMs: shot.ms,
        totalMs
      }
      const step = {
        n: stepNo, thought, action, targetLabel,
        ok: result.ok, observation: result.observation, gate,
        llmMs: reply.ms, ms: totalMs, screenshot: shot.name,
        routeBefore: snapshot.route ? snapshot.route.path : '', routeAfter: result.after && result.after.route ? result.after.route.path : '',
        timings
      }
      run.steps.push(step)
      history.push(stepNo + '. ' + describeAction(action, targetLabel) + ' → ' + (result.ok ? '✓ ' : '✗ ') + result.observation)
      if (history.length > 12) history.shift()
      lastObservation = (result.ok ? '成功：' : '失败：') + result.observation
      if (result.after) snapshot = result.after
      snapshotMs = timings.afterSnapshotMs
      run.current = { n: stepNo, phase: 'done' }
      emit()
      if (signal.aborted) { run.status = 'aborted'; run.summary = run.summary || '用户手动停止'; break }
    }

    if (!finished && run.status === 'running') {
      run.status = 'max_steps'
      run.summary = '达到最大步数（' + run.maxSteps + '）仍未给出 finish 结论'
    }
  } catch (error) {
    if (signal.aborted) {
      run.status = 'aborted'
      run.summary = run.summary || '用户手动停止'
    } else {
      run.status = 'error'
      run.error = String(error && error.message || error)
      run.summary = '运行出错：' + run.error.slice(0, 200)
    }
  } finally {
    run.endedAt = new Date().toISOString()
    run.durationMs = Date.now() - startedAt
    run.current = null
    const finalShot = await saveShot(page, runDir, 'final.png')
    if (finalShot.name) run.finalScreenshot = finalShot.name
    try { persistRun(runDir, run) } catch (error) { run.reportError = String(error && error.message || error) }
    emit()
    broadcast({ type: 'run_done', run })
  }
  return run
}
