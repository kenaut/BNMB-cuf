#!/usr/bin/env node
/**
 * 本地端到端测试（注册 / 登录 / 会话 / 同步 / 多设备增量 / 幂等 / 隔离 / 限流 / 改密 / 删号 / TTS 排除）。
 *
 * 前置：在 worker/ 目录启动本地 Worker（默认 http://127.0.0.1:8787）。
 * 运行：npm run test:e2e
 * 只访问本地 Worker 与本地 D1，不触达线上资源。
 */
import assert from "node:assert/strict";

const BASE = (process.env.BNMB_API_BASE ?? "http://127.0.0.1:8787").replace(/\/+$/, "");
const suffix = Math.random().toString(36).slice(2, 8);
const userA = { username: `e2e_a_${suffix}`, password: "Passw0rd!A" };
const userB = { username: `e2e_b_${suffix}`, password: "Passw0rd!B" };
const NEW_PASSWORD_A = "NewPassw0rd!A";
const deviceA = `e2e-device-a-${suffix}`;
const deviceA2 = `e2e-device-a2-${suffix}`;

let passed = 0;
function ok(name, condition, detail) {
  if (!condition) {
    console.error(`✗ ${name}`, detail ?? "");
    throw new Error(`断言失败：${name}`);
  }
  passed += 1;
  console.log(`✓ ${name}`);
}

function extractSession(setCookies) {
  const header = setCookies.find((c) => c.startsWith("bnmb_session="));
  if (!header) return null;
  return header.slice("bnmb_session=".length).split(";")[0];
}

async function call(path, { method = "GET", body, cookie, headers = {} } = {}) {
  const response = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...(cookie ? { cookie: `bnmb_session=${cookie}` } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }
  const setCookie =
    typeof response.headers.getSetCookie === "function"
      ? response.headers.getSetCookie()
      : response.headers.get("set-cookie")
        ? [response.headers.get("set-cookie")]
        : [];
  return { status: response.status, data, setCookie };
}

function makeSnapshot({ totalQuestions = 0, correctAnswers = 0, settingsUpdatedAt = 0, theme = "system" } = {}) {
  return {
    version: 1,
    settings: {
      data: {
        profile: { nickname: `玩家_${suffix}` },
        preferences: {
          showFurigana: true,
          showFormLabel: false,
          showVerbType: true,
          showSpecialTag: false,
        },
        practiceMode: "free",
        theme,
        soundVolume: 0.4,
      },
      updatedAt: settingsUpdatedAt,
    },
    stats: {
      totalQuestions,
      correctAnswers,
      totalSessions: Math.ceil(totalQuestions / 10),
      totalElapsedMs: totalQuestions * 3000,
      streak: { current: 3, longest: 7, lastStudyDate: "2026-11-20" },
      updatedAt: 1000,
    },
    forms: { "te-form": { attempts: totalQuestions, correct: correctAnswers } },
    verbs: { "v-1": { attempts: totalQuestions, correct: correctAnswers } },
    checkins: ["2026-11-20", "2026-11-19", "2026-11-20"],
    recentResults: [
      {
        id: "2026-11-20 10:00|60000|10|8",
        date: "2026-11-20 10:00",
        totalQuestions: 10,
        correctAnswers: 8,
        accuracy: 0.8,
        elapsedMs: 60000,
      },
    ],
    wrongBook: [
      {
        id: "taberu|te|forward",
        verbId: "taberu",
        form: "te",
        direction: "forward",
        kind: "input",
        wrongCount: 2,
        lastWrongAt: 1000,
      },
    ],
    wrongBookDeleted: { "taberu|nai|forward": 500 },
    // 以下为不应被服务端保存或回传的敏感 / 未知字段
    ttsApiKey: "sk-should-never-sync",
  };
}

function putSnapshot(cookie, deviceId, snapshot, mode) {
  return call("/api/sync", {
    method: "PUT",
    body: { snapshot, deviceId, ...(mode ? { mode } : {}) },
    cookie,
  });
}

async function main() {
  // 0. 健康检查
  const health = await call("/api/health");
  ok("健康检查返回 ok", health.status === 200 && health.data.status === "ok", health.data);

  // 1. 未登录访问保护
  const unauthSync = await call("/api/sync");
  ok("未登录 GET /api/sync 返回 401", unauthSync.status === 401);
  const unauthPut = await putSnapshot(null, deviceA, makeSnapshot());
  ok("未登录 PUT /api/sync 返回 401", unauthPut.status === 401);
  const unauthMe = await call("/api/auth/me");
  ok("未登录 GET /api/auth/me 返回 401", unauthMe.status === 401);

  // 2. 注册（自动登录），并记录耗时（PBKDF2 迭代次数提升后）
  const registerStarted = Date.now();
  const registered = await call("/api/auth/register", {
    method: "POST",
    body: { username: userA.username, password: userA.password },
  });
  const registerMs = Date.now() - registerStarted;
  ok("注册成功返回 201", registered.status === 201, registered.data);
  let cookieA = extractSession(registered.setCookie);
  ok("注册返回会话 Cookie", Boolean(cookieA));
  const rawCookie = registered.setCookie.find((c) => c.startsWith("bnmb_session=")) ?? "";
  ok("Cookie 含 HttpOnly", /HttpOnly/i.test(rawCookie), rawCookie);
  ok("Cookie 含 SameSite", /SameSite=Lax/i.test(rawCookie), rawCookie);
  ok("本地 HTTP 下不加 Secure", !/;\s*Secure/i.test(rawCookie), rawCookie);
  ok("响应不含密码字段", !JSON.stringify(registered.data).includes(userA.password));

  const me = await call("/api/auth/me", { cookie: cookieA });
  ok("获取当前用户成功", me.status === 200 && me.data.user.username === userA.username);
  const userIdA = me.data.user.id;

  // 3. 重复注册被拒绝（大小写不敏感唯一）
  const duplicate = await call("/api/auth/register", {
    method: "POST",
    body: { username: userA.username.toUpperCase(), password: "AnotherPass1!" },
  });
  ok("用户名唯一（大小写不敏感）", duplicate.status === 409 && duplicate.data.error === "username_taken");

  // 4. 首次同步：云端为空
  const emptySync = await call("/api/sync", { cookie: cookieA });
  ok("新用户云端快照为空", emptySync.status === 200 && emptySync.data.snapshot.stats.totalQuestions === 0);

  // 5. 全量上传（含 TTS 敏感字段，应被排除）
  const full = makeSnapshot({ totalQuestions: 30, correctAnswers: 25 });
  const uploaded = await putSnapshot(cookieA, deviceA, full);
  ok("上传快照成功", uploaded.status === 200, uploaded.data);
  ok("缺少 deviceId 返回 400", (await call("/api/sync", { method: "PUT", body: { snapshot: full }, cookie: cookieA })).data.error === "invalid_device");
  const uploadedJson = JSON.stringify(uploaded.data);
  ok("TTS API Key 未被保存或回传", !uploadedJson.includes("sk-should-never-sync") && !uploadedJson.includes("ttsApiKey"));
  ok("统计数据写入正确", uploaded.data.snapshot.stats.totalQuestions === 30);
  ok("签到去重并排序", JSON.stringify(uploaded.data.snapshot.checkins) === JSON.stringify(["2026-11-19", "2026-11-20"]));
  ok("分形态统计写入", uploaded.data.snapshot.forms["te-form"].attempts === 30);
  ok("设置 JSON 写入", uploaded.data.snapshot.settings.data.practiceMode === "free");
  ok("错题本写入", uploaded.data.snapshot.wrongBook.length === 1 && uploaded.data.snapshot.wrongBook[0].verbId === "taberu");
  ok("错题删除墓碑写入", uploaded.data.snapshot.wrongBookDeleted["taberu|nai|forward"] === 500);

  // 6. 下载与幂等
  const downloaded = await call("/api/sync", { cookie: cookieA });
  assert.deepStrictEqual(downloaded.data.snapshot, uploaded.data.snapshot);
  ok("下载快照与上传结果一致", true);

  const reuploaded = await putSnapshot(cookieA, deviceA, uploaded.data.snapshot);
  assert.deepStrictEqual(reuploaded.data.snapshot, uploaded.data.snapshot);
  ok("重复上传幂等（结果不变）", true);
  ok("重复上传不产生重复签到", reuploaded.data.snapshot.checkins.length === 2);
  ok("重复上传不产生重复错题", reuploaded.data.snapshot.wrongBook.length === 1);

  // 6b. 错题删除同步：墓碑晚于错题记录时，云端删除且不会复活
  const deleteSnapshot = makeSnapshot();
  deleteSnapshot.wrongBook = [];
  deleteSnapshot.wrongBookDeleted = { "taberu|te|forward": Date.now() };
  const deletedWrong = await putSnapshot(cookieA, deviceA, deleteSnapshot);
  ok("错题删除墓碑生效", deletedWrong.data.snapshot.wrongBook.length === 0);
  const reuploadDeleted = await putSnapshot(cookieA, deviceA, makeSnapshot());
  ok("已删除错题不会被旧快照复活", reuploadDeleted.data.snapshot.wrongBook.length === 0);

  // 7. 冲突合并：设备上报较小累计值时，MAX 基线不会被回滚，统计不倒退；较新设置覆盖
  const conflict = makeSnapshot({ totalQuestions: 10, correctAnswers: 5, settingsUpdatedAt: 999_999, theme: "dark" });
  const mergedConflict = await putSnapshot(cookieA, deviceA, conflict);
  ok("统计不回退（设备增量不为负）", mergedConflict.data.snapshot.stats.totalQuestions === 30);
  ok("设置后写优先（theme=dark）", mergedConflict.data.snapshot.settings.data.theme === "dark");

  // 8. 非法请求不破坏云端（模拟一次失败后重试）
  const badPut = await putSnapshot(cookieA, deviceA, { version: 999 });
  ok("非法快照返回 400", badPut.status === 400);
  const afterBad = await call("/api/sync", { cookie: cookieA });
  ok("失败请求未破坏云端数据", afterBad.data.snapshot.stats.totalQuestions === 30);
  const retryPut = await putSnapshot(cookieA, deviceA, afterBad.data.snapshot);
  ok("失败后重试成功", retryPut.status === 200);
  ok("重试幂等（不会重复计数）", retryPut.data.snapshot.stats.totalQuestions === 30);

  // 9. 多设备并发增量：设备 2 独立上报，设备 1 继续练习，两者都保留
  const device2Snapshot = makeSnapshot({ totalQuestions: 12, correctAnswers: 10 });
  const fromDevice2 = await putSnapshot(cookieA, deviceA2, device2Snapshot);
  ok("设备 2 首次上报累加到云端", fromDevice2.data.snapshot.stats.totalQuestions === 42, fromDevice2.data.snapshot.stats);
  const device1Grew = makeSnapshot({ totalQuestions: 35, correctAnswers: 29 });
  const device1GrewPut = await putSnapshot(cookieA, deviceA, device1Grew);
  ok("设备 1 新增 5 题后累加（不被设备 2 覆盖）", device1GrewPut.data.snapshot.stats.totalQuestions === 47, device1GrewPut.data.snapshot.stats);
  const repeatDevice2 = await putSnapshot(cookieA, deviceA2, device2Snapshot);
  ok("设备 2 重复上报不重复计数", repeatDevice2.data.snapshot.stats.totalQuestions === 47);
  ok("正确数按增量累加", repeatDevice2.data.snapshot.stats.correctAnswers === 39, repeatDevice2.data.snapshot.stats);
  ok("分形态计数按设备增量累加", repeatDevice2.data.snapshot.forms["te-form"].attempts === 47);
  ok("分动词计数按设备增量累加", repeatDevice2.data.snapshot.verbs["v-1"].attempts === 47);

  // 9b. GET 设备基线：用于账号切换时把本机贡献值对齐到正确起点
  const baselineA = await call(`/api/sync?deviceId=${deviceA}`, { cookie: cookieA });
  ok(
    "GET 返回设备基线（较小快照未回滚基线）",
    baselineA.status === 200 && baselineA.data.deviceBaseline?.totalQuestions === 35,
    baselineA.data.deviceBaseline,
  );
  const baselineA2 = await call(`/api/sync?deviceId=${deviceA2}`, { cookie: cookieA });
  ok("设备 2 基线独立记录", baselineA2.data.deviceBaseline?.totalQuestions === 12);
  const badBaseline = await call("/api/sync?deviceId=short", { cookie: cookieA });
  ok("非法 deviceId 查询返回 400", badBaseline.status === 400 && badBaseline.data.error === "invalid_device");

  // 10. 退出登录
  const loggedOut = await call("/api/auth/logout", { method: "POST", cookie: cookieA });
  ok("退出登录成功", loggedOut.status === 200);
  const meAfterLogout = await call("/api/auth/me", { cookie: cookieA });
  ok("退出后会话失效", meAfterLogout.status === 401);

  // 11. 重新登录后取回云端数据，并测量登录耗时（PBKDF2）
  const loginStarted = Date.now();
  const loggedIn = await call("/api/auth/login", {
    method: "POST",
    body: { username: userA.username, password: userA.password },
  });
  const loginMs = Date.now() - loginStarted;
  ok("重新登录成功", loggedIn.status === 200, loggedIn.data);
  ok("登录耗时在可接受范围（< 10s）", loginMs < 10_000, `${loginMs}ms`);
  cookieA = extractSession(loggedIn.setCookie);
  const afterLogin = await call("/api/sync", { cookie: cookieA });
  ok("重新登录后数据保留", afterLogin.data.snapshot.stats.totalQuestions === 47);

  // 12. 用户数据隔离
  const registeredB = await call("/api/auth/register", {
    method: "POST",
    body: { username: userB.username, password: userB.password },
  });
  ok("第二个用户注册成功", registeredB.status === 201);
  let cookieB = extractSession(registeredB.setCookie);
  const emptyB = await call("/api/sync", { cookie: cookieB });
  ok("用户 B 看不到用户 A 的数据", emptyB.data.snapshot.stats.totalQuestions === 0);

  const snapshotB = makeSnapshot({ totalQuestions: 7, correctAnswers: 7 });
  const putB = await call("/api/sync", {
    method: "PUT",
    body: { snapshot: snapshotB, deviceId: deviceA, user_id: userIdA, userId: userIdA },
    cookie: cookieB,
  });
  ok(
    "写入 user_id 被忽略，数据只属于 B（即使复用同一 deviceId）",
    putB.status === 200 && putB.data.snapshot.stats.totalQuestions === 7,
  );
  const rereadA = await call("/api/sync", { cookie: cookieA });
  ok("用户 A 的数据未被 B 修改", rereadA.data.snapshot.stats.totalQuestions === 47);
  ok("用户 A 看不到 B 的签到", !rereadA.data.snapshot.checkins.includes("2026-11-21"));

  // 13. 登录频率限制
  const missing = `e2e_missing_${suffix}`;
  let lastBad;
  for (let i = 0; i < 5; i += 1) {
    lastBad = await call("/api/auth/login", { method: "POST", body: { username: missing, password: "WrongPass1!" } });
  }
  ok("连续失败登录返回 401", lastBad.status === 401);
  const limited = await call("/api/auth/login", {
    method: "POST",
    body: { username: missing, password: "WrongPass1!" },
  });
  ok("超过阈值后返回 429", limited.status === 429 && limited.data.error === "rate_limited", limited.data);

  // 14. 修改密码
  const changed = await call("/api/auth/password", {
    method: "POST",
    body: { currentPassword: userA.password, newPassword: NEW_PASSWORD_A },
    cookie: cookieA,
  });
  ok("修改密码成功", changed.status === 200, changed.data);
  cookieA = extractSession(changed.setCookie);
  const oldLogin = await call("/api/auth/login", {
    method: "POST",
    body: { username: userA.username, password: userA.password },
  });
  ok("旧密码登录失败", oldLogin.status === 401);
  const newLogin = await call("/api/auth/login", {
    method: "POST",
    body: { username: userA.username, password: NEW_PASSWORD_A },
  });
  ok("新密码登录成功", newLogin.status === 200);
  cookieA = extractSession(newLogin.setCookie);

  // 15. 删除账号（用户 B）
  const deletedB = await call("/api/auth/account", {
    method: "DELETE",
    body: { password: userB.password },
    cookie: cookieB,
  });
  ok("删除账号成功", deletedB.status === 200, deletedB.data);
  const meB = await call("/api/auth/me", { cookie: cookieB });
  ok("删除后会话失效", meB.status === 401);
  const loginB = await call("/api/auth/login", {
    method: "POST",
    body: { username: userB.username, password: userB.password },
  });
  ok("删除后无法登录", loginB.status === 401);

  // 16. 「保留本地」覆盖模式：用本机完整聚合值替换云端对应数据
  const replaceSnapshot = makeSnapshot({ totalQuestions: 5, correctAnswers: 4, settingsUpdatedAt: 5_000_000, theme: "light" });
  const replaced = await putSnapshot(cookieA, deviceA, replaceSnapshot, "replace");
  ok("覆盖模式上传成功", replaced.status === 200, replaced.data);
  ok("覆盖后统计以本机为准（不累加）", replaced.data.snapshot.stats.totalQuestions === 5, replaced.data.snapshot.stats);
  ok("覆盖后分形态计数被替换", replaced.data.snapshot.forms["te-form"].attempts === 5);
  ok("覆盖后分动词计数被替换", replaced.data.snapshot.verbs["v-1"].attempts === 5);
  ok("覆盖后设置被替换（theme=light）", replaced.data.snapshot.settings.data.theme === "light");
  ok("覆盖后签到与上传一致", JSON.stringify(replaced.data.snapshot.checkins) === JSON.stringify(["2026-11-19", "2026-11-20"]));

  const baselineAfterReplace = await call(`/api/sync?deviceId=${deviceA}`, { cookie: cookieA });
  ok("覆盖后本设备基线重置为上传值", baselineAfterReplace.data.deviceBaseline?.totalQuestions === 5);
  const otherBaselineAfterReplace = await call(`/api/sync?deviceId=${deviceA2}`, { cookie: cookieA });
  ok("覆盖不影响其他设备基线", otherBaselineAfterReplace.data.deviceBaseline?.totalQuestions === 12);

  const reuploadAfterReplace = await putSnapshot(cookieA, deviceA, replaceSnapshot);
  ok("覆盖后再次普通同步不重复计数", reuploadAfterReplace.data.snapshot.stats.totalQuestions === 5);

  // 17. 清理测试账号（用户 A）
  const deletedA = await call("/api/auth/account", {
    method: "DELETE",
    body: { password: NEW_PASSWORD_A },
    cookie: cookieA,
  });
  ok("清理测试账号成功", deletedA.status === 200);

  console.log(`\n性能参考：注册 ${registerMs}ms，登录 ${loginMs}ms（本地 Workerd + 本地 D1）`);
  console.log(`全部通过：${passed} 项断言`);
}

main().catch((error) => {
  console.error("\n端到端测试失败：", error.message);
  process.exitCode = 1;
});
