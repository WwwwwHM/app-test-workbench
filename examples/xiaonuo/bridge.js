// 问小诺预览壳专用桥接扩展（由工作台以 new Function('win', 'doc', 'emit', 本文件内容) 在 iframe 内执行）。
// 作用：包装预览壳的 mock 后端，把请求记录成「网络」日志；其余交互桥（涟漪、拖拽、路由/提示/弹层轮询）由工作台通用逻辑完成。
const backend = win.__xnPreview && win.__xnPreview.backend
if (backend && !backend.__wbWrapped) {
  backend.__wbWrapped = true
  const shortUrl = url => String(url || '').replace(/^https?:\/\/[^/]+(\/xiaonuo)?/, '') || '(local)'
  const originalRequest = backend.request.bind(backend)
  backend.request = async function wrappedRequest(req) {
    const startedAt = performance.now()
    const method = String(req && req.method || 'GET').toUpperCase()
    const url = shortUrl(req && req.url)
    try {
      const response = await originalRequest(req)
      emit('net', method + ' ' + url + ' → ' + response.status + ' · ' + Math.round(performance.now() - startedAt) + 'ms')
      return response
    } catch (error) {
      emit('error', '请求失败 ' + method + ' ' + url + '：' + String(error && error.message || error))
      throw error
    }
  }
  const originalOpenChat = backend.openChat.bind(backend)
  backend.openChat = function wrappedOpenChat(data, headers, handlers) {
    const startedAt = performance.now()
    let done = false
    const finish = ok => {
      if (done) return
      done = true
      emit(ok ? 'net' : 'error', 'POST /v1/chat（流式）' + (ok ? ' 完成' : ' 失败') + ' · ' + Math.round(performance.now() - startedAt) + 'ms')
    }
    emit('net', 'POST /v1/chat（流式）→ 开始')
    return originalOpenChat(data, headers, {
      ...handlers,
      onEnd() { try { handlers && handlers.onEnd && handlers.onEnd() } finally { finish(true) } },
      onError(message) { try { handlers && handlers.onError && handlers.onError(message) } finally { finish(false) } }
    })
  }
}
