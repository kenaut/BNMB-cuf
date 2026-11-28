# bnmb-api

BNMB 的独立 Cloudflare Workers 后端 API，使用 TypeScript + Wrangler。与仓库根目录的 React 网页端完全分离，互不影响。

## 环境要求

- Node.js 20+
- npm

## 安装

```bash
cd worker
npm install
```

## 本地启动

```bash
cd worker
npm run dev
```

默认监听 <http://localhost:8787>，热更新由 Wrangler 自动处理。

## 接口

所有响应均为 JSON。需要登录的接口通过 Cookie `bnmb_session` 识别会话；服务端只信任会话中的用户 ID。

### 健康检查

```bash
curl http://localhost:8787/api/health
# {"status":"ok","service":"bnmb-api"}
```

其他路径返回 `404 {"error":"not_found"}`；方法不匹配返回 `405 {"error":"method_not_allowed"}`。

### 数据库连通性测试

```bash
curl http://localhost:8787/api/db-test
```

写入一条临时用户后立即删除，且仅在本机地址（`localhost` / `127.0.0.1` / `::1`）可用。

### 认证接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| POST | `/api/auth/register` | 注册并自动登录。body：`{ "username", "password" }` |
| POST | `/api/auth/login` | 登录，body 同上 |
| POST | `/api/auth/logout` | 退出当前会话 |
| GET | `/api/auth/me` | 获取当前登录用户 |
| POST | `/api/auth/password` | 修改密码，body：`{ "currentPassword", "newPassword" }`，成功后撤销该用户全部旧会话 |
| DELETE | `/api/auth/account` | 删除账号，body：`{ "password" }`，级联删除该用户全部云端数据 |

安全实现要点：

- 密码使用 PBKDF2-SHA256（默认 600000 次迭代、16 字节随机盐）哈希，数据库不保存明文。旧账号（如 100000 次）仍可正常登录，并在下一次成功登录时自动升级为当前迭代次数。
- 会话 Token 为 32 字节安全随机数，数据库只保存其 SHA-256 哈希，有效期 30 天。
- Cookie 属性：`HttpOnly; SameSite=Lax; Path=/`，HTTPS 下自动附加 `Secure`；本地 HTTP 开发不加，便于调试。
- 登录失败限流：15 分钟内同一用户名 + IP 达到 5 次或同一用户名达到 20 次返回 `429`。
- 注册限流：同一 IP 每小时最多 10 次。
- 用户名 `3–32` 位字母／数字／下划线／中文，大小写不敏感唯一；密码 `8–128` 位。
- 全部 SQL 使用参数化绑定。

### 同步接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/sync` | 下载当前用户完整快照 `{ snapshot, serverTime }` |
| GET | `/api/sync?deviceId=xxx` | 额外返回该设备上次上报的累计值 `deviceBaseline`，用于账号切换时对齐本机贡献值 |
| PUT | `/api/sync` | 上传本设备累计值并合并，body：`{ snapshot, deviceId, mode? }`，返回聚合后的快照 |
| PUT | `/api/sync`（`mode: "replace"`） | 「保留本地」覆盖：用上传快照替换该用户云端的设置、统计、分形态／分动词计数、签到与最近成绩，并重置本设备基线（其他设备基线保留）。仅由用户在前端明确确认后调用 |

`deviceId` 由客户端生成并保存在 `bnmb-sync-meta.deviceId`，格式 `[A-Za-z0-9_-]{8,64}`；缺失或非法返回 `400 invalid_device`。

合并规则：

- 设置（资料、偏好、主题、音量、练习模式）：按 `updatedAt` 后写优先，时间相同保留上传方。
- 累计统计与分形态／分动词计数：**按设备增量累加**。服务端为每个 `(user_id, device_id)` 保存上次上报的累计值作为基线，`增量 = max(0, 本次上报 - 基线)`，再累加到云端聚合结果；首次上报计入全部本地数据，重复上报增量为 0，天然幂等。基线写入使用 `MAX(旧值, 新值)`，延迟到达的较小快照不会回滚基线。这样两台设备同时练习的增量都会被保留。
- 连胜：以最后学习日期更晚的一方为准，历史最长取最大值。
- 签到：日期并集。
- 最近成绩：按稳定 ID（日期 + 用时 + 题数 + 正确数）去重，保留最新 50 条。

覆盖模式（`mode: "replace"`）不使用上述增量合并，而是直接以本次上传为准：先清空该用户的分形态／分动词、签到、最近成绩后重建，并覆盖设置与统计；本设备基线精确写为上传值。用于用户在「本地 / 云端数据冲突」弹窗中选择「保留本地」。

TTS API Key（本地 `bnmb-tts`）不属于快照结构，任何情况下都不会上传。

### 环境变量

| 变量 | 说明 |
| --- | --- |
| `APP_ORIGIN` | 生产前端来源（如 `https://bnmb.example.com`）。未设置时仅允许本机来源跨域。不要把 `APP_ORIGIN` 设为 `*`。 |
| `PBKDF2_ITERATIONS` | 可选，密码哈希迭代次数，默认 `600000`（OWASP 建议），取值范围 `[100000, 2000000]`。免费版 Workers CPU 受限时可下调。 |

CORS 仅允许 `APP_ORIGIN` 指定的来源（或本机开发来源），并返回 `Access-Control-Allow-Credentials: true`；前端请求统一携带 `credentials: "include"`。推荐把前端与 API 部署在同站点下（如 `bnmb.example.com` 与 `api.bnmb.example.com`），以简化 Cookie 配置。


## D1 数据库

`wrangler.toml` 中的绑定配置：

```toml
[[d1_databases]]
binding = "DB"
database_name = "bnmb-db"
database_id = "3244120d-0019-4b09-9aed-3c381f513ec8"
migrations_dir = "migrations"
```

Worker 内通过 `env.DB` 访问数据库。

### 表结构迁移

迁移文件位于 [`migrations/`](migrations/)：

- `0001_create_users_sessions.sql`：`users`（id、username 唯一、password_hash、created_at）与 `sessions`（id、user_id 外键、token_hash 唯一、expires_at、created_at）。
- `0002_accounts_sync.sql`：用户名大小写不敏感唯一索引、`auth_attempts` 限流表，以及 `user_settings`（JSON）、`user_stats`、`form_stats`、`verb_stats`、`checkins`、`recent_results` 同步表（均按 user_id 外键级联删除）。
- `0003_recent_results_user_pk.sql`：把 `recent_results` 主键修正为 `(user_id, id)`，避免不同用户的相同成绩 ID 互相覆盖。
- `0004_device_stats.sql`：新增按设备记录基线的 `sync_devices`、`device_form_stats`、`device_verb_stats`，用于计算多设备增量（均按 user_id 外键级联删除）。

本地数据库（`--local`，状态保存在 `worker/.wrangler/`）：

```bash
npm run db:migrate:local   # 应用未执行的迁移
npm run db:migrations:list # 查看待应用迁移
```

> 本项目未对线上数据库执行任何迁移。确认无误后如需同步到线上，才使用 `wrangler d1 migrations apply bnmb-db --remote`（本仓库当前不执行）。

## 检查与测试

```bash
# 类型检查
npm run typecheck

# 密码哈希单测（Node 原生运行，覆盖旧哈希兼容、自动升级与耗时）
npm run test:crypto

# 端到端测试（需先在本目录另开终端运行 npm run dev）
npm run test:e2e
```

`test:crypto` 覆盖：默认迭代次数不低于 OWASP 建议值、100000 次旧哈希仍可校验、当前参数哈希、错误密码、非法格式、登录时升级旧哈希，以及 600000 次 PBKDF2-SHA256 单次校验耗时（本地约 60–100ms）。

`test:e2e` 覆盖：健康检查、未登录保护、注册、登录、退出、获取当前用户、全量上传／下载、首次同步、重复同步幂等、冲突合并不回退、非法快照与非法设备号、失败后重试、**两台设备并发增量与重复上报幂等**、设备基线查询、用户数据隔离、登录限流、修改密码、删除账号、TTS 字段排除、**「保留本地」覆盖模式及覆盖后基线重置与幂等**。测试账号在结束时通过删除接口清理；如中途失败，可执行：

```bash
npx wrangler d1 execute bnmb-db --local --command \
  "DELETE FROM auth_attempts; DELETE FROM users WHERE username LIKE 'e2e\\_%' ESCAPE '\\';"
```

> 沙箱 / 容器环境中若 Wrangler 无法写入默认配置目录，可指定 `XDG_CONFIG_HOME=/tmp/bnmb-wrangler-home` 后再运行。

## 部署（未执行）

本项目未配置线上数据库、路由或自定义域名。如需部署，先登录 Wrangler 再执行：

```bash
npm run deploy
```

部署前请确认 Cloudflare 账户与 `wrangler.toml` 中的 `name = "bnmb-api"` 一致。
