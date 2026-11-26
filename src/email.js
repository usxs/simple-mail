import PostalMime from 'postal-mime';
import { readLimits } from './config.js';
import { oneLine, truncate } from './util.js';

const MAX_RAW_BYTES = 8 * 1024 * 1024;
const MAX_HTML_CHARS = 160000;
const MAX_TEXT_CHARS = 100000;
const MAX_SUBJECT_CHARS = 200;
const MAX_PREVIEW_CHARS = 180;
const MAX_ATTACHMENTS = 20;

export async function handleEmail(message, env, ctx) {
  try {
    const recipient = String(message.to || '').trim().toLowerCase();
    if (!recipient) return;

    if (Number(message.rawSize || 0) > MAX_RAW_BYTES) {
      console.warn('email dropped: too large', recipient, message.rawSize);
      return;
    }

    const mailbox = await env.DB.prepare(
      'SELECT id, address, expires_at FROM mailboxes WHERE address = ?1'
    )
      .bind(recipient)
      .first();

    if (!mailbox) return;
    if (mailbox.expires_at <= Date.now()) return;

    const email = await PostalMime.parse(message.raw, {
      attachmentEncoding: 'arraybuffer',
      maxNestingDepth: 64,
      maxHeadersSize: 512 * 1024,
      maxPartCount: 200
    });

    const now = Date.now();
    const subject = oneLine(email.subject || '(无主题)', MAX_SUBJECT_CHARS);
    const text = truncate(normalizeText(email.text || ''), MAX_TEXT_CHARS);
    const html = truncate(String(email.html || ''), MAX_HTML_CHARS);
    const fallbackText = !text && html ? htmlToText(html) : text;
    const preview = oneLine(fallbackText || subject, MAX_PREVIEW_CHARS);
    const from = readFrom(email.from);
    const sentAt = parseDate(email.date, now);
    const attachments = readAttachments(email.attachments);

    await env.DB.prepare(
      `INSERT INTO messages
        (id, mailbox_id, from_name, from_addr, to_addr, subject, preview, text_body,
         html_body, attachments, size, is_read, sent_at, received_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, 0, ?12, ?13)`
    )
      .bind(
        crypto.randomUUID(),
        mailbox.id,
        from.name,
        from.address,
        recipient,
        subject,
        preview,
        truncate(fallbackText, MAX_TEXT_CHARS),
        html,
        JSON.stringify(attachments),
        Number(message.rawSize || 0),
        sentAt,
        now
      )
      .run();

    const limits = readLimits(env);
    await env.DB.prepare(
      `DELETE FROM messages
       WHERE mailbox_id = ?1
         AND id NOT IN (
           SELECT id FROM messages WHERE mailbox_id = ?1
           ORDER BY received_at DESC, id DESC LIMIT ?2
         )`
    )
      .bind(mailbox.id, limits.maxMessages)
      .run();

    if (ctx && typeof ctx.waitUntil === 'function') {
      ctx.waitUntil(Promise.resolve());
    }
  } catch (error) {
    console.error('email ingest failed', error);
  }
}

function readFrom(from) {
  if (!from) return { name: '', address: '' };
  if (Array.isArray(from)) {
    const first = from.find((item) => item && item.address);
    if (first) return { name: oneLine(first.name || '', 80), address: oneLine(first.address, 200) };
    return { name: '', address: '' };
  }
  return {
    name: oneLine(from.name || '', 80),
    address: oneLine(from.address || '', 200)
  };
}

function parseDate(value, fallback) {
  if (!value) return fallback;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : fallback;
}

function readAttachments(list) {
  if (!Array.isArray(list)) return [];
  return list.slice(0, MAX_ATTACHMENTS).map((item, index) => {
    let size = 0;
    if (item && item.content) {
      if (typeof item.content === 'string') size = item.content.length;
      else if (item.content.byteLength) size = item.content.byteLength;
      else if (item.content.length) size = item.content.length;
    }
    return {
      filename: oneLine(item?.filename || `附件-${index + 1}`, 120),
      mimeType: oneLine(item?.mimeType || 'application/octet-stream', 100),
      size,
      related: Boolean(item?.related),
      contentId: item?.contentId ? oneLine(item.contentId, 120) : ''
    };
  });
}

function normalizeText(value) {
  return String(value).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

export function htmlToText(html) {
  return String(html)
    .replace(/<(script|style|head|noscript)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|li|h[1-6]|table|section|article|blockquote)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
