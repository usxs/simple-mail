import { escapeHtml } from './util.js';

const STATUS = {
  404: {
    title: '页面不存在',
    desc: '这个地址可能已经失效，或者从来没有存在过。'
  },
  410: {
    title: '邮箱已过期',
    desc: '临时邮箱到期后会自动销毁，里面的邮件也一并删除。'
  },
  500: {
    title: '服务暂时不可用',
    desc: '刚才的请求没有完成。稍等一会儿再试，或者回到首页重新生成一个邮箱。'
  }
};

export function renderErrorPage(status = 404) {
  const meta = STATUS[status] || STATUS[500];
  return `<!doctype html>
<html lang="zh-CN" data-theme="light">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light dark">
  <meta name="theme-color" content="#F7F7F8">
  <title>${meta.title} · 简邮</title>
  <link rel="icon" href="/favicon.ico" sizes="any">
  <link rel="icon" href="/favicon.svg" type="image/svg+xml">
  <link rel="icon" href="/favicon-32.png" type="image/png" sizes="32x32">
  <link rel="icon" href="/favicon-192.png" type="image/png" sizes="192x192">
  <link rel="apple-touch-icon" href="/apple-touch-icon.png">
  <link rel="manifest" href="/manifest.webmanifest">
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600&family=JetBrains+Mono:wght@400;500&family=Noto+Sans+SC:wght@400;500;600&display=swap" rel="stylesheet">
  <link rel="stylesheet" href="/style.css">
  <script src="/theme.js" defer></script>
</head>
<body class="narrow error-body">
  <header class="site-header">
    <div class="header-inner">
      <a class="brand" href="/" aria-label="简邮首页">
        <span class="brand-mark" aria-hidden="true"><img src="/favicon.svg" alt="" width="32" height="32"></span>
        <span class="brand-name">简邮</span>
      </a>
      <a class="header-link" href="/">返回首页</a>
    </div>
  </header>

  <main class="error-shell">
    <p class="error-code">${escapeHtml(String(status))}</p>
    <h1>${escapeHtml(meta.title)}</h1>
    <p class="error-desc">${escapeHtml(meta.desc)}</p>
    <a class="btn btn-primary" href="/">生成一个临时邮箱</a>
  </main>

  <footer class="site-footer">
    <div class="footer-inner">
      <p>© <span id="footer-year">2026</span> 简邮 · 公益、简单的临时邮箱</p>
      <p class="footer-muted">与「简单博客」共用一套黑白主题</p>
    </div>
  </footer>
</body>
</html>`;
}
