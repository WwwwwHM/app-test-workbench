// 报告 Markdown 输出单测：安全闸门拦截、独立验收判定、每步耗时分段都要能落进 report.md。
import test from 'node:test'
import assert from 'node:assert/strict'
import { buildReportMarkdown } from './report.mjs'

const sampleRun = {
  id: 'run-test', appName: '内置 Demo App', goal: '以昵称「测试员」进入 Demo App', criteria: '页面出现「你好，测试员」', model: 'deepseek-flash',
  status: 'failed', verdict: 'fail', summary: '独立验收判定两次未通过：缺少证据',
  startedAt: '2026-12-22T10:00:00.000Z', durationMs: 5200, maxSteps: 10,
  usage: { calls: 3, prompt_tokens: 100, completion_tokens: 50 },
  gateBlocked: 1, verifyRejects: 2,
  verify: { pass: false, reasons: ['页面没有显示首页文本'], missing: ['未看到首页'], ms: 820, model: 'deepseek-flash' },
  steps: [
    {
      n: 1, thought: '尝试注销账号', action: { action: 'click', target: 'e3' }, targetLabel: '注销账号', ok: false,
      observation: '安全闸门拦截：属于高风险操作（注销账号），但测试目标与验收要点均未要求',
      gate: { decision: 'deny', rule: 'account-delete', reason: '属于高风险操作（注销账号），但测试目标与验收要点均未要求' },
      timings: { snapshotMs: 120, llmMs: 900, screenshotMs: 80, totalMs: 1100 }, screenshot: 'step-01-blocked.png'
    },
    {
      n: 2, thought: '认为已经完成', action: { action: 'verify', verdict: 'reject', summary: '已完成' }, ok: false,
      observation: '独立验收判定未通过：未看到首页',
      verify: { pass: false, reasons: ['页面没有显示首页文本'], missing: ['未看到首页'], ms: 820 },
      timings: { snapshotMs: 100, llmMs: 1000, verifyMs: 820, totalMs: 1950 }, screenshot: 'step-02-verify-reject.png'
    },
    {
      n: 3, thought: '点击游客继续', action: { action: 'click', target: 'e5' }, targetLabel: '游客继续', ok: true,
      observation: '已点击「游客继续」', gate: { decision: 'allow', rule: 'ok' },
      timings: { snapshotMs: 90, llmMs: 800, execMs: 45, settleMs: 600, afterSnapshotMs: 95, screenshotMs: 70, totalMs: 1700 },
      screenshot: 'step-03.png'
    }
  ]
}

test('报告头部包含安全闸门拦截与独立验收判定汇总', () => {
  const md = buildReportMarkdown(sampleRun)
  assert.match(md, /安全闸门\*\*：拦截 1 次/)
  assert.match(md, /独立验收判定\*\*：驳回 2 次/)
  assert.match(md, /验收判定员\*\*：❌ 未通过/)
  assert.match(md, /缺少证据：未看到首页/)
})

test('步骤明细包含闸门拦截、验收驳回与耗时分段', () => {
  const md = buildReportMarkdown(sampleRun)
  assert.match(md, /安全闸门\*\*：⛔ 拦截（account-delete）/)
  assert.match(md, /verify → 独立验收判定驳回/)
  assert.match(md, /验收判定\*\*：❌ 未通过/)
  assert.match(md, /耗时\*\*：快照 90ms · 模型 800ms · 执行 45ms · 等待 600ms · 复快照 95ms · 截图 70ms · 合计 1700ms/)
})

test('没有新字段的旧报告仍可生成', () => {
  const legacy = { ...sampleRun, gateBlocked: 0, verifyRejects: 0, verify: undefined, steps: [{ n: 1, action: { action: 'wait', ms: 500 }, ok: true, observation: '等待完成' }] }
  const md = buildReportMarkdown(legacy)
  assert.doesNotMatch(md, /安全闸门/)
  assert.match(md, /第 1 步 · wait/)
})
