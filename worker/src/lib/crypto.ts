/** 密码哈希与 Token 生成（Web Crypto，无第三方依赖） */

/** 当前 PBKDF2 迭代次数（OWASP 2023 对 PBKDF2-SHA256 的建议值） */
export const PBKDF2_ITERATIONS = 600_000;
/** 允许通过环境变量下调的下限（免费版 Workers CPU 受限时可调整） */
export const PBKDF2_MIN_ITERATIONS = 100_000;
const SALT_BYTES = 16;
const KEY_BITS = 256;
const PASSWORD_PREFIX = "pbkdf2";
/**
 * Cloudflare Workers 的 Web Crypto 对单次 PBKDF2 迭代次数上限为 100000，
 * 超过会抛 NotSupportedError。因此总迭代次数超过该值时按块串联计算
 * （每块最多 100000 次，上一块输出作为下一块口令），保持等效工作量与存储格式不变。
 */
const MAX_ITERATIONS_PER_CALL = 100_000;

export interface VerifyResult {
  ok: boolean;
  /** 该哈希使用的迭代次数（格式非法时为 0），用于登录时升级旧参数 */
  iterations: number;
}

function bytesToBase64(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

function base64ToBytes(text: string): Uint8Array {
  const bin = atob(text);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  return bytesToBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function deriveChunk(
  passwordBytes: Uint8Array,
  salt: Uint8Array,
  iterations: number,
): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", passwordBytes as BufferSource, "PBKDF2", false, [
    "deriveBits",
  ]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: salt as BufferSource, iterations },
    key,
    KEY_BITS,
  );
  return new Uint8Array(bits);
}

/** 轮次 0 使用原始盐（与旧版单次哈希保持兼容）；后续轮次在盐尾追加轮次号。 */
function saltForRound(salt: Uint8Array, round: number): Uint8Array {
  if (round === 0) return salt;
  const out = new Uint8Array(salt.length + 4);
  out.set(salt, 0);
  new DataView(out.buffer).setUint32(salt.length, round, false);
  return out;
}

/**
 * 分块串联派生：总迭代次数可超过 Workers 单次上限 100000，
 * 每块使用上一块的输出作为口令，总工作量近似等于 iterations 次 PBKDF2。
 */
async function derive(password: string, salt: Uint8Array, iterations: number): Promise<Uint8Array> {
  let state = new TextEncoder().encode(password);
  let remaining = iterations;
  let round = 0;
  while (remaining > 0) {
    const chunk = Math.min(remaining, MAX_ITERATIONS_PER_CALL);
    state = await deriveChunk(state, saltForRound(salt, round), chunk);
    remaining -= chunk;
    round += 1;
  }
  return state;
}

/** 生成密码哈希：pbkdf2$迭代次数$盐$摘要。迭代次数可显式指定（用于测试旧参数）。 */
export async function hashPassword(
  password: string,
  iterations: number = PBKDF2_ITERATIONS,
): Promise<string> {
  const salt = new Uint8Array(SALT_BYTES);
  crypto.getRandomValues(salt);
  const digest = await derive(password, salt, iterations);
  return `${PASSWORD_PREFIX}$${iterations}$${bytesToBase64(salt)}$${bytesToBase64(digest)}`;
}

/** 常量时间比较，避免时序侧信道 */
function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a[i] ^ b[i];
  return diff === 0;
}

/** 校验密码；哈希格式不合法时返回 ok=false（不抛异常） */
export async function verifyPassword(password: string, stored: string): Promise<VerifyResult> {
  const parts = stored.split("$");
  if (parts.length !== 4 || parts[0] !== PASSWORD_PREFIX) return { ok: false, iterations: 0 };
  const iterations = Number(parts[1]);
  if (!Number.isInteger(iterations) || iterations <= 0) return { ok: false, iterations: 0 };
  let expected: Uint8Array;
  let salt: Uint8Array;
  try {
    expected = base64ToBytes(parts[3]);
    salt = base64ToBytes(parts[2]);
  } catch {
    return { ok: false, iterations: 0 };
  }
  const actual = await derive(password, salt, iterations);
  return { ok: timingSafeEqual(actual, expected), iterations };
}

/** 安全随机 Token（URL 安全 Base64） */
export function randomToken(byteLength = 32): string {
  const buf = new Uint8Array(byteLength);
  crypto.getRandomValues(buf);
  return bytesToBase64Url(buf);
}

/** SHA-256 十六进制摘要（Token 只存哈希） */
export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
