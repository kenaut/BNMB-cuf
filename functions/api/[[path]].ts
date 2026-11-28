/**
 * 同源 API 代理（Cloudflare Pages Function）。
 *
 * 背景：前端站点位于 *.pages.dev，Worker 位于 *.workers.dev，二者属于不同站点。
 * 会话 Cookie 使用 SameSite=Lax，浏览器不会在跨站 fetch 中携带它，导致登录/同步失效。
 * 本函数把同源的 /api/* 请求转发给 Worker，使浏览器只与 Pages 同源通信：
 * - 不修改 Cookie 的 SameSite / HttpOnly / Secure 策略
 * - 服务端到服务端请求不带 Origin，因此无需 CORS
 * - 前端继续使用相对路径 /api，无需 VITE_API_BASE_URL
 *
 * 注意：此处 Worker 地址为公开端点，不含任何密钥。
 */
const WORKER_ORIGIN = "https://bnmb-api.liuhuiquan12022.workers.dev";

interface PagesContext {
  request: Request;
  params: Record<string, string | string[]>;
}

export const onRequest = async ({ request, params }: PagesContext): Promise<Response> => {
  const url = new URL(request.url);
  const rawPath = params.path;
  const path = Array.isArray(rawPath) ? rawPath.join("/") : rawPath ?? "";
  const target = `${WORKER_ORIGIN}/api/${path}${url.search}`;

  const headers = new Headers();
  const contentType = request.headers.get("content-type");
  if (contentType) headers.set("content-type", contentType);
  const cookie = request.headers.get("cookie");
  if (cookie) headers.set("cookie", cookie);
  // 保留真实客户端 IP，确保 Worker 侧按 IP 的登录/注册限流有效
  const clientIp = request.headers.get("cf-connecting-ip");
  if (clientIp) headers.set("cf-connecting-ip", clientIp);

  const method = request.method.toUpperCase();
  const body = method === "GET" || method === "HEAD" ? undefined : await request.arrayBuffer();

  const upstream = await fetch(target, { method, headers, body, redirect: "manual" });

  const responseHeaders = new Headers();
  upstream.headers.forEach((value, key) => {
    if (key.toLowerCase() !== "set-cookie") responseHeaders.set(key, value);
  });
  // 会话 Cookie 需要逐个透传（Headers.forEach 会合并多个 Set-Cookie）
  const setCookies =
    typeof upstream.headers.getSetCookie === "function"
      ? upstream.headers.getSetCookie()
      : upstream.headers.get("set-cookie")
        ? [upstream.headers.get("set-cookie") as string]
        : [];
  for (const cookieValue of setCookies) responseHeaders.append("set-cookie", cookieValue);

  return new Response(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: responseHeaders,
  });
};
