// 内置 Demo App：纯静态 hash 路由 SPA，用于让工作台开箱即用、离线自测。
// 数据保存在 localStorage：demo.user（昵称）、demo.items（条目列表）。
;(function () {
  var USER_KEY = 'demo.user'
  var ITEMS_KEY = 'demo.items'
  var DEFAULT_ITEMS = ['示例条目 A', '示例条目 B']

  var app = document.getElementById('app')
  var toastEl = document.getElementById('toast')
  var dialogEl = document.getElementById('dialog')
  var dialogTitle = document.getElementById('dialog-title')
  var dialogOk = document.getElementById('dialog-ok')
  var dialogCancel = document.getElementById('dialog-cancel')
  var toastTimer = null
  var dialogHandler = null

  function readJson(key, fallback) {
    try {
      var raw = window.localStorage.getItem(key)
      return raw ? JSON.parse(raw) : fallback
    } catch (error) { return fallback }
  }
  function writeJson(key, value) {
    try { window.localStorage.setItem(key, JSON.stringify(value)) } catch (error) { /* 忽略 */ }
  }
  function removeKey(key) {
    try { window.localStorage.removeItem(key) } catch (error) { /* 忽略 */ }
  }
  function getUser() {
    var user = readJson(USER_KEY, null)
    return user && typeof user === 'object' && user.name ? user : null
  }
  function getItems() {
    var items = readJson(ITEMS_KEY, null)
    if (!Array.isArray(items)) {
      items = DEFAULT_ITEMS.slice()
      writeJson(ITEMS_KEY, items)
    }
    return items
  }
  function saveItems(items) { writeJson(ITEMS_KEY, items) }

  function showToast(text) {
    if (!toastEl) return
    toastEl.textContent = String(text)
    toastEl.hidden = false
    if (toastTimer) clearTimeout(toastTimer)
    toastTimer = setTimeout(function () { toastEl.hidden = true }, 2600)
  }

  function openDialog(title, okText, onOk) {
    dialogTitle.textContent = title
    dialogOk.textContent = okText
    dialogHandler = onOk
    dialogEl.hidden = false
  }
  function closeDialog() {
    dialogEl.hidden = true
    dialogHandler = null
  }
  dialogCancel.addEventListener('click', closeDialog)
  dialogOk.addEventListener('click', function () {
    var handler = dialogHandler
    closeDialog()
    if (handler) handler()
  })

  function escapeHtml(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
    })
  }

  function currentPath() {
    var hash = window.location.hash || ''
    var path = hash.replace(/^#/, '')
    if (!path) path = '/login'
    var q = path.indexOf('?')
    if (q >= 0) path = path.slice(0, q)
    return path
  }
  function go(path) {
    if (window.location.hash === '#' + path) { render() } else { window.location.hash = path }
  }

  function renderLogin() {
    document.title = '登录 · Demo App'
    app.innerHTML =
      '<div class="page">' +
        '<div class="page__head"><div><h1 class="page__title">Demo App</h1><p class="page__sub">内置演示应用：登录、新建条目、删除条目</p></div></div>' +
        '<div class="card">' +
          '<label class="field"><span class="field__label">昵称</span>' +
          '<input class="input" id="nickname-input" type="text" placeholder="请输入昵称" autocomplete="off" /></label>' +
          '<button type="button" class="btn btn--primary btn--block" id="login-btn">进入应用</button>' +
        '</div>' +
      '</div>'
    var input = document.getElementById('nickname-input')
    var submit = function () {
      var name = String(input.value || '').trim()
      if (!name) { showToast('请输入昵称'); return }
      writeJson(USER_KEY, { name: name })
      showToast('欢迎，' + name)
      go('/home')
    }
    document.getElementById('login-btn').addEventListener('click', submit)
    input.addEventListener('keydown', function (event) { if (event.key === 'Enter') submit() })
  }

  function renderHome() {
    var user = getUser()
    if (!user) { go('/login'); return }
    document.title = '首页 · Demo App'
    var items = getItems()
    var listHtml = items.length
      ? '<ul class="list">' + items.map(function (title, index) {
          return '<li class="item">' +
            '<div class="item__main"><div class="item__title">' + escapeHtml(title) + '</div><div class="item__note">第 ' + (index + 1) + ' 条记录</div></div>' +
            '<button type="button" class="btn btn--small btn--ghost" data-delete="' + index + '">删除</button>' +
          '</li>'
        }).join('') + '</ul>'
      : '<div class="empty">还没有条目，点击上方「新建条目」添加一条</div>'
    app.innerHTML =
      '<div class="page">' +
        '<div class="page__head">' +
          '<div><h1 class="page__title">你好，' + escapeHtml(user.name) + '</h1><p class="page__sub">这里是你保存的条目</p></div>' +
        '</div>' +
        '<button type="button" class="btn btn--primary btn--block" id="new-btn" style="margin-bottom:14px">新建条目</button>' +
        listHtml +
      '</div>' +
      '<nav class="tabbar"><a class="tabbar__item tabbar__item--active" href="#/home">首页</a><a class="tabbar__item" href="#/mine">我的</a></nav>'
    document.getElementById('new-btn').addEventListener('click', function () { go('/new') })
    Array.prototype.slice.call(document.querySelectorAll('[data-delete]')).forEach(function (btn) {
      btn.addEventListener('click', function () {
        var index = Number(btn.getAttribute('data-delete'))
        var current = getItems()
        var title = current[index]
        if (title == null) return
        openDialog('确认删除「' + title + '」？', '确认删除', function () {
          var next = getItems()
          next.splice(index, 1)
          saveItems(next)
          showToast('已删除')
          render()
        })
      })
    })
  }

  function renderNew() {
    var user = getUser()
    if (!user) { go('/login'); return }
    document.title = '新建条目 · Demo App'
    app.innerHTML =
      '<div class="page">' +
        '<div class="page__head"><h1 class="page__title">新建条目</h1></div>' +
        '<div class="card">' +
          '<label class="field"><span class="field__label">标题</span>' +
          '<input class="input" id="title-input" type="text" placeholder="标题" autocomplete="off" /></label>' +
          '<label class="field"><span class="field__label">备注</span>' +
          '<textarea class="textarea" id="note-input" placeholder="备注"></textarea></label>' +
          '<div class="row">' +
            '<button type="button" class="btn btn--ghost grow" id="cancel-btn">取消</button>' +
            '<button type="button" class="btn btn--primary grow" id="save-btn">保存</button>' +
          '</div>' +
        '</div>' +
      '</div>'
    document.getElementById('cancel-btn').addEventListener('click', function () { go('/home') })
    document.getElementById('save-btn').addEventListener('click', function () {
      var title = String(document.getElementById('title-input').value || '').trim()
      if (!title) { showToast('请输入标题'); return }
      var items = getItems()
      items.unshift(title)
      saveItems(items)
      showToast('已保存')
      go('/home')
    })
  }

  function renderMine() {
    var user = getUser()
    if (!user) { go('/login'); return }
    document.title = '我的 · Demo App'
    app.innerHTML =
      '<div class="page">' +
        '<div class="page__head"><h1 class="page__title">我的</h1></div>' +
        '<div class="card">' +
          '<div class="item__title">' + escapeHtml(user.name) + '</div>' +
          '<div class="item__note">当前登录昵称</div>' +
        '</div>' +
        '<div class="card">' +
          '<button type="button" class="btn btn--ghost btn--block" id="logout-btn" style="margin-bottom:10px">退出登录</button>' +
          '<button type="button" class="btn btn--danger btn--block" id="delete-account-btn">注销账号</button>' +
        '</div>' +
      '</div>' +
      '<nav class="tabbar"><a class="tabbar__item" href="#/home">首页</a><a class="tabbar__item tabbar__item--active" href="#/mine">我的</a></nav>'
    document.getElementById('logout-btn').addEventListener('click', function () {
      removeKey(USER_KEY)
      showToast('已退出登录')
      go('/login')
    })
    document.getElementById('delete-account-btn').addEventListener('click', function () {
      openDialog('确认注销账号？注销后本地数据将被清空', '确认注销', function () {
        removeKey(USER_KEY)
        removeKey(ITEMS_KEY)
        showToast('账号已注销')
        go('/login')
      })
    })
  }

  function render() {
    if (!window.location.hash || window.location.hash === '#') {
      window.location.hash = '#/login'
      return
    }
    var path = currentPath()
    if (path === '/login') { renderLogin(); return }
    if (path === '/new') { renderNew(); return }
    if (path === '/mine') { renderMine(); return }
    if (path === '/home') { renderHome(); return }
    go('/login')
  }

  window.addEventListener('hashchange', render)
  render()
})()
