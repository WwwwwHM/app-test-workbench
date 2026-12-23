// 测试报告落盘：runs/<runId>/report.json（结构化）+ report.md（可读版）。
import fs from 'node:fs'
import path from 'node:path'

const STATUS_TEXT = {
  running: '运行中',
  passed: '通过',
  failed: '未通过',
  aborted: '已中止',
  max_steps: '步数用尽',
  error: '运行出错'
}

export function statusText(status) {
  return STATUS_TEXT[status] || status
}

function actionLine(step) {
  const action = step.action || {}
  switch (action.action) {
    case 'click': return action.target ? `click ${action.target}${step.targetLabel ? '「' + step.targetLabel + '」' : ''}` : `click (${action.x}, ${action.y})`
    case 'type': return `type ${action.target || ''}「${String(action.text || '').slice(0, 40)}」${action.submit ? ' + Enter' : ''}`
    case 'swipe': return `swipe ${action.direction || 'up'} ${action.distance || 360}px`
    case 'wait': return `wait ${action.ms || 800}ms`
    case 'back': return 'back'
    case 'relaunch': return `relaunch ${action.url}`
    case 'assert': return `assert ${action.text ? 'text=' + action.text : ''}${action.route ? ' route=' + action.route : ''}`
    case 'finish': return `finish → ${action.verdict}`
    case 'verify': return 'verify → 独立验收判定驳回'
    default: return String(action.action || 'unknown')
  }
}

function timingsLine(step) {
  const t = step.timings
  if (!t) return ''
  const parts = []
  if (t.snapshotMs) parts.push('快照 ' + t.snapshotMs + 'ms')
  if (t.llmMs) parts.push('模型 ' + t.llmMs + 'ms')
  if (t.verifyMs) parts.push('验收判定 ' + t.verifyMs + 'ms')
  if (t.execMs) parts.push('执行 ' + t.execMs + 'ms')
  if (t.settleMs) parts.push('等待 ' + t.settleMs + 'ms')
  if (t.afterSnapshotMs) parts.push('复快照 ' + t.afterSnapshotMs + 'ms')
  if (t.screenshotMs) parts.push('截图 ' + t.screenshotMs + 'ms')
  if (t.totalMs) parts.push('合计 ' + t.totalMs + 'ms')
  return parts.length ? parts.join(' · ') : ''
}

function joinReasons(list) {
  return (Array.isArray(list) ? list : []).map(item => String(item).replace(/[。；;.\s]+$/, '')).filter(Boolean).join('；')
}

function verifyLine(verify) {
  if (!verify) return ''
  const head = verify.pass ? '✅ 通过' : '❌ 未通过'
  const reasons = verify.reasons && verify.reasons.length ? '理由：' + joinReasons(verify.reasons) : ''
  const missing = verify.missing && verify.missing.length ? '缺少证据：' + joinReasons(verify.missing) : ''
  return [head, reasons, missing].filter(Boolean).join(' — ')
}

export function buildReportMarkdown(run) {
  const lines = []
  lines.push('# ' + (run.appName || 'APP') + ' · LLM 自动点击测试报告')
  lines.push('')
  lines.push('- **用例目标**：' + (run.goal || ''))
  if (run.criteria) lines.push('- **验收要点**：' + run.criteria)
  lines.push('- **结论**：' + (run.status === 'passed' ? '✅ 通过' : run.status === 'failed' ? '❌ 未通过' : run.status === 'aborted' ? '⏹ 已中止' : run.status === 'max_steps' ? '⚠️ 步数用尽（未确认通过）' : '⚠️ ' + statusText(run.status)) + (run.summary ? ' — ' + run.summary : ''))
  lines.push('- **模型**：' + (run.model || '') + ' · **步数**：' + (run.steps ? run.steps.length : 0) + ' / ' + (run.maxSteps || 0) + ' · **耗时**：' + ((run.durationMs || 0) / 1000).toFixed(1) + 's')
  if (run.usage) lines.push('- **模型调用**：' + (run.usage.calls || 0) + ' 次 · tokens ' + ((run.usage.prompt_tokens || 0) + (run.usage.completion_tokens || 0)) + '（输入 ' + (run.usage.prompt_tokens || 0) + ' / 输出 ' + (run.usage.completion_tokens || 0) + '）')
  if (run.device) lines.push('- **设备**：' + (run.device.name || run.device.id || '') + ' · **开始**：' + (run.startedAt || ''))
  if (run.gateBlocked) lines.push('- **安全闸门**：拦截 ' + run.gateBlocked + ' 次高风险/敏感动作')
  if (run.verifyRejects) lines.push('- **独立验收判定**：驳回 ' + run.verifyRejects + ' 次')
  if (run.verify) lines.push('- **验收判定员**：' + verifyLine(run.verify))
  lines.push('')
  lines.push('## 步骤明细')
  lines.push('')
  for (const step of run.steps || []) {
    lines.push(`### 第 ${step.n} 步 · ${step.action && step.action.action ? step.action.action : '?'}${step.ok ? '' : '（失败）'}`)
    if (step.thought) lines.push('- **思考**：' + step.thought)
    lines.push('- **动作**：`' + actionLine(step) + '`')
    if (step.gate && step.gate.decision === 'deny') lines.push('- **安全闸门**：⛔ 拦截（' + (step.gate.rule || 'rule') + '）— ' + (step.gate.reason || ''))
    else if (step.gate && step.gate.decision === 'allow' && step.gate.note) lines.push('- **安全闸门**：' + step.gate.note)
    if (step.verify) lines.push('- **验收判定**：' + verifyLine(step.verify))
    lines.push('- **结果**：' + (step.ok ? '✓' : '✗') + ' ' + (step.observation || ''))
    const timings = timingsLine(step)
    if (timings) lines.push('- **耗时**：' + timings)
    if (step.screenshot) lines.push('- **截图**：![' + step.screenshot + '](' + step.screenshot + ')')
    lines.push('')
  }
  if (!run.steps || !run.steps.length) {
    lines.push('（没有执行任何步骤）')
    lines.push('')
  }
  if (run.error) {
    lines.push('## 错误')
    lines.push('')
    lines.push('```\n' + run.error + '\n```')
    lines.push('')
  }
  return lines.join('\n')
}

export function persistRun(runDir, run) {
  fs.mkdirSync(runDir, { recursive: true })
  fs.writeFileSync(path.join(runDir, 'report.json'), JSON.stringify(run, null, 2), 'utf8')
  fs.writeFileSync(path.join(runDir, 'report.md'), buildReportMarkdown(run), 'utf8')
}
