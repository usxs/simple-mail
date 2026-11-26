import { ApiError, json } from './http.js';
import { readDomains, readLimits, readLinks, readTurnstile } from './config.js';
import { dayKey, getClientIp, randomCode, randomHex, randomToken, sha256Hex } from './util.js';

const MAX_BODY = 8192;
const MIN_KEY_LENGTH = 20;
const MAX_KEY_LENGTH = 200;
const LOCAL_ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789';

export async function handleApi(request, env, url) {
  const segments = url.pathname.split('/').filter(Boolean);
  const method = request.method.toUpperCase();

  if (segments[1] === 'health' && segments.length === 2 && method === 'GET') {
    return json({ ok: true, time: Date.now() });
  }

  if (segments[1] === 'config' && segments.length === 2 && method === 'GET') {
    return getConfig(env);
  }

  if (segments[1] === 'quota' && segments.length === 2 && method === 'GET') {
    const ipHash = await getIpHash(request, env);
    const quota = await getQuota(env, ipHash);
    return json({ ok: true, quota });
  }

  if (segments[1] === 'inboxes' && segments.length === 2 && method === 'POST') {
    const ipHash = await getIpHash(request, env);
    return createInbox(request, env, ipHash);
  }

  if (segments[1] === 'inbox' && segments.length === 2 && method === 'GET') {
    return getInbox(request, env);
  }

  if (segments[1] === 'inbox' && segments.length === 2 && method === 'DELETE') {
    return deleteInbox(request, env);
  }

  if (segments[1] === 'inbox' && segments[2] === 'messages' && segments.length === 4 && method === 'GET') {
    return getMessage(request, env, segments[3]);
  }

  throw new ApiError(404, '接口不存在');
}

function getConfig(env) {
  const limits = readLimits(env);
  const turnstile = readTurnstile(env);
  return json({
    ok: true,
    brand: '简邮',
    timezone: env.TIMEZONE || 'Asia/Shanghai',
    refreshSeconds: limits.refreshSeconds,
    ttlHours: limits.ttlHours,
    limits: {
      daily: limits.daily,
      active: limits.active
    },
    domains: readDomains(env),
    turnstileSiteKey: turnstile.siteKey || null,
    links: readLinks(env)
  });
}

async function getIpHash(request, env) {
  const salt = String(env.IP_SALT || '').trim();
  if (!salt) {
    throw new ApiError(500, '服务配置不完整，请联系管理员');
  }
  return sha256Hex(salt + '|' + getClientIp(request));
}

async function readBody(request) {
  let text;
  try {
    text = await request.text();
  } catch {
    throw new ApiError(400, '读取请求内容失败');
  }
  if (!text.trim()) return {};
  if (text.length > MAX_BODY) throw new ApiError(413, '请求内容过大');

  const contentType = request.headers.get('Content-Type') || '';
  if (!contentType.toLowerCase().includes('application/json')) {
    throw new ApiError(415, '请求格式应为 application/json');
  }

  let body;
  try {
    body = JSON.parse(text);
  } catch {
    throw new ApiError(400, '请求内容不是合法 JSON');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new ApiError(400, '请求内容格式不正确');
  }
  return body;
}

async function verifyTurnstile(request, env, token) {
  const turnstile = readTurnstile(env);
  if (!turnstile.enabled) return;

  if (!token) throw new ApiError(400, '请先完成人机验证');

  const form = new FormData();
  form.append('secret', turnstile.secret);
  form.append('response', String(token));
  const ip = getClientIp(request);
  if (ip && ip !== '0.0.0.0') form.append('remoteip', ip);

  let response;
  try {
    response = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      body: form,
      signal: AbortSignal.timeout(5000)
    });
  } catch {
    throw new ApiError(503, '人机验证暂时不可用，请稍后再试');
  }
  if (!response.ok) throw new ApiError(503, '人机验证暂时不可用，请稍后再试');

  const result = await response.json().catch(() => null);
  if (!result || !result.success) {
    throw new ApiError(400, '人机验证未通过，请刷新后重试');
  }
  // Cloudflare 的公开测试密钥不会返回 action；仅测试模式放行，生产密钥不会出现该标记。
  const testToken = Boolean(result.metadata && result.metadata.result_with_testing_key);
  if (!testToken && result.action !== 'mailbox') {
    throw new ApiError(400, '人机验证无效，请刷新后重试');
  }
}

function quotaPayload(dailyUsed, activeUsed, limits) {
  return {
    daily: {
      used: dailyUsed,
      limit: limits.daily,
      remaining: Math.max(0, limits.daily - dailyUsed)
    },
    active: {
      used: activeUsed,
      limit: limits.active,
      remaining: Math.max(0, limits.active - activeUsed)
    }
  };
}

async function getQuota(env, ipHash) {
  const limits = readLimits(env);
  const day = dayKey(env.TIMEZONE || 'Asia/Shanghai');
  const now = Date.now();
  const [dailyRow, activeRow] = await Promise.all([
    env.DB.prepare('SELECT count FROM mail_quota WHERE ip_hash = ?1 AND day = ?2')
      .bind(ipHash, day)
      .first(),
    env.DB.prepare('SELECT COUNT(*) AS n FROM mailboxes WHERE ip_hash = ?1 AND expires_at > ?2')
      .bind(ipHash, now)
      .first()
  ]);
  return quotaPayload(dailyRow?.count || 0, activeRow?.n || 0, limits);
}

async function refundQuota(env, ipHash, day) {
  try {
    await env.DB.prepare(
      'UPDATE mail_quota SET count = CASE WHEN count > 0 THEN count - 1 ELSE 0 END WHERE ip_hash = ?1 AND day = ?2'
    )
      .bind(ipHash, day)
      .run();
  } catch (error) {
    console.error('quota refund failed', error);
  }
}

function isUniqueViolation(error) {
  return /UNIQUE constraint failed/i.test(String(error?.message || error));
}

function newAddress(domains) {
  const local = randomCode(1, 'abcdefghijkmnpqrstuvwxyz') + randomCode(9, LOCAL_ALPHABET);
  const domain = domains[Math.floor(Math.random() * domains.length)];
  return { local, domain, address: local + '@' + domain };
}

const RESERVED_PREFIXES = new Set([
  'admin', 'administrator', 'postmaster', 'hostmaster', 'webmaster',
  'abuse', 'security', 'noreply', 'no-reply', 'mailer-daemon', 'root',
  'support', 'billing', 'privacy', 'dmarc', 'spf'
]);

function normalizePrefix(value) {
  if (value === undefined || value === null || value === '') return '';
  if (typeof value !== 'string') throw new ApiError(400, '前缀格式不正确');
  const prefix = value.trim().toLowerCase();
  if (!prefix) return '';
  if (prefix.length < 3 || prefix.length > 32) {
    throw new ApiError(400, '前缀需要 3–32 个字符');
  }
  if (!/^[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$/.test(prefix)) {
    throw new ApiError(400, '前缀只能使用小写字母、数字、点、下划线或连字符，且首尾必须是字母或数字');
  }
  if (prefix.includes('..')) {
    throw new ApiError(400, '前缀里不能有连续的点');
  }
  if (RESERVED_PREFIXES.has(prefix)) {
    throw new ApiError(400, '这个前缀被系统保留了，换一个试试');
  }
  return prefix;
}

async function removeExpiredAddress(env, address, now) {
  const row = await env.DB.prepare(
    'SELECT id FROM mailboxes WHERE address = ?1 AND expires_at <= ?2'
  )
    .bind(address, now)
    .first();
  if (!row) return false;
  await env.DB.batch([
    env.DB.prepare('DELETE FROM messages WHERE mailbox_id = ?1').bind(row.id),
    env.DB.prepare('DELETE FROM mailboxes WHERE id = ?1').bind(row.id)
  ]);
  return true;
}

async function createInbox(request, env, ipHash) {
  const body = await readBody(request);
  await verifyTurnstile(request, env, body.turnstileToken);
  const requestedPrefix = normalizePrefix(body.prefix);

  const domains = readDomains(env);
  if (!domains.length) {
    throw new ApiError(503, '站点还没有配置收信域名，暂时无法生成邮箱');
  }

  const limits = readLimits(env);
  if (limits.daily === 0) throw new ApiError(429, '本站今天暂停生成新邮箱');
  if (limits.active === 0) throw new ApiError(429, '本站暂时不接受新的邮箱');

  const now = Date.now();
  const tz = env.TIMEZONE || 'Asia/Shanghai';
  const day = dayKey(tz, now);

  const activeRow = await env.DB.prepare(
    'SELECT COUNT(*) AS n FROM mailboxes WHERE ip_hash = ?1 AND expires_at > ?2'
  )
    .bind(ipHash, now)
    .first();
  const activeUsed = activeRow?.n || 0;
  if (activeUsed >= limits.active) {
    throw new ApiError(429, `你最多同时保留 ${limits.active} 个临时邮箱，请等旧邮箱到期后再来`);
  }

  const reserved = await env.DB.prepare(
    `INSERT INTO mail_quota (ip_hash, day, count) VALUES (?1, ?2, 1)
     ON CONFLICT(ip_hash, day) DO UPDATE SET count = count + 1
     WHERE count < ?3
     RETURNING count`
  )
    .bind(ipHash, day, limits.daily)
    .first();

  if (!reserved) {
    throw new ApiError(429, `今天的 ${limits.daily} 个邮箱额度已经用完了，明天再来吧`);
  }

  const key = randomToken(24);
  const keyHash = await sha256Hex(key);
  const expiresAt = now + limits.ttlHours * 3600000;
  let inserted = false;
  let address = '';
  let mailboxId = '';

  const candidates = requestedPrefix
    ? domains.map((domain) => {
        const local = requestedPrefix;
        return { local, domain, address: local + '@' + domain };
      })
    : [];
  const maxAttempts = requestedPrefix ? candidates.length : 6;

  try {
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      const generated = requestedPrefix ? candidates[attempt] : newAddress(domains);
      if (requestedPrefix) {
        await removeExpiredAddress(env, generated.address, now);
      }
      address = generated.address;
      mailboxId = randomHex(12);
      try {
        await env.DB.prepare(
          `INSERT INTO mailboxes
            (id, address, local_part, domain, key_hash, ip_hash, created_at, created_day, expires_at)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)`
        )
          .bind(mailboxId, address, generated.local, generated.domain, keyHash, ipHash, now, day, expiresAt)
          .run();
        inserted = true;
        break;
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
      }
    }
  } catch (error) {
    await refundQuota(env, ipHash, day);
    throw error;
  }

  if (!inserted) {
    await refundQuota(env, ipHash, day);
    if (requestedPrefix) {
      throw new ApiError(409, '这个前缀已经被占用了，换一个试试');
    }
    throw new ApiError(503, '生成邮箱失败，请稍后再试');
  }

  return json(
    {
      ok: true,
      mailbox: {
        address,
        createdAt: now,
        expiresAt,
        ttlHours: limits.ttlHours
      },
      key,
      quota: quotaPayload(reserved.count, activeUsed + 1, limits)
    },
    201
  );
}

function readInboxKey(request) {
  const key = (request.headers.get('X-Inbox-Key') || '').trim();
  if (!key) throw new ApiError(401, '缺少收件密钥');
  if (key.length < MIN_KEY_LENGTH || key.length > MAX_KEY_LENGTH) {
    throw new ApiError(401, '收件密钥无效');
  }
  return key;
}

async function requireMailbox(request, env) {
  const key = readInboxKey(request);
  const keyHash = await sha256Hex(key);
  const mailbox = await env.DB.prepare(
    'SELECT id, address, ip_hash, created_at, expires_at FROM mailboxes WHERE key_hash = ?1'
  )
    .bind(keyHash)
    .first();

  if (!mailbox) throw new ApiError(401, '收件密钥无效，邮箱可能已经被销毁');
  if (mailbox.expires_at <= Date.now()) {
    throw new ApiError(410, '这个临时邮箱已经过期了');
  }
  return mailbox;
}

async function getInbox(request, env) {
  const mailbox = await requireMailbox(request, env);
  const limits = readLimits(env);

  const [counts, rows] = await Promise.all([
    env.DB.prepare(
      `SELECT COUNT(*) AS total,
              SUM(CASE WHEN is_read = 0 THEN 1 ELSE 0 END) AS unread
       FROM messages WHERE mailbox_id = ?1`
    )
      .bind(mailbox.id)
      .first(),
    env.DB.prepare(
      `SELECT id, from_name, from_addr, subject, preview, received_at, is_read,
              CASE WHEN html_body IS NOT NULL AND html_body <> '' THEN 1 ELSE 0 END AS has_html,
              attachments
       FROM messages
       WHERE mailbox_id = ?1
       ORDER BY received_at DESC
       LIMIT 100`
    )
      .bind(mailbox.id)
      .all()
  ]);

  const messages = (rows.results || []).map((row) => {
    let attachmentCount = 0;
    try {
      const attachments = JSON.parse(row.attachments || '[]');
      attachmentCount = Array.isArray(attachments) ? attachments.length : 0;
    } catch {
      attachmentCount = 0;
    }
    return {
      id: row.id,
      from: {
        name: row.from_name || '',
        address: row.from_addr || ''
      },
      subject: row.subject || '(无主题)',
      preview: row.preview || '',
      receivedAt: row.received_at,
      isRead: Boolean(row.is_read),
      hasHtml: Boolean(row.has_html),
      attachmentCount
    };
  });

  const quota = await getQuota(env, mailbox.ip_hash);

  return json({
    ok: true,
    mailbox: {
      address: mailbox.address,
      createdAt: mailbox.created_at,
      expiresAt: mailbox.expires_at
    },
    messages,
    counts: {
      total: counts?.total || 0,
      unread: counts?.unread || 0
    },
    quota,
    refreshSeconds: limits.refreshSeconds
  });
}

async function getMessage(request, env, id) {
  const mailbox = await requireMailbox(request, env);
  const row = await env.DB.prepare(
    `SELECT id, from_name, from_addr, to_addr, subject, text_body, html_body,
            attachments, size, is_read, sent_at, received_at
     FROM messages WHERE id = ?1 AND mailbox_id = ?2`
  )
    .bind(id, mailbox.id)
    .first();

  if (!row) throw new ApiError(404, '这封邮件不存在或已经被清理');

  if (!row.is_read) {
    await env.DB.prepare('UPDATE messages SET is_read = 1 WHERE id = ?1 AND mailbox_id = ?2')
      .bind(id, mailbox.id)
      .run();
  }

  let attachments = [];
  try {
    const parsed = JSON.parse(row.attachments || '[]');
    if (Array.isArray(parsed)) attachments = parsed;
  } catch {
    attachments = [];
  }

  return json({
    ok: true,
    message: {
      id: row.id,
      from: {
        name: row.from_name || '',
        address: row.from_addr || ''
      },
      to: row.to_addr || mailbox.address,
      subject: row.subject || '(无主题)',
      html: row.html_body || '',
      text: row.text_body || '',
      attachments,
      size: row.size || 0,
      receivedAt: row.received_at,
      sentAt: row.sent_at,
      isRead: true
    }
  });
}

async function deleteInbox(request, env) {
  const mailbox = await requireMailbox(request, env);
  await env.DB.batch([
    env.DB.prepare('DELETE FROM messages WHERE mailbox_id = ?1').bind(mailbox.id),
    env.DB.prepare('DELETE FROM mailboxes WHERE id = ?1').bind(mailbox.id)
  ]);
  return json({ ok: true });
}
