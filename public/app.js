const STORAGE_KEY = 'simple-mail:inbox';
const TITLE = '简邮 · 一个临时的收件地址';
const DEFAULT_CONFIG = {
  timezone: 'Asia/Shanghai',
  refreshSeconds: 10,
  ttlHours: 24,
  limits: { daily: 3, active: 3 },
  domains: [],
  turnstileSiteKey: null,
  links: {}
};
const PAPERCLIP = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M21 11.5 12.5 20a5 5 0 0 1-7-7l8-8a3.5 3.5 0 0 1 5 5l-8 8a2 2 0 0 1-3-3l7-7"/></svg>';

const $ = (id) => document.getElementById(id);

const state = {
  config: { ...DEFAULT_CONFIG },
  mailbox: null,
  messages: [],
  counts: { total: 0, unread: 0 },
  quota: null,
  detail: null,
  activeId: null,
  view: 'list',
  format: 'html',
  busy: false,
  refreshing: false,
  pollTimer: 0,
  ttlTimer: 0,
  toastTimer: 0,
  turnstileToken: '',
  turnstileWidget: null,
  turnstileLoading: false
};

let els = {};

function cacheElements() {
  const ids = [
    'hero-limits', 'hero-copy', 'address', 'address-sub', 'address-hint',
    'prefix-box', 'prefix-input', 'prefix-domain', 'prefix-random',
    'copy-btn', 'ttl', 'create-btn', 'create-label', 'swap-btn', 'destroy-btn',
    'turnstile-slot', 'create-error', 'quota', 'inbox-card', 'unread-badge', 'live',
    'live-label', 'refresh-btn', 'empty-state', 'empty-desc', 'mail-list', 'inbox-loading',
    'list-view', 'detail-view', 'back-btn', 'format-toggle', 'detail-subject', 'detail-from',
    'detail-to', 'detail-date', 'mail-body', 'mail-frame', 'mail-text', 'blocked-note',
    'attachments', 'attachments-list', 'confirm-dialog', 'confirm-title', 'confirm-desc',
    'confirm-ok', 'toast', 'footer-year', 'footer-links'
  ];
  for (const id of ids) {
    els[id.replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = $(id);
  }
}

async function api(path, options = {}) {
  const { method = 'GET', body, withKey = true } = options;
  const headers = new Headers({ Accept: 'application/json' });
  if (body !== undefined) headers.set('Content-Type', 'application/json');
  if (withKey && state.mailbox?.key) headers.set('X-Inbox-Key', state.mailbox.key);

  let response;
  try {
    response = await fetch(path, {
      method,
      headers,
      cache: 'no-store',
      body: body === undefined ? undefined : JSON.stringify(body)
    });
  } catch {
    const error = new Error('网络连接失败，请检查网络后重试');
    error.status = 0;
    throw error;
  }

  const data = await response.json().catch(() => null);
  if (!response.ok || !data || data.ok === false) {
    const error = new Error(data?.error || `请求失败（${response.status}）`);
    error.status = response.status;
    throw error;
  }
  return data;
}

function init() {
  cacheElements();
  if (els.footerYear) els.footerYear.textContent = String(new Date().getFullYear());
  bindEvents();
  boot().catch((error) => {
    console.error('boot failed', error);
    showToast('页面初始化失败，请刷新重试');
  });
}

async function boot() {
  const [configResult, quotaResult] = await Promise.allSettled([loadConfig(), loadQuota()]);
  if (configResult.status === 'rejected') console.error('config failed', configResult.reason);
  if (quotaResult.status === 'rejected') console.error('quota failed', quotaResult.reason);

  applyConfig();
  restoreMailbox();
  renderMailbox();
  renderMessages();
  renderQuota();
  updateTtl();

  if (state.mailbox && !state.mailbox.expired) {
    startPolling();
    await refreshInbox({ initial: true });
  } else {
    updateCreateAvailability();
  }
}

async function loadConfig() {
  try {
    const data = await api('/api/config', { withKey: false });
    state.config = {
      ...DEFAULT_CONFIG,
      ...data,
      limits: { ...DEFAULT_CONFIG.limits, ...(data.limits || {}) },
      links: data.links || {}
    };
  } catch (error) {
    console.error('config load failed', error);
    state.config = { ...DEFAULT_CONFIG };
  }
}

async function loadQuota() {
  try {
    const data = await api('/api/quota', { withKey: false });
    state.quota = data.quota || null;
  } catch (error) {
    console.error('quota load failed', error);
    state.quota = null;
  }
  renderQuota();
  updateCreateAvailability();
}

function applyConfig() {
  const config = state.config;
  const limits = config.limits;
  const ttl = config.ttlHours;
  const heroLimits = `每天 ${limits.daily} 个 · 同时保留 ${limits.active} 个 · ${ttl} 小时自动销毁`;
  if (els.heroLimits) els.heroLimits.textContent = heroLimits;
  if (els.heroCopy) {
    els.heroCopy.textContent = `点一下就有临时地址，也可以自己定前缀；邮件自动出现在收件箱里，${ttl} 小时后连同邮件一起消失。不用注册，不绑手机，也不问你是谁。`;
  }
  if (els.emptyDesc) {
    els.emptyDesc.textContent = `把上面的地址填到需要的地方，新邮件会自动出现在这里。`;
  }
  const noteLimits = $('note-limits');
  if (noteLimits) {
    noteLimits.textContent = `每个网络每天 ${limits.daily} 个，最多同时保留 ${limits.active} 个。到期自动销毁，邮件一并删除。`;
  }
  if (els.liveLabel) els.liveLabel.textContent = `${config.refreshSeconds} 秒自动刷新`;

  paintPrefixDomain();
  paintFooterLinks(config.links || {});
}

function paintPrefixDomain() {
  if (!els.prefixDomain) return;
  const domains = Array.isArray(state.config.domains) ? state.config.domains.filter(Boolean) : [];
  if (!domains.length) {
    els.prefixDomain.textContent = '@…';
    els.prefixDomain.title = '';
    return;
  }
  els.prefixDomain.textContent = '@' + domains[0] + (domains.length > 1 ? '…' : '');
  els.prefixDomain.title = domains.map((domain) => '@' + domain).join('\n');
}

function paintFooterLinks(links) {
  if (!els.footerLinks) return;
  const items = [
    [links.blog, '简单博客'],
    [links.repo, '源码']
  ].filter(([href]) => Boolean(href));
  if (!items.length) return;
  const fragment = document.createDocumentFragment();
  items.forEach(([href, label], index) => {
    if (index) fragment.append(document.createTextNode(' · '));
    const anchor = document.createElement('a');
    anchor.href = href;
    anchor.target = '_blank';
    anchor.rel = 'noopener noreferrer';
    anchor.textContent = label;
    fragment.append(anchor);
  });
  els.footerLinks.replaceChildren(fragment);
}

function restoreMailbox() {
  let saved = null;
  try {
    saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
  } catch {
    saved = null;
  }
  if (!saved || typeof saved.address !== 'string' || typeof saved.key !== 'string') {
    localStorage.removeItem(STORAGE_KEY);
    return;
  }
  if (!saved.expiresAt || Number(saved.expiresAt) <= Date.now()) {
    localStorage.removeItem(STORAGE_KEY);
    return;
  }
  state.mailbox = {
    address: saved.address,
    key: saved.key,
    createdAt: Number(saved.createdAt) || Date.now(),
    expiresAt: Number(saved.expiresAt),
    expired: false
  };
}

function saveMailbox() {
  if (!state.mailbox || state.mailbox.expired) return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      address: state.mailbox.address,
      key: state.mailbox.key,
      createdAt: state.mailbox.createdAt,
      expiresAt: state.mailbox.expiresAt
    }));
  } catch {
    // localStorage can be unavailable in private modes; the inbox still works in this tab.
  }
}

function setAddress(address) {
  const at = address.indexOf('@');
  if (at < 0) {
    els.address.textContent = address;
    return;
  }
  els.address.replaceChildren(
    document.createTextNode(address.slice(0, at + 1)),
    document.createElement('wbr'),
    document.createTextNode(address.slice(at + 1))
  );
}

function renderMailbox() {
  if (!els.address) return;
  const mailbox = state.mailbox;
  const canCreate = !mailbox || mailbox.expired;
  els.address.classList.toggle('is-placeholder', !mailbox);
  els.address.classList.toggle('is-expired', Boolean(mailbox?.expired));
  els.copyBtn.hidden = !mailbox || mailbox.expired;
  els.ttl.hidden = !mailbox;
  if (els.prefixBox) els.prefixBox.hidden = !canCreate;
  if (canCreate) paintPrefixDomain();

  if (!mailbox) {
    els.address.textContent = '还没有生成邮箱';
    els.createBtn.hidden = false;
    els.swapBtn.hidden = true;
    els.destroyBtn.hidden = true;
    els.inboxCard.hidden = true;
    els.addressSub.textContent = '可自定义前缀 · 生成后自动接收邮件';
    els.addressHint.textContent = '生成后会分配一个临时地址，到期自动销毁。';
    clearCreateError();
    ensureTurnstile();
  } else if (mailbox.expired) {
    setAddress(mailbox.address);
    els.ttl.textContent = '已过期';
    els.ttl.classList.remove('is-urgent');
    els.createBtn.hidden = false;
    els.swapBtn.hidden = true;
    els.destroyBtn.hidden = true;
    els.inboxCard.hidden = true;
    els.addressSub.textContent = '这个地址已经停止收信';
    els.addressHint.textContent = '邮箱到期后，地址和邮件都会被清理。生成一个新的就好。';
    clearCreateError();
    ensureTurnstile();
  } else {
    setAddress(mailbox.address);
    els.createBtn.hidden = true;
    els.swapBtn.hidden = false;
    els.destroyBtn.hidden = false;
    els.inboxCard.hidden = false;
    els.addressSub.textContent = `收件箱每 ${state.config.refreshSeconds} 秒自动检查一次`;
    els.addressHint.textContent = '邮件会保存在这个临时邮箱里，到期后自动销毁。';
    clearCreateError();
    els.turnstileSlot.hidden = true;
    updateTtl();
  }
  updateCreateAvailability();
}

function renderQuota() {
  if (!els.quota) return;
  if (!state.quota) {
    els.quota.textContent = '额度暂时不可用';
    return;
  }
  const daily = state.quota.daily || {};
  const active = state.quota.active || {};
  els.quota.textContent = `今日 ${daily.used || 0}/${daily.limit || 0} · 同时 ${active.used || 0}/${active.limit || 0}`;
  els.quota.title = `每天最多生成 ${daily.limit || 0} 个，最多同时保留 ${active.limit || 0} 个临时邮箱`;
}

function quotaBlockReason() {
  if (!state.quota) return null;
  const daily = state.quota.daily || {};
  const active = state.quota.active || {};
  if (daily.limit === 0) return { short: '今日暂停生成', long: '本站今天暂停生成新邮箱' };
  if (active.limit === 0) return { short: '暂不接受新邮箱', long: '本站暂时不接受新的邮箱' };
  if (daily.remaining <= 0) {
    return { short: '今日额度已用完', long: `今天的 ${daily.limit} 个邮箱额度已经用完了，明天再来吧` };
  }
  if (active.remaining <= 0) {
    return { short: '同时保留已达上限', long: `最多同时保留 ${active.limit} 个临时邮箱，请等旧邮箱到期后再来` };
  }
  return null;
}

function updateCreateAvailability() {
  if (!els.createBtn) return;
  const reason = quotaBlockReason();
  const busy = state.busy;
  els.createBtn.disabled = busy || Boolean(reason);
  els.createLabel.textContent = busy ? '正在生成…' : reason ? reason.short : '生成临时邮箱';
  els.createBtn.title = reason ? reason.long : '';
  const dailyBlocked = Boolean(state.quota) && (state.quota.daily?.limit === 0 || state.quota.daily?.remaining <= 0);
  if (els.swapBtn) {
    els.swapBtn.disabled = busy || dailyBlocked;
    els.swapBtn.title = dailyBlocked ? '今天的额度已经用完，换新邮箱需要新的额度' : '';
  }
  if (els.destroyBtn) els.destroyBtn.disabled = busy;
}

function setBusy(busy) {
  state.busy = busy;
  updateCreateAvailability();
}

function showCreateError(message) {
  els.createError.textContent = message;
  els.createError.hidden = false;
}

function clearCreateError() {
  if (!els.createError) return;
  els.createError.hidden = true;
  els.createError.textContent = '';
}

function renderMessages() {
  if (!els.mailList) return;
  const messages = state.messages;
  const unread = Math.max(0, Number(state.counts.unread) || 0);

  if (unread > 0) {
    els.unreadBadge.hidden = false;
    els.unreadBadge.textContent = unread > 99 ? '99+' : String(unread);
  } else {
    els.unreadBadge.hidden = true;
    els.unreadBadge.textContent = '';
  }
  document.title = unread > 0 ? `(${unread > 99 ? '99+' : unread}) 简邮 · 临时邮箱` : TITLE;

  if (state.view !== 'detail') {
    els.listView.hidden = false;
    els.detailView.hidden = true;
  }

  els.inboxLoading.hidden = true;
  const fragment = document.createDocumentFragment();
  for (const message of messages) {
    const item = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `mail-item ${message.isRead ? 'is-read' : 'is-unread'}`;
    button.addEventListener('click', () => openMessage(message.id));

    const dot = document.createElement('span');
    dot.className = 'mail-dot';
    dot.setAttribute('aria-hidden', 'true');

    const content = document.createElement('span');
    content.className = 'mail-content';

    const top = document.createElement('span');
    top.className = 'mail-top';
    const from = document.createElement('span');
    from.className = 'mail-from';
    const fromName = message.from?.name || '';
    const fromAddress = message.from?.address || '';
    from.textContent = fromName || fromAddress || '未知发件人';
    if (fromName && fromAddress) from.title = `${fromName} <${fromAddress}>`;
    const time = document.createElement('span');
    time.className = 'mail-time';
    time.textContent = formatListTime(message.receivedAt);
    time.title = formatDateTime(message.receivedAt);
    top.append(from, time);

    const subject = document.createElement('span');
    subject.className = 'mail-subject';
    subject.textContent = message.subject || '(无主题)';
    if (message.attachmentCount > 0) {
      const attach = document.createElement('span');
      attach.className = 'mail-attach';
      attach.innerHTML = PAPERCLIP;
      attach.append(document.createTextNode(String(message.attachmentCount)));
      attach.title = `${message.attachmentCount} 个附件`;
      subject.append(attach);
    }

    const preview = document.createElement('span');
    preview.className = 'mail-preview';
    preview.textContent = message.preview || (message.hasHtml ? '（HTML 邮件）' : '（无正文预览）');

    content.append(top, subject, preview);
    button.append(dot, content);
    item.append(button);
    fragment.append(item);
  }
  els.mailList.replaceChildren(fragment);
  els.emptyState.hidden = messages.length > 0;
  els.mailList.hidden = messages.length === 0;
}

function showDetailLoading(summary) {
  state.view = 'detail';
  els.listView.hidden = true;
  els.detailView.hidden = false;
  els.detailSubject.textContent = summary?.subject || '(无主题)';
  els.detailFrom.textContent = summary?.from?.name
    ? `${summary.from.name} <${summary.from.address}>`
    : summary?.from?.address || '—';
  els.detailTo.textContent = state.mailbox?.address || '—';
  els.detailDate.textContent = formatDateTime(summary?.receivedAt);
  els.formatToggle.hidden = true;
  els.attachments.hidden = true;
  els.blockedNote.hidden = true;
  els.mailFrame.hidden = true;
  els.mailFrame.srcdoc = '';
  els.mailText.hidden = false;
  els.mailText.textContent = '正在打开邮件…';
}

async function openMessage(id) {
  if (!state.mailbox || state.mailbox.expired) return;
  const summary = state.messages.find((message) => message.id === id);
  state.activeId = id;
  state.detail = null;
  state.format = 'html';
  showDetailLoading(summary);

  try {
    const data = await api(`/api/inbox/messages/${encodeURIComponent(id)}`);
    if (state.activeId !== id) return;
    state.detail = data.message;
    if (summary && !summary.isRead) {
      summary.isRead = true;
      state.counts.unread = Math.max(0, (Number(state.counts.unread) || 0) - 1);
    }
    renderMessages();
    renderDetail();
  } catch (error) {
    if (state.activeId !== id) return;
    closeDetail();
    handleInboxError(error, '邮件打开失败');
  }
}

function renderDetail() {
  const message = state.detail;
  if (!message) return;
  state.view = 'detail';
  els.listView.hidden = true;
  els.detailView.hidden = false;

  els.detailSubject.textContent = message.subject || '(无主题)';
  const from = message.from?.name
    ? `${message.from.name} <${message.from.address}>`
    : message.from?.address || '—';
  els.detailFrom.textContent = from;
  els.detailTo.textContent = message.to || state.mailbox?.address || '—';
  els.detailDate.textContent = formatDateTime(message.receivedAt);

  const hasHtml = Boolean(message.html && message.html.trim());
  if (!hasHtml) state.format = 'text';
  els.formatToggle.hidden = !hasHtml;
  syncFormatButtons();
  renderDetailBody();
  renderAttachments(message.attachments || []);
}

function renderDetailBody() {
  const message = state.detail;
  if (!message) return;
  const hasHtml = Boolean(message.html && message.html.trim());
  if (state.format === 'html' && hasHtml) {
    let sanitized;
    try {
      sanitized = sanitizeEmailHtml(message.html);
    } catch (error) {
      console.error('sanitize failed', error);
      sanitized = null;
    }
    if (sanitized) {
      els.mailText.hidden = true;
      els.mailFrame.hidden = false;
      els.mailFrame.style.height = '180px';
      els.mailFrame.onload = () => {
        measureFrame();
        window.setTimeout(measureFrame, 120);
      };
      els.mailFrame.srcdoc = sanitized.html;
      els.blockedNote.hidden = sanitized.blockedImages === 0;
      syncFormatButtons();
      return;
    }
  }
  state.format = 'text';
  els.mailFrame.onload = null;
  els.mailFrame.hidden = true;
  els.mailFrame.srcdoc = '';
  els.mailText.hidden = false;
  els.mailText.textContent = message.text?.trim() ? message.text : htmlToText(message.html) || '（这封邮件没有可显示的正文）';
  els.blockedNote.hidden = true;
  syncFormatButtons();
}

function syncFormatButtons() {
  if (!els.formatToggle) return;
  for (const button of els.formatToggle.querySelectorAll('[data-format]')) {
    button.setAttribute('aria-pressed', String(button.dataset.format === state.format));
  }
}

function renderAttachments(attachments) {
  if (!els.attachments || !els.attachmentsList) return;
  if (!Array.isArray(attachments) || !attachments.length) {
    els.attachments.hidden = true;
    els.attachmentsList.replaceChildren();
    return;
  }
  const fragment = document.createDocumentFragment();
  for (const attachment of attachments) {
    const item = document.createElement('li');
    const name = document.createElement('span');
    name.className = 'file-name';
    name.textContent = attachment.filename || '未命名附件';
    const size = document.createElement('span');
    size.className = 'file-size';
    size.textContent = formatBytes(attachment.size);
    if (attachment.mimeType) item.title = attachment.mimeType;
    item.append(name, size);
    fragment.append(item);
  }
  els.attachmentsList.replaceChildren(fragment);
  els.attachments.hidden = false;
}

function closeDetail() {
  state.view = 'list';
  state.activeId = null;
  state.detail = null;
  els.detailView.hidden = true;
  els.listView.hidden = false;
  els.mailFrame.onload = null;
  els.mailFrame.srcdoc = '';
  els.mailFrame.hidden = true;
  els.mailText.hidden = true;
  els.formatToggle.hidden = true;
  els.attachments.hidden = true;
  els.blockedNote.hidden = true;
}

function measureFrame() {
  const frame = els.mailFrame;
  if (!frame || frame.hidden) return;
  try {
    const doc = frame.contentDocument;
    if (!doc) return;
    const height = doc.documentElement?.scrollHeight || doc.body?.scrollHeight || 0;
    frame.style.height = `${Math.max(160, Math.min(2400, height + 4))}px`;
  } catch {
    // Cross-origin documents cannot be measured; srcdoc documents are same-origin by design.
  }
}

async function refreshInbox({ manual = false, initial = false } = {}) {
  if (!state.mailbox || state.mailbox.expired || state.refreshing) return;
  state.refreshing = true;
  if (manual) els.refreshBtn.classList.add('is-spinning');
  if (initial && state.messages.length === 0) {
    els.inboxLoading.hidden = false;
    els.emptyState.hidden = true;
  }

  try {
    const data = await api('/api/inbox');
    if (!state.mailbox || state.mailbox.expired) return;
    state.mailbox.expiresAt = data.mailbox?.expiresAt || state.mailbox.expiresAt;
    state.messages = Array.isArray(data.messages) ? data.messages : [];
    state.counts = data.counts || { total: 0, unread: 0 };
    if (data.quota) state.quota = data.quota;
    if (data.refreshSeconds && data.refreshSeconds !== state.config.refreshSeconds) {
      state.config.refreshSeconds = data.refreshSeconds;
      if (els.liveLabel) els.liveLabel.textContent = `${data.refreshSeconds} 秒自动刷新`;
      startPolling();
    }
    setLive(true);
    renderMessages();
    renderQuota();
    updateTtl();
    if (initial && state.messages.length === 0) {
      els.inboxLoading.hidden = true;
    }
  } catch (error) {
    handleInboxError(error, manual ? '刷新失败' : '');
  } finally {
    state.refreshing = false;
    els.inboxLoading.hidden = true;
    if (manual) els.refreshBtn.classList.remove('is-spinning');
  }
}

function handleInboxError(error, prefix) {
  if (error.status === 401) {
    forgetMailbox('这个邮箱已经被销毁，或者访问密钥失效了');
    return;
  }
  if (error.status === 410) {
    markExpired();
    return;
  }
  setLive(false);
  if (prefix) showToast(`${prefix}：${error.message || '请稍后再试'}`);
}

function startPolling() {
  stopPolling();
  if (!state.mailbox || state.mailbox.expired) return;
  const seconds = Math.max(5, Number(state.config.refreshSeconds) || 10);
  state.pollTimer = window.setInterval(() => {
    if (!document.hidden) refreshInbox();
  }, seconds * 1000);
}

function stopPolling() {
  if (state.pollTimer) {
    window.clearInterval(state.pollTimer);
    state.pollTimer = 0;
  }
}

function updateTtl() {
  if (!els.ttl) return;
  const mailbox = state.mailbox;
  if (!mailbox) {
    els.ttl.hidden = true;
    return;
  }
  els.ttl.hidden = false;
  if (mailbox.expired) {
    els.ttl.textContent = '已过期';
    els.ttl.classList.remove('is-urgent');
    return;
  }
  const left = mailbox.expiresAt - Date.now();
  if (left <= 0) {
    markExpired();
    return;
  }
  els.ttl.textContent = formatRemaining(left);
  els.ttl.classList.toggle('is-urgent', left < 3600000);
  els.ttl.title = `到期时间 ${formatDateTime(mailbox.expiresAt)}`;
}

function formatRemaining(ms) {
  const minutes = Math.floor(ms / 60000);
  if (minutes >= 60) return `${Math.floor(minutes / 60)} 小时后销毁`;
  if (minutes >= 1) return `${minutes} 分钟后销毁`;
  return `${Math.max(1, Math.floor(ms / 1000))} 秒后销毁`;
}

function setLive(ok) {
  if (!els.live) return;
  els.live.classList.toggle('is-offline', !ok);
  els.liveLabel.textContent = ok
    ? `${state.config.refreshSeconds} 秒自动刷新`
    : '连接中断，正在重试';
}

function markExpired() {
  if (!state.mailbox || state.mailbox.expired) return;
  state.mailbox.expired = true;
  stopPolling();
  localStorage.removeItem(STORAGE_KEY);
  closeDetail();
  state.messages = [];
  state.counts = { total: 0, unread: 0 };
  renderMailbox();
  renderMessages();
  showToast('这个临时邮箱已经过期了');
  loadQuota().catch(() => {});
}

function forgetMailbox(message) {
  stopPolling();
  localStorage.removeItem(STORAGE_KEY);
  state.mailbox = null;
  state.messages = [];
  state.counts = { total: 0, unread: 0 };
  state.quota = null;
  closeDetail();
  renderMailbox();
  renderMessages();
  renderQuota();
  showToast(message || '这个邮箱已经失效了');
  loadQuota().catch(() => {});
}

function readPrefixInput() {
  const value = els.prefixInput ? els.prefixInput.value.trim().toLowerCase() : '';
  if (!value) return '';
  if (value.length < 3 || value.length > 32) {
    throw new Error('前缀需要 3–32 个字符');
  }
  if (!/^[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$/.test(value)) {
    throw new Error('前缀只能使用小写字母、数字、点、下划线或连字符，且首尾必须是字母或数字');
  }
  if (value.includes('..')) {
    throw new Error('前缀里不能有连续的点');
  }
  return value;
}

function randomPrefix() {
  const first = 'abcdefghijklmnopqrstuvwxyz';
  const rest = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let value = first[Math.floor(Math.random() * first.length)];
  const length = 8 + Math.floor(Math.random() * 4);
  while (value.length < length) {
    value += rest[Math.floor(Math.random() * rest.length)];
  }
  return value;
}

async function createMailbox() {
  if (state.busy) return;
  clearCreateError();

  let prefix = '';
  try {
    prefix = readPrefixInput();
  } catch (error) {
    showCreateError(error.message);
    if (els.prefixInput) {
      els.prefixInput.focus();
      els.prefixInput.select();
    }
    return;
  }

  if (state.config.turnstileSiteKey) {
    if (!state.turnstileToken) {
      showCreateError('请先完成人机验证，再生成邮箱');
      return;
    }
  }

  setBusy(true);
  try {
    const payload = {};
    if (state.config.turnstileSiteKey) payload.turnstileToken = state.turnstileToken;
    if (prefix) payload.prefix = prefix;
    const data = await api('/api/inboxes', { method: 'POST', body: payload });
    state.mailbox = {
      address: data.mailbox.address,
      key: data.key,
      createdAt: data.mailbox.createdAt,
      expiresAt: data.mailbox.expiresAt,
      expired: false
    };
    state.messages = [];
    state.counts = { total: 0, unread: 0 };
    state.quota = data.quota || state.quota;
    if (els.prefixInput) els.prefixInput.value = '';
    closeDetail();
    saveMailbox();
    renderMailbox();
    renderMessages();
    renderQuota();
    startPolling();
    showToast('临时邮箱已生成');
    resetTurnstile();
    await refreshInbox({ initial: true });
  } catch (error) {
    showCreateError(error.message || '生成失败，请稍后再试');
    if (error.status === 429) await loadQuota();
    if (error.status === 409 || error.status === 400) {
      if (els.prefixInput) {
        els.prefixInput.focus();
        if (error.status === 409) els.prefixInput.select();
      }
    }
    resetTurnstile();
  } finally {
    setBusy(false);
  }
}

async function swapMailbox() {
  if (state.busy) return;
  if (state.quota && (state.quota.daily?.limit === 0 || state.quota.daily?.remaining <= 0)) {
    showToast('今天的额度已经用完，不能再换新邮箱');
    return;
  }
  const confirmed = await askConfirm({
    title: '换一个临时邮箱？',
    description: '当前地址和里面的邮件会立即销毁，不能恢复。新邮箱会重新计算有效期和额度。',
    okLabel: '销毁并换新'
  });
  if (!confirmed) return;

  setBusy(true);
  try {
    if (state.mailbox && !state.mailbox.expired) {
      try {
        await api('/api/inbox', { method: 'DELETE' });
      } catch (error) {
        if (error.status !== 401 && error.status !== 410) throw error;
      }
    }
    stopPolling();
    localStorage.removeItem(STORAGE_KEY);
    state.mailbox = null;
    state.messages = [];
    state.counts = { total: 0, unread: 0 };
    closeDetail();
    renderMailbox();
    renderMessages();
    await loadQuota();
    setBusy(false);
    if (state.config.turnstileSiteKey) {
      showToast('旧邮箱已销毁，完成验证后再生成新邮箱');
      els.createBtn.focus();
    } else {
      await createMailbox();
    }
  } catch (error) {
    showToast(error.message || '换邮箱失败，请稍后再试');
  } finally {
    setBusy(false);
  }
}

async function destroyMailbox() {
  if (state.busy) return;
  const confirmed = await askConfirm({
    title: '销毁这个临时邮箱？',
    description: '地址和收到的邮件会立即删除，不能恢复。这个操作不会退还原来的生成额度。',
    okLabel: '确认销毁'
  });
  if (!confirmed) return;

  setBusy(true);
  try {
    try {
      await api('/api/inbox', { method: 'DELETE' });
    } catch (error) {
      if (error.status !== 401 && error.status !== 410) throw error;
    }
    stopPolling();
    localStorage.removeItem(STORAGE_KEY);
    state.mailbox = null;
    state.messages = [];
    state.counts = { total: 0, unread: 0 };
    closeDetail();
    renderMailbox();
    renderMessages();
    await loadQuota();
    showToast('邮箱已销毁');
  } catch (error) {
    showToast(`销毁失败：${error.message || '请稍后再试'}`);
  } finally {
    setBusy(false);
  }
}

async function copyAddress() {
  if (!state.mailbox || state.mailbox.expired) return;
  const address = state.mailbox.address;
  try {
    await copyText(address);
    showToast('邮箱地址已复制');
  } catch {
    showToast('复制失败，请手动选择地址');
  }
}

async function copyText(text) {
  if (navigator.clipboard && window.isSecureContext) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const field = document.createElement('textarea');
  field.value = text;
  field.setAttribute('readonly', '');
  field.style.position = 'fixed';
  field.style.left = '-9999px';
  document.body.append(field);
  field.select();
  const ok = document.execCommand('copy');
  field.remove();
  if (!ok) throw new Error('copy failed');
}

function askConfirm({ title, description, okLabel = '确定' }) {
  return new Promise((resolve) => {
    const dialog = els.confirmDialog;
    if (!dialog || typeof dialog.showModal !== 'function') {
      resolve(window.confirm(description));
      return;
    }
    els.confirmTitle.textContent = title;
    els.confirmDesc.textContent = description;
    els.confirmOk.textContent = okLabel;
    dialog.returnValue = '';
    const onClose = () => {
      dialog.removeEventListener('close', onClose);
      resolve(dialog.returnValue === 'confirm');
    };
    dialog.addEventListener('close', onClose);
    dialog.showModal();
  });
}

function showToast(message) {
  if (!els.toast) return;
  els.toast.textContent = message;
  els.toast.hidden = false;
  window.clearTimeout(state.toastTimer);
  state.toastTimer = window.setTimeout(() => {
    els.toast.hidden = true;
  }, 2600);
}

function ensureTurnstile() {
  const siteKey = state.config.turnstileSiteKey;
  if (!siteKey) {
    if (els.turnstileSlot) els.turnstileSlot.hidden = true;
    return;
  }
  if (state.mailbox && !state.mailbox.expired) {
    els.turnstileSlot.hidden = true;
    return;
  }
  els.turnstileSlot.hidden = false;
  if (state.turnstileWidget !== null) return;
  if (state.turnstileLoading) return;
  if (window.turnstile?.render) {
    renderTurnstileWidget(siteKey);
    return;
  }

  state.turnstileLoading = true;
  let script = document.querySelector('script[data-turnstile]');
  if (!script) {
    script = document.createElement('script');
    script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    script.async = true;
    script.defer = true;
    script.dataset.turnstile = 'true';
    script.addEventListener('load', () => {
      state.turnstileLoading = false;
      if (window.turnstile?.render) renderTurnstileWidget(siteKey);
      else showCreateError('人机验证加载失败，请刷新重试');
    });
    script.addEventListener('error', () => {
      state.turnstileLoading = false;
      showCreateError('人机验证加载失败，请检查网络后刷新重试');
    });
    document.head.append(script);
  }
}

function renderTurnstileWidget(siteKey) {
  if (state.turnstileWidget !== null) return;
  try {
    state.turnstileWidget = window.turnstile.render(els.turnstileSlot, {
      sitekey: siteKey,
      action: 'mailbox',
      theme: 'auto',
      language: 'zh-CN',
      callback: (token) => {
        state.turnstileToken = token;
        clearCreateError();
      },
      'expired-callback': () => {
        state.turnstileToken = '';
      },
      'timeout-callback': () => {
        state.turnstileToken = '';
      },
      'error-callback': () => {
        state.turnstileToken = '';
        showCreateError('人机验证没有通过，请刷新后重试');
      }
    });
  } catch (error) {
    console.error('turnstile render failed', error);
    showCreateError('人机验证加载失败，请刷新重试');
  }
}

function resetTurnstile() {
  state.turnstileToken = '';
  if (state.turnstileWidget !== null && window.turnstile?.reset) {
    try {
      window.turnstile.reset(state.turnstileWidget);
    } catch {
      // Widget may already be gone; a fresh render is attempted next time.
      state.turnstileWidget = null;
    }
  }
}

const BASE_CSS = `
html, body { margin: 0; padding: 0; background: #ffffff; }
body {
  padding: 18px;
  color: #18181b;
  font: 14px/1.65 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, "Noto Sans SC", sans-serif;
  overflow-wrap: anywhere;
}
a { color: #18181b; text-decoration: underline; text-underline-offset: 2px; }
img { max-width: 100%; height: auto; border: 0; }
table { max-width: 100% !important; }
pre { white-space: pre-wrap; word-break: break-word; }
blockquote { margin-left: 0; padding-left: 14px; border-left: 2px solid #e4e4e7; color: #52525b; }
`;

function sanitizeEmailHtml(raw) {
  const doc = new DOMParser().parseFromString(String(raw || ''), 'text/html');
  let blockedImages = 0;

  doc.querySelectorAll('script, iframe, frame, frameset, object, embed, applet, form, input, button, textarea, select, option, link, meta, base, svg, math, video, audio, source, track, canvas, template, noscript, dialog').forEach((node) => node.remove());

  const styles = [];
  doc.querySelectorAll('style').forEach((style) => {
    const cleaned = sanitizeCss(style.textContent || '');
    if (cleaned.trim()) styles.push(cleaned);
    style.remove();
  });

  const elements = [doc.documentElement, ...doc.querySelectorAll('*')];
  for (const element of elements) {
    if (!element.attributes) continue;
    const tag = element.tagName.toLowerCase();
    for (const attribute of [...element.attributes]) {
      const name = attribute.name.toLowerCase();
      const value = attribute.value || '';
      if (name.startsWith('on') || name === 'srcdoc' || name === 'formaction' || name === 'xlink:href' || name === 'ping' || name === 'poster' || name === 'autofocus') {
        element.removeAttribute(attribute.name);
        continue;
      }
      if (name === 'href') {
        if (tag !== 'a') {
          element.removeAttribute(attribute.name);
          continue;
        }
        const href = value.trim();
        if (/^https?:\/\//i.test(href) || /^mailto:/i.test(href) || href.startsWith('#')) {
          element.setAttribute('target', '_blank');
          element.setAttribute('rel', 'noopener noreferrer');
        } else {
          element.removeAttribute(attribute.name);
        }
        continue;
      }
      if (name === 'src') {
        const src = value.trim();
        if (/^data:image\/(?:png|jpe?g|gif|webp);base64,/i.test(src)) continue;
        if (/^(https?:)?\/\//i.test(src)) blockedImages += 1;
        if (tag === 'img') {
          element.remove();
          continue;
        }
        element.removeAttribute(attribute.name);
        element.removeAttribute('srcset');
        continue;
      }
      if (name === 'srcset' || name === 'background') {
        element.removeAttribute(attribute.name);
        continue;
      }
      if (name === 'style') {
        const cleaned = sanitizeCss(value);
        if (cleaned.trim()) element.setAttribute('style', cleaned);
        else element.removeAttribute(attribute.name);
      }
    }
  }

  if (!doc.body) doc.documentElement.append(doc.createElement('body'));
  const head = doc.head || doc.createElement('head');
  head.replaceChildren();
  const charset = doc.createElement('meta');
  charset.setAttribute('charset', 'utf-8');
  const csp = doc.createElement('meta');
  csp.setAttribute('http-equiv', 'Content-Security-Policy');
  csp.setAttribute('content', "default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-src 'none'");
  const referrer = doc.createElement('meta');
  referrer.setAttribute('name', 'referrer');
  referrer.setAttribute('content', 'no-referrer');
  const title = doc.createElement('title');
  title.textContent = '邮件内容';
  const style = doc.createElement('style');
  style.textContent = BASE_CSS + '\n' + styles.join('\n');
  head.append(charset, csp, referrer, title, style);

  return {
    html: '<!doctype html>' + doc.documentElement.outerHTML,
    blockedImages
  };
}

function sanitizeCss(css) {
  return String(css || '')
    .replace(/@import[\s\S]*?;/gi, '')
    .replace(/expression\s*\(/gi, 'blocked(')
    .replace(/url\s*\([^)]*\)/gi, 'none')
    .replace(/behavior\s*:[^;}]*/gi, '')
    .replace(/-moz-binding\s*:[^;}]*/gi, '')
    .slice(0, 60000);
}

function htmlToText(html) {
  if (!html) return '';
  try {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    return (doc.body?.textContent || '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  } catch {
    return '';
  }
}

function timezone() {
  return state.config.timezone || 'Asia/Shanghai';
}

function dateKey(ms) {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone(),
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).format(new Date(ms));
  } catch {
    return new Date(ms).toISOString().slice(0, 10);
  }
}

function formatListTime(ms) {
  if (!ms) return '';
  const today = dateKey(Date.now());
  const key = dateKey(ms);
  if (key === today) {
    try {
      return new Intl.DateTimeFormat('zh-CN', {
        timeZone: timezone(),
        hour: '2-digit',
        minute: '2-digit',
        hour12: false
      }).format(new Date(ms));
    } catch {
      return '';
    }
  }
  if (key.slice(0, 4) === today.slice(0, 4)) return key.slice(5);
  return key;
}

function formatDateTime(ms) {
  if (!ms) return '—';
  try {
    return new Intl.DateTimeFormat('zh-CN', {
      timeZone: timezone(),
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    }).format(new Date(ms)).replace(/\//g, '-');
  } catch {
    return new Date(ms).toISOString().replace('T', ' ').slice(0, 16);
  }
}

function formatBytes(bytes) {
  const value = Number(bytes) || 0;
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(value < 10240 ? 1 : 0)} KB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MB`;
}

function bindEvents() {
  if (els.prefixRandom) {
    els.prefixRandom.addEventListener('click', () => {
      if (!els.prefixInput) return;
      els.prefixInput.value = randomPrefix();
      clearCreateError();
      els.prefixInput.focus();
    });
  }
  if (els.prefixInput) {
    els.prefixInput.addEventListener('input', clearCreateError);
    els.prefixInput.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      if (!els.createBtn.disabled) createMailbox();
    });
  }
  els.createBtn.addEventListener('click', () => {
    if (els.createBtn.disabled) return;
    createMailbox();
  });
  els.swapBtn.addEventListener('click', swapMailbox);
  els.destroyBtn.addEventListener('click', destroyMailbox);
  els.copyBtn.addEventListener('click', copyAddress);
  els.refreshBtn.addEventListener('click', () => {
    if (state.refreshing) return;
    refreshInbox({ manual: true });
  });
  els.backBtn.addEventListener('click', () => {
    closeDetail();
    renderMessages();
  });
  els.formatToggle.addEventListener('click', (event) => {
    const button = event.target.closest('[data-format]');
    if (!button) return;
    state.format = button.dataset.format === 'text' ? 'text' : 'html';
    for (const item of els.formatToggle.querySelectorAll('[data-format]')) {
      item.setAttribute('aria-pressed', String(item.dataset.format === state.format));
    }
    renderDetailBody();
  });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && state.mailbox && !state.mailbox.expired) {
      refreshInbox();
      if (!state.pollTimer) startPolling();
    }
  });
  window.addEventListener('online', () => {
    if (state.mailbox && !state.mailbox.expired) refreshInbox();
  });

  state.ttlTimer = window.setInterval(() => {
    if (state.mailbox && !state.mailbox.expired) updateTtl();
  }, 1000);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}
