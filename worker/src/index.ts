import { applyCors, errorJson, json } from "./lib/http";
import {
  handleChangePassword,
  handleDeleteAccount,
  handleLogin,
  handleLogout,
  handleMe,
  handleRegister,
} from "./routes/auth";
import {
  handleRepairAbandon,
  handleRepairComplete,
  handleRepairStart,
  handleReward,
  handleShopPurchase,
  handleWalletGet,
} from "./routes/economy";
import {
  handleGrammarBookList,
  handleGrammarSetDetail,
  handleGrammarSetList,
} from "./routes/edu";
import {
  handleFollow,
  handleFollowList,
  handleLeaderboard,
  handleUnfollow,
  handleUserProfile,
  handleUserSearch,
} from "./routes/follows";
import { handleSyncGet, handleSyncPut } from "./routes/sync";
import type { Env } from "./types";

/**
 * 数据库连通性测试：写入一条临时用户 → 读回 → 删除。
 * 仅允许在本机（localhost / 127.0.0.1 / ::1）调用，避免误操作线上数据库。
 */
async function runDbTest(env: Env): Promise<Response> {
  const suffix = crypto.randomUUID();
  const id = `test_${suffix}`;
  const username = `__db_test_${suffix}`;
  // 占位值：测试用的伪哈希，不是真实凭据
  const passwordHash = `test$${suffix}`;

  await env.DB.prepare(
    "INSERT INTO users (id, username, password_hash) VALUES (?, ?, ?)",
  )
    .bind(id, username, passwordHash)
    .run();

  let row: { id: string; username: string } | null = null;
  try {
    row = await env.DB.prepare("SELECT id, username FROM users WHERE id = ?")
      .bind(id)
      .first<{ id: string; username: string }>();
  } finally {
    // 无论读取成功与否都清理测试数据
    await env.DB.prepare("DELETE FROM users WHERE id = ?").bind(id).run();
  }

  return json({
    ok: row?.id === id && row.username === username,
    readBack: row,
    cleanedUp: true,
  });
}

async function route(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const method = request.method;
  const path = url.pathname;

  if (path === "/api/health") {
    if (method !== "GET") return errorJson("method_not_allowed", 405);
    return json({ status: "ok", service: "bnmb-api" });
  }

  if (path === "/api/db-test") {
    if (method !== "GET") return errorJson("method_not_allowed", 405);
    const isLocal = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (!isLocal) return errorJson("not_found", 404);
    return runDbTest(env);
  }

  if (path === "/api/auth/register") {
    if (method !== "POST") return errorJson("method_not_allowed", 405);
    return handleRegister(request, env);
  }
  if (path === "/api/auth/login") {
    if (method !== "POST") return errorJson("method_not_allowed", 405);
    return handleLogin(request, env);
  }
  if (path === "/api/auth/logout") {
    if (method !== "POST") return errorJson("method_not_allowed", 405);
    return handleLogout(request, env);
  }
  if (path === "/api/auth/me") {
    if (method !== "GET") return errorJson("method_not_allowed", 405);
    return handleMe(request, env);
  }
  if (path === "/api/auth/password") {
    if (method !== "POST") return errorJson("method_not_allowed", 405);
    return handleChangePassword(request, env);
  }
  if (path === "/api/auth/account") {
    if (method !== "DELETE") return errorJson("method_not_allowed", 405);
    return handleDeleteAccount(request, env);
  }

  if (path === "/api/edu/grammar-books") {
    if (method !== "GET") return errorJson("method_not_allowed", 405);
    return handleGrammarBookList(env);
  }
  if (path === "/api/edu/grammar-sets") {
    if (method !== "GET") return errorJson("method_not_allowed", 405);
    return handleGrammarSetList(env);
  }
  if (path.startsWith("/api/edu/grammar-sets/")) {
    if (method !== "GET") return errorJson("method_not_allowed", 405);
    return handleGrammarSetDetail(
      env,
      decodeURIComponent(path.slice("/api/edu/grammar-sets/".length)),
    );
  }

  if (path === "/api/sync") {
    if (method === "GET") return handleSyncGet(request, env);
    if (method === "PUT") return handleSyncPut(request, env);
    return errorJson("method_not_allowed", 405);
  }

  if (path === "/api/users/search") {
    if (method !== "GET") return errorJson("method_not_allowed", 405);
    return handleUserSearch(request, env);
  }
  if (path.startsWith("/api/users/")) {
    if (method !== "GET") return errorJson("method_not_allowed", 405);
    return handleUserProfile(request, env, decodeURIComponent(path.slice("/api/users/".length)));
  }
  if (path === "/api/leaderboard") {
    if (method !== "GET") return errorJson("method_not_allowed", 405);
    return handleLeaderboard(request, env);
  }
  if (path === "/api/follows") {
    if (method !== "GET") return errorJson("method_not_allowed", 405);
    return handleFollowList(request, env);
  }
  if (path.startsWith("/api/follows/")) {
    const targetId = decodeURIComponent(path.slice("/api/follows/".length));
    if (method === "POST") return handleFollow(request, env, targetId);
    if (method === "DELETE") return handleUnfollow(request, env, targetId);
    return errorJson("method_not_allowed", 405);
  }

  // にま币经济系统（云端权威）
  if (path === "/api/economy/wallet") {
    if (method !== "GET") return errorJson("method_not_allowed", 405);
    return handleWalletGet(request, env);
  }
  if (path === "/api/economy/reward") {
    if (method !== "POST") return errorJson("method_not_allowed", 405);
    return handleReward(request, env);
  }
  if (path === "/api/economy/shop/purchase") {
    if (method !== "POST") return errorJson("method_not_allowed", 405);
    return handleShopPurchase(request, env);
  }
  if (path === "/api/economy/repair/challenge") {
    if (method !== "POST") return errorJson("method_not_allowed", 405);
    return handleRepairStart(request, env);
  }
  if (path === "/api/economy/repair/complete") {
    if (method !== "POST") return errorJson("method_not_allowed", 405);
    return handleRepairComplete(request, env);
  }
  if (path === "/api/economy/repair/abandon") {
    if (method !== "POST") return errorJson("method_not_allowed", 405);
    return handleRepairAbandon(request, env);
  }

  return errorJson("not_found", 404);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method === "OPTIONS") {
      // CORS 预检由 applyCors 统一补齐响应头
      return applyCors(new Response(null, { status: 204 }), request, env);
    }
    const response = await route(request, env);
    return applyCors(response, request, env);
  },
} satisfies ExportedHandler<Env>;
