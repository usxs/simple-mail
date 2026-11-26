import { intEnv, safeHttpUrl } from './util.js';

export function readLimits(env) {
  return {
    daily: intEnv(env.DAILY_MAILBOX_LIMIT, 3, 0, 1000),
    active: intEnv(env.ACTIVE_MAILBOX_LIMIT, 3, 0, 1000),
    ttlHours: intEnv(env.MAILBOX_TTL_HOURS, 24, 1, 168),
    refreshSeconds: intEnv(env.REFRESH_SECONDS, 10, 5, 60),
    maxMessages: intEnv(env.MAX_MESSAGES_PER_MAILBOX, 100, 1, 500)
  };
}

function normalizeDomain(value) {
  let host = String(value || '').trim().toLowerCase().replace(/^@/, '');
  if (!host) return '';
  try {
    if (host.includes('://')) host = new URL(host).hostname;
  } catch {
    return '';
  }
  host = host.replace(/\/.*$/, '').replace(/:\d+$/, '').replace(/\.$/, '');
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(host)) {
    return '';
  }
  return host;
}

export function readDomains(env) {
  const values = String(env.MAIL_DOMAINS || '')
    .split(/[,\s]+/)
    .map(normalizeDomain)
    .filter(Boolean);
  return [...new Set(values)];
}

export function readLinks(env) {
  return {
    sibling: safeHttpUrl(env.SIBLING_URL),
    blog: safeHttpUrl(env.BLOG_URL),
    repo: safeHttpUrl(env.REPO_URL)
  };
}

export function readTurnstile(env) {
  const siteKey = String(env.TURNSTILE_SITE_KEY || '').trim();
  const secret = String(env.TURNSTILE_SECRET || '').trim();
  return {
    siteKey: siteKey && secret ? siteKey : '',
    secret,
    enabled: Boolean(siteKey && secret)
  };
}
