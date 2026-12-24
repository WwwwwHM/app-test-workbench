import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { LLM_LOCAL_FILE, clearUiApiKey, publicLlmConfig, resolveLlmConfig, saveUiApiKey } from './llm.mjs'

function snapshotLocalFile() {
  return fs.existsSync(LLM_LOCAL_FILE) ? fs.readFileSync(LLM_LOCAL_FILE, 'utf8') : null
}
function restoreLocalFile(backup) {
  if (backup === null) { try { fs.unlinkSync(LLM_LOCAL_FILE) } catch { /* 忽略 */ } }
  else fs.writeFileSync(LLM_LOCAL_FILE, backup, 'utf8')
}

test('界面保存/清除 API Key：校验、优先级与不清真 Key', () => {
  const localBackup = snapshotLocalFile()
  const envBackup = { LLM_API_KEY: process.env.LLM_API_KEY, DEEPSEEK_API_KEY: process.env.DEEPSEEK_API_KEY }
  try {
    delete process.env.LLM_API_KEY
    delete process.env.DEEPSEEK_API_KEY
    try { fs.unlinkSync(LLM_LOCAL_FILE) } catch { /* 忽略 */ }

    // 非法输入拒绝
    assert.throws(() => saveUiApiKey(''), /请输入 API Key/)
    assert.throws(() => saveUiApiKey('   '), /请输入 API Key/)
    assert.throws(() => saveUiApiKey('x'.repeat(513)), /过长/)
    assert.throws(() => saveUiApiKey('sk-abc\nInjected: 1'), /换行或控制字符/)

    // 清除空配置：不报错、removed=false
    assert.equal(clearUiApiKey().removed, false)

    // 保存后立即生效且 keySource 指向界面配置
    saveUiApiKey('  sk-ui-test-key  ')
    const saved = resolveLlmConfig()
    assert.equal(saved.apiKey, 'sk-ui-test-key')
    assert.equal(saved.keySource, 'ui:workbench.local.json')
    const pub = publicLlmConfig(saved)
    assert.equal(pub.hasKey, true)
    assert.equal(pub.keySource, 'ui:workbench.local.json')
    assert.equal(Object.prototype.hasOwnProperty.call(pub, 'apiKey'), false, '公开配置不得泄露 Key')
    assert.equal(JSON.stringify(pub).includes('sk-ui-test-key'), false)

    // 界面保存的 Key 优先于环境变量
    process.env.LLM_API_KEY = 'sk-env-test-key'
    assert.equal(resolveLlmConfig().apiKey, 'sk-ui-test-key')
    assert.equal(resolveLlmConfig().keySource, 'ui:workbench.local.json')

    // 清除界面 Key 后回退到环境变量
    assert.equal(clearUiApiKey().removed, true)
    const fallback = resolveLlmConfig()
    assert.equal(fallback.apiKey, 'sk-env-test-key')
    assert.equal(fallback.keySource, 'env:LLM_API_KEY')
    assert.equal(fs.existsSync(LLM_LOCAL_FILE), false, '无其他本机配置时清除后应删除文件')

    // 再次清除：没有可清除项
    assert.equal(clearUiApiKey().removed, false)
  } finally {
    restoreLocalFile(localBackup)
    for (const key of Object.keys(envBackup)) {
      if (envBackup[key] === undefined) delete process.env[key]
      else process.env[key] = envBackup[key]
    }
  }
})
