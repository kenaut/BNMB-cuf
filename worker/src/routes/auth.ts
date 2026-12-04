import {
  hashPassword,
  PBKDF2_ITERATIONS,
  PBKDF2_MIN_ITERATIONS,
  verifyPassword,
} from "../lib/crypto";
import { errorJson, json, readJsonBody } from "../lib/http";
import { containsSensitiveWord, parseSensitiveWords } from "../lib/sensitive";
import {
  clearSessionCookie,
  createSession,
  deleteCurrentSession,
  deleteUserSessions,
  getSessionUser,
  sessionCookie,
} from "../lib/session";
import type { Env } from "../types";
import { isRecord } from "../sync/types";

const USERNAME_RE = /^[\p{L}\p{N}_]{3,32}$/u;
const PASSWORD_MIN = 8;
const PASSWORD_MAX = 128;

/** 当前哈希迭代次数：可通过环境变量下调（免费版 Workers CPU 受限时），默认 OWASP 建议值 */
function iterationsFromEnv(env: Env): number {
  const parsed = env.PBKDF2_ITERATIONS ? Number(env.PBKDF2_ITERATIONS) : Number.NaN;
  if (!Number.isInteger(parsed)) return PBKDF2_ITERATIONS;
  return Math.min(2_000_000, Math.max(PBKDF2_MIN_ITERATIONS, parsed));
}

const LOGIN_WINDOW_SECONDS = 15 * 60;
const LOGIN_MAX_PER_IDENTITY = 5;
const LOGIN_MAX_PER_USERNAME = 20;
const REGISTER_WINDOW_SECONDS = 60 * 60;
const REGISTER_MAX_PER_IP = 10;

interface Credentials {
  username: string;
  password: string;
}

function parseCredentials(raw: unknown): Credentials | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.username !== "string" || typeof raw.password !== "string") return null;
  return { username: raw.username.trim(), password: raw.password };
}

function validationError(credentials: Credentials, words: readonly string[]): string | null {
  if (!USERNAME_RE.test(credentials.username)) {
    return "username_invalid";
  }
  if (containsSensitiveWord(credentials.username, words)) {
    return "username_blocked";
  }
  if (
    credentials.password.length < PASSWORD_MIN ||
    credentials.password.length > PASSWORD_MAX
  ) {
    return "password_invalid";
  }
  return null;
}

function clientIp(request: Request): string {
  return request.headers.get("CF-Connecting-IP") ?? "local";
}

async function countAttempts(
  env: Env,
  kind: string,
  username: string,
  ip: string,
  since: number,
): Promise<number> {
  const row = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM auth_attempts WHERE kind = ? AND username = ? AND ip = ? AND created_at > ?",
  )
    .bind(kind, username, ip, since)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

async function countAttemptsByName(
  env: Env,
  kind: string,
  username: string,
  since: number,
): Promise<number> {
  const row = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM auth_attempts WHERE kind = ? AND username = ? AND created_at > ?",
  )
    .bind(kind, username, since)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

async function recordAttempt(env: Env, kind: string, username: string, ip: string): Promise<void> {
  await env.DB.prepare(
    "INSERT INTO auth_attempts (kind, username, ip, created_at) VALUES (?, ?, ?, ?)",
  )
    .bind(kind, username, ip, Math.floor(Date.now() / 1000))
    .run();
}

async function cleanupAttempts(env: Env): Promise<void> {
  await env.DB.prepare("DELETE FROM auth_attempts WHERE created_at < ?")
    .bind(Math.floor(Date.now() / 1000) - 24 * 60 * 60)
    .run();
}

export async function handleRegister(request: Request, env: Env): Promise<Response> {
  const credentials = parseCredentials(await readJsonBody(request));
  if (!credentials) return errorJson("invalid_payload", 400);
  const invalid = validationError(
    credentials,
    parseSensitiveWords(env.SENSITIVE_WORDS),
  );
  if (invalid) return errorJson(invalid, 400);

  const ip = clientIp(request);
  const now = Math.floor(Date.now() / 1000);
  await cleanupAttempts(env);
  const recentRegistrations = await countAttempts(
    env,
    "register",
    "",
    ip,
    now - REGISTER_WINDOW_SECONDS,
  );
  if (recentRegistrations >= REGISTER_MAX_PER_IP) {
    return errorJson("rate_limited", 429, { retry_after: REGISTER_WINDOW_SECONDS });
  }
  await recordAttempt(env, "register", "", ip);

  const existing = await env.DB.prepare(
    "SELECT id FROM users WHERE username COLLATE NOCASE = ? LIMIT 1",
  )
    .bind(credentials.username)
    .first<{ id: string }>();
  if (existing) return errorJson("username_taken", 409);

  const userId = crypto.randomUUID();
  const passwordHash = await hashPassword(credentials.password, iterationsFromEnv(env));
  try {
    await env.DB.prepare(
      "INSERT INTO users (id, username, password_hash, created_at) VALUES (?, ?, ?, ?)",
    )
      .bind(userId, credentials.username, passwordHash, now)
      .run();
  } catch {
    return errorJson("username_taken", 409);
  }

  const { token } = await createSession(env, userId);
  return json(
    { user: { id: userId, username: credentials.username, createdAt: now } },
    201,
    { "set-cookie": sessionCookie(request, token) },
  );
}

export async function handleLogin(request: Request, env: Env): Promise<Response> {
  const credentials = parseCredentials(await readJsonBody(request));
  if (!credentials) return errorJson("invalid_payload", 400);

  const ip = clientIp(request);
  const now = Math.floor(Date.now() / 1000);
  await cleanupAttempts(env);
  const since = now - LOGIN_WINDOW_SECONDS;
  const byIdentity = await countAttempts(env, "login", credentials.username, ip, since);
  const byUsername = await countAttemptsByName(env, "login", credentials.username, since);
  if (byIdentity >= LOGIN_MAX_PER_IDENTITY || byUsername >= LOGIN_MAX_PER_USERNAME) {
    return errorJson("rate_limited", 429, { retry_after: LOGIN_WINDOW_SECONDS });
  }

  const row = await env.DB.prepare(
    "SELECT id, username, password_hash AS passwordHash, created_at AS createdAt FROM users WHERE username COLLATE NOCASE = ? LIMIT 1",
  )
    .bind(credentials.username)
    .first<{ id: string; username: string; passwordHash: string; createdAt: number }>();

  const iterations = iterationsFromEnv(env);
  const verification = row
    ? await verifyPassword(credentials.password, row.passwordHash)
    : // 用户不存在时也执行一次同样开销的哈希，避免时间差泄露账号是否存在
      (await hashPassword(credentials.password, iterations), { ok: false, iterations: 0 });

  if (!row || !verification.ok) {
    await recordAttempt(env, "login", credentials.username, ip);
    return errorJson("invalid_credentials", 401);
  }

  // 旧参数的账号在成功登录后自动升级到当前迭代次数
  if (verification.iterations < iterations) {
    const upgraded = await hashPassword(credentials.password, iterations);
    await env.DB.prepare("UPDATE users SET password_hash = ? WHERE id = ?")
      .bind(upgraded, row.id)
      .run();
  }

  await env.DB.prepare(
    "DELETE FROM auth_attempts WHERE kind = 'login' AND username = ? AND ip = ?",
  )
    .bind(credentials.username, ip)
    .run();

  const { token } = await createSession(env, row.id);
  return json(
    { user: { id: row.id, username: row.username, createdAt: row.createdAt } },
    200,
    { "set-cookie": sessionCookie(request, token) },
  );
}

export async function handleLogout(request: Request, env: Env): Promise<Response> {
  await deleteCurrentSession(request, env);
  return json({ ok: true }, 200, { "set-cookie": clearSessionCookie(request) });
}

export async function handleMe(request: Request, env: Env): Promise<Response> {
  const user = await getSessionUser(request, env);
  if (!user) return errorJson("unauthorized", 401);
  return json({ user });
}

export async function handleChangePassword(request: Request, env: Env): Promise<Response> {
  const user = await getSessionUser(request, env);
  if (!user) return errorJson("unauthorized", 401);

  const body = await readJsonBody(request);
  if (
    !isRecord(body) ||
    typeof body.currentPassword !== "string" ||
    typeof body.newPassword !== "string"
  ) {
    return errorJson("invalid_payload", 400);
  }
  if (body.newPassword.length < PASSWORD_MIN || body.newPassword.length > PASSWORD_MAX) {
    return errorJson("password_invalid", 400);
  }

  const row = await env.DB.prepare("SELECT password_hash AS passwordHash FROM users WHERE id = ?")
    .bind(user.id)
    .first<{ passwordHash: string }>();
  if (!row) return errorJson("unauthorized", 401);
  if (!(await verifyPassword(body.currentPassword, row.passwordHash)).ok) {
    return errorJson("invalid_credentials", 401);
  }

  const nextHash = await hashPassword(body.newPassword, iterationsFromEnv(env));
  await env.DB.prepare("UPDATE users SET password_hash = ? WHERE id = ?")
    .bind(nextHash, user.id)
    .run();
  // 修改密码后撤销全部旧会话，并为当前设备重新签发
  await deleteUserSessions(env, user.id);
  const { token } = await createSession(env, user.id);
  return json({ ok: true }, 200, { "set-cookie": sessionCookie(request, token) });
}

export async function handleDeleteAccount(request: Request, env: Env): Promise<Response> {
  const user = await getSessionUser(request, env);
  if (!user) return errorJson("unauthorized", 401);

  const body = await readJsonBody(request);
  if (!isRecord(body) || typeof body.password !== "string") {
    return errorJson("invalid_payload", 400);
  }
  const row = await env.DB.prepare("SELECT password_hash AS passwordHash FROM users WHERE id = ?")
    .bind(user.id)
    .first<{ passwordHash: string }>();
  if (!row || !(await verifyPassword(body.password, row.passwordHash)).ok) {
    return errorJson("invalid_credentials", 401);
  }

  // 外键级联删除 sessions / settings / stats / checkins / recent_results
  await env.DB.prepare("DELETE FROM users WHERE id = ?").bind(user.id).run();
  return json({ ok: true }, 200, { "set-cookie": clearSessionCookie(request) });
}
