-- 临时邮箱
CREATE TABLE IF NOT EXISTS mailboxes (
  id TEXT PRIMARY KEY,
  address TEXT NOT NULL UNIQUE,
  local_part TEXT NOT NULL,
  domain TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  ip_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  created_day TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_mailboxes_ip_expires ON mailboxes (ip_hash, expires_at);
CREATE INDEX IF NOT EXISTS idx_mailboxes_expires ON mailboxes (expires_at);
CREATE INDEX IF NOT EXISTS idx_mailboxes_day ON mailboxes (created_day);

-- 收到的邮件。只保存正文文本 / HTML 与附件元信息，不保存附件本体
CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  mailbox_id TEXT NOT NULL,
  from_name TEXT,
  from_addr TEXT,
  to_addr TEXT,
  subject TEXT,
  preview TEXT,
  text_body TEXT,
  html_body TEXT,
  attachments TEXT,
  size INTEGER NOT NULL DEFAULT 0,
  is_read INTEGER NOT NULL DEFAULT 0,
  sent_at INTEGER,
  received_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_messages_mailbox_received ON messages (mailbox_id, received_at DESC);

-- 每个 IP 哈希每天的创建额度
CREATE TABLE IF NOT EXISTS mail_quota (
  ip_hash TEXT NOT NULL,
  day TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (ip_hash, day)
);

CREATE INDEX IF NOT EXISTS idx_mail_quota_day ON mail_quota (day);
