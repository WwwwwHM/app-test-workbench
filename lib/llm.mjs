// OpenAI 兼容 Chat Completions 客户端（默认 DeepSeek）。
// 配置优先级：环境变量 LLM_* / DEEPSEEK_* > 仓库根目录 .env（只读，不落盘、不下发前端）。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const libDir = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(libDir, '..')
const envFilePath = path.join(repoRoot, '.env')

function parseEnvFile(file) {
  const result = {}
  let text = ''
  try { text = fs.readFileSync(file, 'utf8') } catch { return result }
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const eq = trimmed.indexOf('=')
    if (eq <= 0) continue
    const key = trimmed.slice(0, eq).trim()
    let value = trimmed.slice(eq + 1).trim()
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1)
    result[key] = value
  }
  return result
}

export function resolveLlmConfig() {
  const envFile = parseEnvFile(envFilePath)
  const pick = (...values) => values.find(value => typeof value === 'string' && value.trim())?.trim()
  const apiKey = pick(process.env.LLM_API_KEY, process.env.DEEPSEEK_API_KEY, envFile.DEEPSEEK_API_KEY, envFile.LLM_API_KEY) || ''
  const baseUrl = (pick(process.env.LLM_BASE_URL, process.env.DEEPSEEK_BASE_URL, envFile.DEEPSEEK_BASE_URL, envFile.LLM_BASE_URL) || 'https://api.deepseek.com/v1').replace(/\/+$/, '')
  const model = pick(process.env.LLM_MODEL, process.env.DEEPSEEK_MODEL, envFile.DEEPSEEK_MODEL, envFile.LLM_MODEL) || 'deepseek-flash'
  const vision = ['1', 'true', 'on'].includes(String(process.env.LLM_VISION || '').toLowerCase())
  const maxTokens = Math.max(200, Math.min(4096, Number(process.env.LLM_MAX_TOKENS) || 900))
  const keySource = apiKey
    ? (process.env.LLM_API_KEY ? 'env:LLM_API_KEY' : process.env.DEEPSEEK_API_KEY ? 'env:DEEPSEEK_API_KEY' : 'file:.env')
    : 'none'
  return { apiKey, baseUrl, model, vision, maxTokens, keySource }
}

export function publicLlmConfig(config) {
  return { model: config.model, baseUrl: config.baseUrl, hasKey: Boolean(config.apiKey), keySource: config.keySource, vision: config.vision }
}

export class LlmError extends Error {
  constructor(message, status) {
    super(message)
    this.name = 'LlmError'
    this.status = status || 0
  }
}

/**
 * @param {ReturnType<typeof resolveLlmConfig>} config
 * @param {Array<{role:string, content:any}>} messages
 * @param {{ json?: boolean, signal?: AbortSignal, timeoutMs?: number, maxTokens?: number, temperature?: number }} [opts]
 */
export async function chatCompletion(config, messages, opts = {}) {
  if (!config.apiKey) throw new LlmError('未配置模型 API Key（请设置环境变量 LLM_API_KEY 或 DEEPSEEK_API_KEY，或在仓库根目录 .env 中写入 DEEPSEEK_API_KEY）')
  const timeoutMs = opts.timeoutMs || 90000
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Error('LLM 请求超时')), timeoutMs)
  const onAbort = () => controller.abort(new Error('已取消'))
  if (opts.signal) {
    if (opts.signal.aborted) controller.abort(new Error('已取消'))
    else opts.signal.addEventListener('abort', onAbort, { once: true })
  }
  const startedAt = Date.now()
  const baseBody = {
    model: config.model,
    messages,
    temperature: opts.temperature ?? 0.1,
    max_tokens: opts.maxTokens ?? config.maxTokens,
    stream: false
  }
  const call = async (body) => {
    const response = await fetch(config.baseUrl + '/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + config.apiKey },
      body: JSON.stringify(body),
      signal: controller.signal
    })
    const text = await response.text()
    let data = null
    try { data = JSON.parse(text) } catch { /* 保留原文 */ }
    if (!response.ok) {
      const message = data?.error?.message || text.slice(0, 200) || ('HTTP ' + response.status)
      const error = new LlmError(message, response.status)
      error.body = text.slice(0, 500)
      throw error
    }
    if (!data || !data.choices || !data.choices[0]) throw new LlmError('模型返回格式异常：' + text.slice(0, 200), response.status)
    const choice = data.choices[0]
    return {
      content: choice.message?.content ?? '',
      finishReason: choice.finish_reason || '',
      usage: data.usage || {},
      model: data.model || config.model,
      ms: Date.now() - startedAt
    }
  }
  try {
    let result
    if (opts.json) {
      try {
        result = await call({ ...baseBody, response_format: { type: 'json_object' } })
      } catch (error) {
        // 部分兼容网关不支持 response_format：去掉后重试一次（仅对 400 类参数错误降级）
        if (error instanceof LlmError && error.status >= 400 && error.status < 500 && error.status !== 401 && error.status !== 429) {
          result = await call(baseBody)
        } else {
          throw error
        }
      }
    } else {
      result = await call(baseBody)
    }
    return result
  } catch (error) {
    if (controller.signal.aborted) {
      const reason = controller.signal.reason instanceof Error ? controller.signal.reason.message : 'LLM 请求超时或已取消'
      throw new LlmError(reason)
    }
    throw error
  } finally {
    clearTimeout(timer)
    if (opts.signal) opts.signal.removeEventListener('abort', onAbort)
  }
}
