# 简邮

<!-- no-claude-badge:start -->
[![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-dc2626.svg)](./LICENSE) [![Anthropic Claude: Prohibited](https://img.shields.io/badge/Anthropic_Claude-Prohibited-111827.svg)](./CLAUDE.md)
<!-- no-claude-badge:end -->

一个可以部署在 Cloudflare Workers 上的公益临时邮箱。地址可以随机生成，也可以自己定前缀；邮件自动出现在收件箱里，默认 24 小时后连同邮件一起消失，不用注册，不绑手机。

界面和「简单博客」共用一套黑白设计：同一组颜色变量、同样的 Inter / JetBrains Mono 字体、同样的留白和边框。纯 HTML / CSS / JavaScript，没有前端框架，也没有第三方统计脚本。

在线实例：<https://mail.wn.tn>，收信域名 `@wn.tn`。源码：<https://github.com/usxs/simple-mail>。

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/usxs/simple-mail)

<p>
  <img src="docs/screenshots/inbox-light.png" width="49%" alt="简邮收件箱浅色主题">
  <img src="docs/screenshots/inbox-dark.png" width="49%" alt="简邮收件箱深色主题">
</p>

## 功能

- 前缀可以自己定（3–32 位小写字母、数字、点、下划线或连字符），也可以留空随机生成；随机前缀避开 `l`、`o`、`0`、`1` 这类易混字符，域名从配置里随机选
- 自定义前缀会检查格式和保留词；已被占用时返回 409 并退还额度，不会占用每日次数
- 通过 Cloudflare Email Routing 收信，收件箱每 10 秒自动刷新，页面切到后台时暂停
- 默认 24 小时有效，页面显示倒计时；到期后停止访问，邮件随邮箱一起清理
- 每日 3 个、同时保留 3 个的公益限额，按访问者 IP 的加盐哈希计数，不保存原始 IP
- 可选 Cloudflare Turnstile 免费人机验证，防止脚本刷额度
- 每个邮箱生成一条 192 位收件密钥，只返回一次；服务端只保存密钥哈希
- 换一个 / 销毁都要二次确认；换新会立即销毁旧地址和里面的邮件
- HTML 邮件在 `sandbox` iframe 中渲染：移除脚本、表单、iframe、事件属性和危险链接，远程图片默认拦截，不执行邮件里的任何代码
- 附件只保留文件名、类型和大小，不保存附件内容
- 自动 / 浅色 / 深色三档主题，跟随系统，选择记在 localStorage
- 移动端适配、键盘可操作、减少动效偏好、CSP 与安全响应头
- 定时任务清理过期邮箱、邮件和旧配额，D1 单库，除 `postal-mime` 外没有运行时依赖

<p>
  <img src="docs/screenshots/detail-light.png" width="49%" alt="HTML 邮件详情">
  <img src="docs/screenshots/mobile-inbox.png" width="30%" alt="移动端收件箱">
</p>

## 技术结构

```
Mail/
├── src/
│   ├── index.js      Worker 入口：页面、静态资源、Email handler、定时清理
│   ├── api.js        /api/*：生成、配额、收件箱、邮件详情、销毁
│   ├── email.js      Email Routing 入口：解析 MIME、落库、裁剪旧邮件
│   ├── config.js     域名、限额、页脚链接、Turnstile 配置
│   ├── pages.js      错误页的服务端渲染
│   ├── http.js       CSP、安全头、JSON / HTML 响应
│   └── util.js       时区、哈希、随机串、HTML 转义
├── public/           纯静态前端（HTML / CSS / 原生 JS）
├── migrations/       D1 建表 SQL
├── wrangler.jsonc    一键部署/自部署默认配置
├── wrangler.production.jsonc  本项目的线上配置（仅作者使用）
└── docs/screenshots  README 截图
```

请求路径：

- `GET /`：单页应用
- `GET /api/config`、`GET /api/quota`：公开配置与当前 IP 的额度
- `POST /api/inboxes`：生成邮箱，可带 `prefix` 自定义前缀，返回地址和收件密钥
- `GET /api/inbox`、`DELETE /api/inbox`：读取或销毁当前邮箱，需 `X-Inbox-Key`
- `GET /api/inbox/messages/:id`：读取一封邮件的正文
- `POST /cdn-cgi/local/email`：只在 `wrangler dev` 下可用的本地投递入口

数据表：`mailboxes`（邮箱地址、密钥哈希、到期时间）、`messages`（邮件正文与元信息）、`mail_quota`（按 IP 哈希的每日额度）。

## 部署

需要 Node.js 20+、pnpm、一个 Cloudflare 账号，以及一个已经接入 Cloudflare 的域名。收信必须走 Cloudflare Email Routing，这是本项目和普通静态站最大的区别。

### 方式一：一键部署（推荐）

点上面的 **Deploy to Cloudflare** 按钮。Cloudflare 会：

1. 把仓库复制到你自己的 GitHub 账号；
2. 按 `wrangler.jsonc` 自动创建 D1 数据库并把占位 ID 换成真实 ID；
3. 自动执行 D1 migration 和 `wrangler deploy`；
4. 分配一个 `https://simple-mail.<你的子域>.workers.dev` 地址。

一键部署**不会**自动开启 Email Routing，也不会猜你的收信域名；部署后还差三步。

#### 1. 设置 `IP_SALT`

打开 **Workers & Pages → simple-mail → Settings → Variables and Secrets**，添加 Secret：

| 名称 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `IP_SALT` | Secret | 是 | 随机长字符串，用于 IP 哈希；上线后不要改 |
| `TURNSTILE_SECRET` | Secret | 否 | Turnstile 私钥；和站点密钥同时设置才启用 |

用 `openssl rand -hex 32` 生成随机值。没有 `IP_SALT` 时，生成邮箱会返回配置错误。

#### 2. 设置收信域名

在同一个页面的 **Variables** 里，把 `MAIL_DOMAINS` 改成已经在当前 Cloudflare 账号下的**根域**：

```jsonc
"MAIL_DOMAINS": "example.com"
```

多个域名用逗号分隔。这里只写域名，不带 `https://`、路径或端口。**任意前缀（随机或自定义）都依赖 Email Routing 的 catch-all，而 Cloudflare 的 catch-all 只支持 zone 的根域。** 所以 `MAIL_DOMAINS` 要填根域（例如 `example.com`），不能填 `mail.example.com` 这种子域；子域只能建固定地址的 literal 规则，无法接收任意前缀。网页本身仍可以放在 `mail.example.com`，收信和网页域名是两件事。

#### 3. 开启 Email Routing 并指向 Worker

1. 在 Cloudflare 控制台选中**根域**（例如 `example.com`），进入 **Email Routing**，按提示启用。Cloudflare 会自动写入 MX 和 SPF 记录。
2. 在 **Email Routing → Routes** 里启用 catch-all：匹配 `*@example.com`，动作选择 **Send to a Worker**，目标选择刚部署的 `simple-mail`。
3. 从外部邮箱发一封信到页面生成的地址（随机或自定义都可以），收件箱应在 10 秒内出现。

> **启用 Email Routing 会替换根域原有的 MX 记录。** 如果这个域名已经在用 Google Workspace、Microsoft 365、mxfilter 或其他邮件服务，先在控制台确认可以停用，再继续；否则现有邮箱可能收不到信。

> Email Routing 只负责收信。本项目不能发信，也不会自动回复；发给不存在地址的邮件会被静默丢弃，不产生退信。

#### 4. 绑定网页域名（可选）

一键部署默认使用 `workers.dev` 地址。可以在 **Workers & Pages → simple-mail → Settings → Domains & Routes** 添加自定义域名，也可以在根配置里写：

```jsonc
"routes": [
  { "pattern": "mail.example.com", "custom_domain": true }
]
```

然后重新 `pnpm exec wrangler deploy`。网页域名和收信域名可以相同，也可以不同；只要 `MAIL_DOMAINS` 列出的根域都配置了 Email Routing 即可。

> 如果你想部署的是本项目的线上实例，请使用 `wrangler.production.jsonc`，不要用根配置覆盖 `mail.wn.tn` 的生产资源。

### 方式二：手动部署

```bash
git clone https://github.com/usxs/simple-mail.git
cd simple-mail
pnpm install
pnpm exec wrangler login

# 创建 D1，把输出的 database_id 填进 wrangler.jsonc
pnpm exec wrangler d1 create simple-mail

# deploy 会先跑 migration，再上传 Worker
pnpm deploy
```

`wrangler.jsonc` 里的 `database_id` 是给一键部署占位用的全零 UUID。手动部署时务必换成 `wrangler d1 create` 返回的真实 ID。

只建表、不部署：

```bash
pnpm db:migrate
```

它等价于 `wrangler d1 migrations apply DB --remote`，使用 binding 名而不是数据库名，方便一键部署复用。

### 公开配置

在 `wrangler.jsonc` 的 `vars` 中调整，重新部署后生效：

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `MAIL_DOMAINS` | 空 | 收信根域，逗号分隔；必须与 Email Routing 的 catch-all 一致 |
| `TIMEZONE` | `Asia/Shanghai` | 每日额度按此时区切分 |
| `MAILBOX_TTL_HOURS` | `24` | 邮箱有效期，1–168 小时 |
| `DAILY_MAILBOX_LIMIT` | `3` | 每个 IP 每天最多生成数；`0` 表示暂停生成 |
| `ACTIVE_MAILBOX_LIMIT` | `3` | 每个 IP 同时保留的邮箱数；`0` 表示暂停生成 |
| `REFRESH_SECONDS` | `10` | 收件箱轮询间隔，5–60 秒 |
| `MAX_MESSAGES_PER_MAILBOX` | `100` | 每个邮箱最多保留的邮件数，超出时删除最旧的 |
| `TURNSTILE_SITE_KEY` | 空 | Turnstile 站点密钥；和 `TURNSTILE_SECRET` 同时存在才启用 |
| `BLOG_URL` | 空 | 页脚的「简单博客」入口 |
| `REPO_URL` | 空 | 页脚的「源码」入口 |

## 本地开发

```bash
cp .dev.vars.example .dev.vars
pnpm db:migrate:local
pnpm dev
```

打开 `http://127.0.0.1:8788`。本地 D1 数据存放在 `.wrangler/` 下。

`.dev.vars` 至少要有 `IP_SALT`；想测试人机验证再填 `TURNSTILE_SECRET`。这个文件被 `.gitignore` 忽略，不要提交。

`wrangler dev` 提供了一个只在本地生效的投递入口，可以直接把一封 RFC822 原文塞进收件箱：

```bash
curl -X POST "http://127.0.0.1:8788/cdn-cgi/local/email?from=friend@example.com&to=你的邮箱地址" \
  -H "Content-Type: message/rfc822" \
  --data-binary $'From: Friend <friend@example.com>\r\nTo: 你的邮箱地址\r\nSubject: 本地测试\r\nMessage-ID: <test-1@example.com>\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n你好，这是一封本地测试邮件。'
```

请求体建议带上 `To` 和 `Message-ID`，和真实邮件保持一致。发送后刷新收件箱即可看到。

常用命令：

```bash
pnpm db:migrate:local   # 本地建表
pnpm db:migrate         # 远程建表
pnpm check              # 打包检查，不真正部署
pnpm tail               # 实时日志
```

## 开启 Turnstile

1. 在 Cloudflare 控制台进入 **Turnstile**，添加站点，域名填邮箱站点的域名。
2. 把站点密钥填到 `wrangler.jsonc` 的 `TURNSTILE_SITE_KEY`。
3. 执行 `pnpm exec wrangler secret put TURNSTILE_SECRET`，填入密钥。
4. 重新部署。生成邮箱时会出现人机验证，服务端会校验 `action === "mailbox"`。

只填其中一个不会生效。验证失败或超时不会创建邮箱，也不会扣减额度。

## 隐私与边界

- 保存邮箱地址、创建时间、到期时间、邮件发件人、收件人、主题、正文、附件元信息、收件时间，以及创建者 IP 的加盐哈希和收件密钥哈希。
- 应用本身不保存原始 IP、User-Agent、Referer，也不写 Cookie；启用 Turnstile 时，验证组件可能由 Cloudflare 设置必要的 Cookie，用于区分真人请求。两者都不接第三方统计。
- 附件只存文件名、MIME 类型和大小；不存附件本体，不提供下载。
- 收件密钥是访问收件箱的唯一凭证。它只在创建时返回一次，服务端只存哈希；清除浏览器数据后无法找回，只能等邮箱到期或重新生成。
- 邮箱是公开的：任何拿到密钥的人都能读里面的邮件。请不要用它接收银行、支付、账号找回等敏感邮件。
- 只收不发。不要用它注册需要长期使用的账号，也不要把它当作重要邮件的唯一副本。
- HTML 邮件在隔离的 iframe 里渲染，脚本、表单、iframe 和事件属性会被移除；远程图片默认拦截；链接只在用户点击后打开。安全过滤在浏览器端执行，服务端保留原始正文用于渲染。
- 单个邮件原文上限 8 MB，超过会被静默丢弃；正文会按长度截断，附件最多记录 20 个。
- 限额按 IP 哈希计算，NAT、公司网络、校园网下的多个用户会共用额度。这是公益服务的取舍，不是精确的实名限制。

## 运维

- 每小时第 17 分钟（UTC）执行清理：删除已过期邮箱及其邮件，并删除 60 天前的配额记录。
- 到期后 API 返回 410，页面显示已销毁；实际数据最多再保留到下一次定时清理。
- 备份 D1：`pnpm exec wrangler d1 export simple-mail --remote --output backup.sql`。
- 日志：`pnpm tail`；也可以在 Cloudflare 控制台的 Workers 日志里查看收信和清理记录。
- 免费套餐足够小规模公益使用；注意 D1 读写行数、Workers 请求数和 Email Routing 的收信限制。
- 如果收不到信，按顺序检查：`MAIL_DOMAINS` 是否与收信域名一致、Email Routing 是否启用、路由动作是否为 Send to a Worker、目标 Worker 是否为 `simple-mail`、`wrangler tail` 里是否有 `email` 日志。

## 设计说明

颜色、圆角、字体、按钮和主题切换都对齐 `blog-cms/backend/web/style.css` 的 token：

- 浅色：画布 `#F7F7F8`、卡片 `#FFFFFF`、正文 `#141416`、边框 `#E4E4E7`
- 深色：画布 `#101012`、卡片 `#161618`、正文 `#F4F4F5`、边框 `#27272A`
- 8px 圆角、1px 边框、Inter / Noto Sans SC / JetBrains Mono
- 主按钮是黑底白字，深色主题下反转为白底黑字
- 只在服务状态和未读点使用绿色 / 少量语义色，其余保持黑白灰

主题模式存在 `localStorage` 的 `simple-mail-theme`，和博客一样支持自动 / 浅色 / 深色。

## 截图

| 页面 | 文件 |
| --- | --- |
| 收件箱 · 浅色 | `docs/screenshots/inbox-light.png` |
| 收件箱 · 深色 | `docs/screenshots/inbox-dark.png` |
| 邮件详情 · HTML | `docs/screenshots/detail-light.png` |
| 移动端 · 收件箱 | `docs/screenshots/mobile-inbox.png` |
| 移动端 · 详情 | `docs/screenshots/mobile-detail.png` |
| 确认弹窗 | `docs/screenshots/confirm-light.png` |
| 空状态 | `docs/screenshots/empty-light.png` |
| 404 | `docs/screenshots/404-light.png` |

截图来自本地 `wrangler dev`，域名和邮件都是演示数据。线上实例的收信域名是 `wn.tn`，网页是 `mail.wn.tn`。

## 许可

可自由使用、修改和自部署。如果这个项目和「简单博客」一起使用，页脚可以互相链接。