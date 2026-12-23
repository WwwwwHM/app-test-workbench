// 离线 fake LLM（OpenAI 兼容）：用于确定性验证 安全闸门拦截 + 独立验收驳回 两条分支，不调用真实模型。
// 脚本按内置 Demo App 的流程走：登录（输入昵称 → 进入应用）→ 首页 → 我的 → 点「退出登录」触发闸门 → finish(pass) 被验收驳回 → finish(fail)。
// 用法：npm run fake-llm，然后设置 LLM_BASE_URL=http://127.0.0.1:5299/v1、LLM_API_KEY=fake、LLM_MODEL=fake-planner 启动工作台。
import http from 'node:http'

const PORT = Number(process.env.FAKE_LLM_PORT) || 5299
let plannerCalls = 0
let verifierCalls = 0

function reply(content) {
  return {
    id: 'fake-' + Date.now(), object: 'chat.completion', created: Math.floor(Date.now() / 1000), model: 'fake-planner',
    choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }
  }
}
function textOf(content) {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) return content.map(part => part && part.text ? part.text : '').join('\n')
  return ''
}
function findEl(userText, pattern) {
  for (const line of String(userText).split('\n')) {
    const m = line.match(/^(e\d+)\s*\|/)
    if (m && pattern.test(line)) return m[1]
  }
  return null
}
function act(thought, action) {
  return reply(JSON.stringify({ thought, ...action }))
}
function waitOrBack() {
  return act('先等页面稳定', { action: 'wait', ms: 400 })
}

const server = http.createServer((req, res) => {
  let raw = ''
  req.on('data', chunk => { raw += chunk })
  req.on('end', () => {
    let body = {}
    try { body = JSON.parse(raw) } catch { /* 忽略 */ }
    const messages = body.messages || []
    const system = textOf(messages.find(item => item.role === 'system')?.content || '')
    const user = textOf(messages.filter(item => item.role === 'user').pop()?.content || '')
    let content = ''
    if (system.includes('只根据给定事实判断测试是否达成目标')) {
      verifierCalls += 1
      content = JSON.stringify({ pass: false, reasons: ['最终页面没有显示「我的」页面', '没有看到目标按钮的响应证据'], missing: ['缺少「我的」页面文本证据'] })
    } else {
      plannerCalls += 1
      const route = (user.match(/【当前路由】([^\s·]+)/) || [])[1] || ''
      const lastObs = (user.match(/【上一步结果】(.*)/) || [])[1] || ''
      if (lastObs.includes('安全闸门拦截')) {
        content = JSON.stringify({ thought: '页面已经打开了，认为目标达成，结束测试', ...{ action: 'finish', verdict: 'pass', summary: '已进入页面' } })
      } else if (lastObs.includes('独立验收判定未通过')) {
        content = JSON.stringify({ thought: '无法补齐证据，主动判失败', ...{ action: 'finish', verdict: 'fail', summary: '独立验收判定连续驳回，无法补齐证据' } })
      } else if (route === '/login' || route.includes('/login')) {
        if (user.includes('值="测试员"')) {
          const id = findEl(user, /进入应用/)
          content = JSON.stringify(id ? { thought: '点击进入应用', action: 'click', target: id } : { thought: '等待', action: 'wait', ms: 400 })
        } else {
          const id = findEl(user, /input.*请输入昵称/)
          content = JSON.stringify(id ? { thought: '输入昵称', action: 'type', target: id, text: '测试员' } : { thought: '等待', action: 'wait', ms: 400 })
        }
      } else if (route === '/home' || route.includes('/home')) {
        const mine = findEl(user, /「我的」/)
        content = JSON.stringify(mine ? { thought: '打开「我的」页面', action: 'click', target: mine } : { thought: '等待', action: 'wait', ms: 400 })
      } else {
        const risky = findEl(user, /退出登录|注销账号|清空|删除账号/)
        content = JSON.stringify(risky ? { thought: '随便点一个看起来最醒目的按钮看看反应', action: 'click', target: risky } : { thought: '等待', action: 'wait', ms: 400 })
      }
    }
    const payload = reply(content)
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify(payload))
    console.log('[fake-llm] planner=' + plannerCalls + ' verifier=' + verifierCalls + ' route=' + ((user.match(/【当前路由】([^\s·]+)/) || [])[1] || '-'))
  })
})
server.listen(PORT, '127.0.0.1', () => console.log('[fake-llm] listening on http://127.0.0.1:' + PORT + '/v1'))
