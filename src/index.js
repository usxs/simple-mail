import { handleApi } from './api.js';
import { handleEmail } from './email.js';
import { ApiError, htmlResponse, json, protect } from './http.js';
import { renderErrorPage } from './pages.js';

const ASSETS = new Set([
  '/style.css',
  '/theme.js',
  '/app.js',
  '/favicon.ico',
  '/favicon.svg',
  '/favicon-32.png',
  '/favicon-192.png',
  '/favicon-512.png',
  '/apple-touch-icon.png',
  '/favicon-dark.svg',
  '/favicon-light.svg',
  '/favicon-32-dark.png',
  '/favicon-192-dark.png',
  '/favicon-512-dark.png',
  '/apple-touch-icon-dark.png',
  '/robots.txt',
  '/manifest.webmanifest'
]);

const CLEANUP_DAYS = 60;

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    try {
      if (url.pathname.startsWith('/api/')) {
        return await handleApi(request, env, url);
      }

      if (request.method !== 'GET' && request.method !== 'HEAD') {
        return htmlResponse(renderErrorPage(404), 404, { noindex: true });
      }

      if (url.pathname === '/' || url.pathname === '/index.html') {
        return await serveIndex(request, env, url);
      }

      if (ASSETS.has(url.pathname)) {
        return protect(await env.ASSETS.fetch(request));
      }

      return htmlResponse(renderErrorPage(404), 404, { noindex: true });
    } catch (error) {
      if (url.pathname.startsWith('/api/')) {
        const status = error instanceof ApiError ? error.status : 500;
        const message = error instanceof ApiError ? error.message : '服务暂时不可用，请稍后再试';
        if (!(error instanceof ApiError)) console.error('api error', error);
        return json({ ok: false, error: message }, status);
      }
      console.error('fetch error', error);
      return htmlResponse(renderErrorPage(500), 500);
    }
  },

  async email(message, env, ctx) {
    await handleEmail(message, env, ctx);
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(cleanup(env));
  }
};

async function serveIndex(request, env, url) {
  const assetUrl = new URL('/index.html', url.origin);
  const assetRequest = new Request(assetUrl, {
    method: request.method === 'HEAD' ? 'HEAD' : 'GET',
    headers: { Accept: 'text/html' }
  });
  const response = await env.ASSETS.fetch(assetRequest);
  if (!response.ok && response.status !== 304) {
    return htmlResponse(renderErrorPage(500), 500);
  }
  const out = protect(response);
  out.headers.set('Cache-Control', 'no-cache, no-store, must-revalidate');
  return out;
}

async function cleanup(env) {
  const now = Date.now();
  const tz = env.TIMEZONE || 'Asia/Shanghai';
  const cutoffDay = dayKeyBefore(tz, now, CLEANUP_DAYS);

  try {
    const removedMessages = await env.DB.prepare(
      'DELETE FROM messages WHERE mailbox_id IN (SELECT id FROM mailboxes WHERE expires_at <= ?1)'
    )
      .bind(now)
      .run();
    const removedMailboxes = await env.DB.prepare('DELETE FROM mailboxes WHERE expires_at <= ?1')
      .bind(now)
      .run();
    const removedQuota = await env.DB.prepare('DELETE FROM mail_quota WHERE day < ?1')
      .bind(cutoffDay)
      .run();
    console.log('cleanup', {
      messages: removedMessages.meta?.changes || 0,
      mailboxes: removedMailboxes.meta?.changes || 0,
      quota: removedQuota.meta?.changes || 0
    });
  } catch (error) {
    console.error('cleanup failed', error);
  }
}

function dayKeyBefore(timeZone, ms, days) {
  try {
    const date = new Date(ms - days * 86400000);
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: timeZone || 'Asia/Shanghai',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).format(date);
  } catch {
    return new Date(ms - days * 86400000).toISOString().slice(0, 10);
  }
}
