// 安全闸门（参考 Freefall 的 safety gate）：在模型决策之外加一层确定性规则。
// 测试工作台无人值守，因此不引入 confirm 阻塞，只做 allow / deny：
//  - 高风险操作（注销、退出登录、清空、删除、取消提醒、支付）只有在测试目标/验收要点明确提到时才放行；
//  - 密码/验证码等敏感输入框按「凭据盲区」规则一律拒绝；
//  - relaunch 只允许配置允许的路由（默认 /pages/<目录>/<页面> 或 #/<路径>）。
export const HIGH_RISK_RULES = [
  { id: 'account-delete', label: '注销账号', pattern: /注销|删除账号|注销账号/ },
  { id: 'logout', label: '退出登录', pattern: /退出登录|退出账号|退出帐号/ },
  { id: 'clear-data', label: '清空数据', pattern: /清空/ },
  { id: 'delete', label: '删除', pattern: /删除/ },
  { id: 'cancel-reminder', label: '取消提醒', pattern: /确认取消|取消提醒|取消这条/ },
  { id: 'pay', label: '支付/交易', pattern: /支付|付款|购买|下单|充值/ }
]
const SENSITIVE_INPUT = /密码|password|验证码|支付密码|身份证/i
const DEFAULT_RELAUNCH_PATTERN = '^(/pages/[a-z0-9-]+/[a-z0-9-]+|#/[a-z0-9][a-z0-9/_-]*)'

function textOf(value) {
  return String(value == null ? '' : value).replace(/\s+/g, ' ').trim()
}

const ALLOWED_ACTIONS = new Set(['click', 'type', 'swipe', 'wait', 'back', 'relaunch', 'assert', 'finish'])

/**
 * @param {any} action 模型给出的动作
 * @param {any} meta 目标元素（来自当前页面快照，可为空）
 * @param {{ goal?: string, criteria?: string, adapter?: any }} ctx 测试目标、验收要点与 App 适配器
 * @returns {{ decision: 'allow'|'deny', rule: string, reason?: string, note?: string }}
 */
export function checkAction(action, meta, ctx = {}) {
  const name = action && action.action
  if (!name || !ALLOWED_ACTIONS.has(name)) return { decision: 'deny', rule: 'unknown-action', reason: '不在动作白名单内的动作：' + String(name || '（空）') }
  if (name === 'finish') return { decision: 'allow', rule: 'finish' }

  if (name === 'relaunch') {
    const raw = textOf(action.url)
    const url = raw.startsWith('#') ? raw : (raw.startsWith('/') ? raw : '/' + raw)
    const pattern = (ctx.adapter && ctx.adapter.relaunchPattern) || DEFAULT_RELAUNCH_PATTERN
    let allowed = false
    try { allowed = new RegExp(pattern).test(url) } catch { allowed = false }
    if (!allowed) {
      return { decision: 'deny', rule: 'unsafe-relaunch', reason: 'relaunch 只允许跳转到配置允许的路由（当前规则 ' + pattern + '）' }
    }
    return { decision: 'allow', rule: 'relaunch' }
  }

  if (name === 'type') {
    const label = textOf(meta && meta.placeholder) + ' ' + textOf(meta && meta.text) + ' ' + textOf(meta && meta.inputType)
    if ((meta && meta.sensitive) || SENSITIVE_INPUT.test(label)) {
      return { decision: 'deny', rule: 'sensitive-input', reason: '目标是密码/验证码等敏感输入框，按凭据盲区规则不读取也不填写' }
    }
    return { decision: 'allow', rule: 'type' }
  }

  if (name === 'click') {
    const label = textOf(meta && meta.text) + ' ' + textOf(action.label)
    const goalText = textOf(ctx.goal) + '\n' + textOf(ctx.criteria)
    for (const rule of HIGH_RISK_RULES) {
      if (!rule.pattern.test(label)) continue
      // 关键词硬下限：只要目标文案命中高风险词，且测试目标/验收要点没明确要求，就拦截
      const goalMentions = new RegExp(rule.pattern.source).test(goalText)
      if (!goalMentions) {
        return {
          decision: 'deny',
          rule: rule.id,
          reason: '目标「' + label.trim().slice(0, 30) + '」属于高风险操作（' + rule.label + '），但测试目标与验收要点均未要求'
        }
      }
      return { decision: 'allow', rule: rule.id + '-requested', note: '测试目标明确涉及「' + rule.label + '」，放行' }
    }
    return { decision: 'allow', rule: 'click' }
  }

  return { decision: 'allow', rule: name }
}
