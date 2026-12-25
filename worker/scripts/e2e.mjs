#!/usr/bin/env node
/**
 * 本地端到端测试（注册 / 登录 / 会话 / 同步 / 多设备增量 / 幂等 / 隔离 / 限流 / 改密 / 删号 / TTS 排除）。
 *
 * 前置：在 worker/ 目录启动本地 Worker（默认 http://127.0.0.1:8787）。
 * 运行：npm run test:e2e
 * 只访问本地 Worker 与本地 D1，不触达线上资源。
 */
import assert from "node:assert/strict";
import { conjugate } from "../../src/domain/conjugate.ts";
import verbsData from "../../src/data/verbs.json" with { type: "json" };

const VERB_MAP = new Map(verbsData.verbs.map((v) => [v.id, v]));

const BASE = (process.env.BNMB_API_BASE ?? "http://127.0.0.1:8787").replace(/\/+$/, "");
const suffix = Math.random().toString(36).slice(2, 8);
const userA = { username: `e2e_a_${suffix}`, password: "Passw0rd!A" };
const userB = { username: `e2e_b_${suffix}`, password: "Passw0rd!B" };
const NEW_PASSWORD_A = "NewPassw0rd!A";
const deviceA = `e2e-device-a-${suffix}`;
const deviceA2 = `e2e-device-a2-${suffix}`;
// 上传头像使用 data URL（长度远超内置头像 ID 的 64 字符限制）
const AVATAR_DATA_URL = `data:image/jpeg;base64,${"A".repeat(80)}`;
// 敏感词由本地环境提供，测试源码不写入真实词库
const sensitiveWord = process.env.BNMB_TEST_SENSITIVE_WORD ?? "";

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

function makeSnapshot({ totalQuestions = 0, correctAnswers = 0, xp = 0, settingsUpdatedAt = 0, theme = "system" } = {}) {
  return {
    version: 1,
    settings: {
      data: {
        profile: {
          nickname: `玩家_${suffix}`,
          avatar: AVATAR_DATA_URL,
          gender: "female",
          country: "CN",
          region: "海南",
          jlpt: "N2",
          contact: { platform: "Discord", id: `player_${suffix}` },
        },
        preferences: {
          showFurigana: true,
          showFormLabel: false,
          showVerbType: true,
          showSpecialTag: false,
          showGrammarTranslation: false,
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
      xp,
      streak: { current: 3, longest: 7, lastStudyDate: "2026-11-20" },
      updatedAt: 1000,
    },
    forms: { "te-form": { attempts: totalQuestions, correct: correctAnswers } },
    verbs: { "v-1": { attempts: totalQuestions, correct: correctAnswers } },
    // 每日 XP：按设备 + 日期累计，日 / 周 / 月榜据此汇总
    xpDaily: xp > 0 ? { "2026-11-20": xp } : {},
    checkins: ["2026-11-20", "2026-11-19", "2026-11-20"],
    recentResults: [
      {
        id: "2026-11-20 10:00|60000|10|8",
        date: "2026-11-20 10:00",
        totalQuestions: 10,
        correctAnswers: 8,
        accuracy: 0.8,
        elapsedMs: 60000,
        details: [
          { verbId: "taberu", form: "te", direction: "forward", correct: true, userAnswer: "たべて" },
          { verbId: "iku", form: "nai", direction: "reverse", correct: false, userAnswer: "いかない" },
        ],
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
  ok("用户名唯一（大小写不敏感）", duplicate.status === 409 && duplicate.data.error === "username_taken", duplicate.data);

  // 3b. 注册用户名敏感词过滤（服务端权威防线；词库通过环境变量配置）
  if (sensitiveWord) {
    const blockedName = await call("/api/auth/register", {
      method: "POST",
      body: { username: `${sensitiveWord}_${suffix}`, password: "Passw0rd!C" },
    });
    ok(
      "注册用户名含敏感词被拒绝",
      blockedName.status === 400 && blockedName.data.error === "username_blocked",
      blockedName.data,
    );
  }

  // 4. 首次同步：云端为空
  const emptySync = await call("/api/sync", { cookie: cookieA });
  ok("新用户云端快照为空", emptySync.status === 200 && emptySync.data.snapshot.stats.totalQuestions === 0);

  // 5. 全量上传（含 TTS 敏感字段，应被排除）
  const full = makeSnapshot({ totalQuestions: 30, correctAnswers: 25, xp: 400 });
  const uploaded = await putSnapshot(cookieA, deviceA, full);
  ok("上传快照成功", uploaded.status === 200, uploaded.data);
  ok("缺少 deviceId 返回 400", (await call("/api/sync", { method: "PUT", body: { snapshot: full }, cookie: cookieA })).data.error === "invalid_device");
  const uploadedJson = JSON.stringify(uploaded.data);
  ok("TTS API Key 未被保存或回传", !uploadedJson.includes("sk-should-never-sync") && !uploadedJson.includes("ttsApiKey"));
  ok("统计数据写入正确", uploaded.data.snapshot.stats.totalQuestions === 30);
  ok("XP 写入正确", uploaded.data.snapshot.stats.xp === 400, uploaded.data.snapshot.stats);
  ok("签到去重并排序", JSON.stringify(uploaded.data.snapshot.checkins) === JSON.stringify(["2026-11-19", "2026-11-20"]));
  ok("分形态统计写入", uploaded.data.snapshot.forms["te-form"].attempts === 30);
  ok("设置 JSON 写入", uploaded.data.snapshot.settings.data.practiceMode === "free");
  ok("语法句意偏好写入并回传", uploaded.data.snapshot.settings.data.preferences.showGrammarTranslation === false);
  const uploadedProfile = uploaded.data.snapshot.settings.data.profile;
  ok(
    "个人资料字段完整往返",
    uploadedProfile.gender === "female" &&
      uploadedProfile.country === "CN" &&
      uploadedProfile.region === "海南" &&
      uploadedProfile.jlpt === "N2" &&
      uploadedProfile.contact?.platform === "Discord" &&
      uploadedProfile.contact?.id === `player_${suffix}`,
    uploadedProfile,
  );
  ok("错题本写入", uploaded.data.snapshot.wrongBook.length === 1 && uploaded.data.snapshot.wrongBook[0].verbId === "taberu");
  const uploadedDetails = uploaded.data.snapshot.recentResults?.[0]?.details;
  ok(
    "最近成绩逐题明细完整往返",
    Array.isArray(uploadedDetails) &&
      uploadedDetails.length === 2 &&
      uploadedDetails[0].userAnswer === "たべて" &&
      uploadedDetails[1].direction === "reverse",
    uploadedDetails,
  );
  ok("上传头像 data URL 完整往返", uploadedProfile.avatar === AVATAR_DATA_URL, uploadedProfile.avatar?.slice(0, 32));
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

  // 6c. 个人资料白名单校验：昵称敏感词回退、非法字段丢弃、超长行政区截断
  if (sensitiveWord) {
    const badProfile = makeSnapshot();
    badProfile.settings.data.profile = {
      nickname: `${sensitiveWord}_玩家`,
      gender: "alien",
      country: "cn",
      region: "x".repeat(60),
      jlpt: "N9",
      contact: { platform: "Discord" },
    };
    const filteredProfile = await putSnapshot(cookieA, deviceA, badProfile);
    const safeProfile = filteredProfile.data.snapshot.settings.data.profile;
    ok("昵称敏感词回退默认值", safeProfile.nickname === "学习者", safeProfile);
    ok(
      "非法资料字段被服务端丢弃",
      safeProfile.gender === undefined &&
        safeProfile.country === undefined &&
        safeProfile.jlpt === undefined &&
        safeProfile.contact === undefined,
      safeProfile,
    );
    ok(
      "超长行政区被截断",
      typeof safeProfile.region === "string" && safeProfile.region.length === 40,
      safeProfile.region,
    );
  }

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
  const device2Snapshot = makeSnapshot({ totalQuestions: 12, correctAnswers: 10, xp: 150 });
  const fromDevice2 = await putSnapshot(cookieA, deviceA2, device2Snapshot);
  ok("设备 2 首次上报累加到云端", fromDevice2.data.snapshot.stats.totalQuestions === 42, fromDevice2.data.snapshot.stats);
  ok("设备 2 的 XP 增量累加", fromDevice2.data.snapshot.stats.xp === 550, fromDevice2.data.snapshot.stats);
  const device1Grew = makeSnapshot({ totalQuestions: 35, correctAnswers: 29, xp: 420 });
  const device1GrewPut = await putSnapshot(cookieA, deviceA, device1Grew);
  ok("设备 1 新增 5 题后累加（不被设备 2 覆盖）", device1GrewPut.data.snapshot.stats.totalQuestions === 47, device1GrewPut.data.snapshot.stats);
  ok("设备 1 的 XP 增量累加", device1GrewPut.data.snapshot.stats.xp === 570, device1GrewPut.data.snapshot.stats);
  const repeatDevice2 = await putSnapshot(cookieA, deviceA2, device2Snapshot);
  ok("设备 2 重复上报不重复计数", repeatDevice2.data.snapshot.stats.totalQuestions === 47);
  ok("重复上报不重复累加 XP", repeatDevice2.data.snapshot.stats.xp === 570, repeatDevice2.data.snapshot.stats);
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
  ok("GET 设备基线包含 XP", baselineA.data.deviceBaseline?.xp === 420, baselineA.data.deviceBaseline);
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
  const meB = await call("/api/auth/me", { cookie: cookieB });
  ok("获取用户 B 信息成功", meB.status === 200 && meB.data.user.username === userB.username);
  const userIdB = meB.data.user.id;
  const emptyB = await call("/api/sync", { cookie: cookieB });
  ok("用户 B 看不到用户 A 的数据", emptyB.data.snapshot.stats.totalQuestions === 0);

  const snapshotB = makeSnapshot({ totalQuestions: 7, correctAnswers: 7, xp: 120 });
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

  // 12b. 社交：搜索用户 / 关注 / 粉丝 / 互关好友 / 取关
  const unauthSearch = await call("/api/users/search?q=test");
  ok("未登录搜索用户返回 401", unauthSearch.status === 401);
  const unauthFollows = await call("/api/follows?type=friends");
  ok("未登录查看关注列表返回 401", unauthFollows.status === 401);

  const searchByUsername = await call(`/api/users/search?q=${encodeURIComponent(userB.username)}`, { cookie: cookieA });
  const foundByName = searchByUsername.data.users?.find((u) => u.id === userIdB);
  ok("按用户名搜索到用户 B", searchByUsername.status === 200 && Boolean(foundByName), searchByUsername.data);
  ok("搜索结果不含联系方式", foundByName && !("contact" in foundByName));
  ok("公开资料包含 XP", foundByName?.xp === 120, foundByName);
  ok("搜索结果标记未关注", foundByName && foundByName.isFollowing === false);

  const searchByNickname = await call(`/api/users/search?q=${encodeURIComponent(`玩家_${suffix}`)}`, { cookie: cookieB });
  ok(
    "按昵称搜索到用户 A",
    searchByNickname.status === 200 && searchByNickname.data.users.some((u) => u.id === userIdA),
    searchByNickname.data,
  );
  const searchSelf = await call(`/api/users/search?q=${encodeURIComponent(userA.username)}`, { cookie: cookieA });
  ok("搜索结果不包含自己", !searchSelf.data.users?.some((u) => u.id === userIdA));

  const selfFollow = await call(`/api/follows/${userIdA}`, { method: "POST", cookie: cookieA });
  ok("不能关注自己", selfFollow.status === 400 && selfFollow.data.error === "cannot_follow_self");

  const followAB = await call(`/api/follows/${userIdB}`, { method: "POST", cookie: cookieA });
  ok("A 关注 B 成功", followAB.status === 200 && followAB.data.isFollowing === true && followAB.data.isFriend === false, followAB.data);

  const followingA = await call("/api/follows?type=following", { cookie: cookieA });
  ok("A 的关注列表包含 B", followingA.data.users?.some((u) => u.id === userIdB) && followingA.data.followingCount === 1);
  ok("关注列表不含联系方式", !followingA.data.users?.[0]?.contact);

  const followBA = await call(`/api/follows/${userIdA}`, { method: "POST", cookie: cookieB });
  ok("B 回关 A 后成为好友", followBA.status === 200 && followBA.data.isFriend === true, followBA.data);

  const friendsA = await call("/api/follows?type=friends", { cookie: cookieA });
  const friendB = friendsA.data.users?.find((u) => u.id === userIdB);
  ok("互关后出现在 A 的好友列表", friendsA.data.friendCount === 1 && Boolean(friendB), friendsA.data);
  ok(
    "好友列表可见联系方式",
    friendB?.contact?.platform === "Discord" && friendB?.contact?.id === `player_${suffix}`,
    friendB?.contact,
  );

  const followersA = await call("/api/follows?type=followers", { cookie: cookieA });
  ok("A 的粉丝列表包含 B", followersA.data.users?.some((u) => u.id === userIdB) && followersA.data.followerCount === 1);
  const followingB = await call("/api/follows?type=following", { cookie: cookieB });
  ok("B 的关注列表包含 A", followingB.data.users?.some((u) => u.id === userIdA));
  const invalidType = await call("/api/follows?type=unknown", { cookie: cookieA });
  ok("非法列表类型返回 400", invalidType.status === 400 && invalidType.data.error === "invalid_type");

  // 12c. 排行榜与他人个人主页
  const unauthLeaderboard = await call("/api/leaderboard?type=xp");
  ok("未登录访问排行榜返回 401", unauthLeaderboard.status === 401);
  const xpBoard = await call("/api/leaderboard?type=xp", { cookie: cookieA });
  const xpIds = (xpBoard.data.users ?? []).map((u) => u.id);
  const rankA = xpIds.indexOf(userIdA);
  const rankB = xpIds.indexOf(userIdB);
  ok("XP 排行榜包含 A 与 B", xpBoard.status === 200 && xpBoard.data.type === "xp" && rankA >= 0 && rankB >= 0, xpBoard.data);
  ok(
    "XP 排行榜按 XP 降序（A 高于 B）",
    rankA < rankB && xpBoard.data.users[rankA].xp === 570 && xpBoard.data.users[rankB].xp === 120,
    { rankA, rankB },
  );
  ok("排行榜名次连续", xpBoard.data.users.every((u, i) => u.rank === i + 1));
  ok(
    "排行榜返回其他用户上传的头像",
    xpBoard.data.users[rankA]?.avatar === AVATAR_DATA_URL,
    xpBoard.data.users[rankA]?.avatar?.slice(0, 32),
  );
  const streakBoard = await call("/api/leaderboard?type=streak", { cookie: cookieA });
  const streakIds = (streakBoard.data.users ?? []).map((u) => u.id);
  const streakA = streakIds.indexOf(userIdA);
  const streakB = streakIds.indexOf(userIdB);
  ok(
    "连胜排行榜返回当前与最长连胜",
    streakBoard.data.type === "streak" &&
      streakBoard.data.users[streakA]?.streak?.current === 3 &&
      streakBoard.data.users[streakA]?.streak?.longest === 7,
    { streakA },
  );
  ok("同连胜时按最长连胜与 XP 排序（A 在 B 前）", streakA < streakB, { streakA, streakB });

  // 12c-2. 日 / 周 / 月榜：按客户端本地日期汇总本期获得的 XP
  const dayBoard = await call("/api/leaderboard?type=xp&period=day&date=2026-11-20", {
    cookie: cookieA,
  });
  ok(
    "日榜按指定日期返回本期 XP 并排名（多设备同一日汇总）",
    dayBoard.status === 200 &&
      dayBoard.data.period === "day" &&
      dayBoard.data.from === "2026-11-20" &&
      dayBoard.data.users[0]?.id === userIdA &&
      dayBoard.data.users[0]?.periodXp === 570,
    dayBoard.data,
  );
  const weekBoard = await call("/api/leaderboard?type=xp&period=week&date=2026-11-20", {
    cookie: cookieA,
  });
  ok(
    "周榜包含本周内练习的用户",
    weekBoard.status === 200 &&
      weekBoard.data.period === "week" &&
      weekBoard.data.users.some((u) => u.id === userIdA && u.periodXp > 0),
    weekBoard.data,
  );
  const monthBoard = await call("/api/leaderboard?type=xp&period=month&date=2026-11-20", {
    cookie: cookieA,
  });
  ok(
    "月榜包含本月内练习的用户",
    monthBoard.status === 200 &&
      monthBoard.data.period === "month" &&
      monthBoard.data.users.some((u) => u.id === userIdA),
    monthBoard.data,
  );
  const emptyDayBoard = await call("/api/leaderboard?type=xp&period=day&date=2026-01-01", {
    cookie: cookieA,
  });
  ok(
    "没有练习的日期返回空榜",
    emptyDayBoard.status === 200 && emptyDayBoard.data.users.length === 0,
    emptyDayBoard.data,
  );
  const invalidPeriod = await call("/api/leaderboard?type=xp&period=year", { cookie: cookieA });
  ok(
    "非法周期返回 400",
    invalidPeriod.status === 400 && invalidPeriod.data.error === "invalid_period",
  );
  const dayBaseline = await call(`/api/sync?deviceId=${deviceA}`, { cookie: cookieA });
  ok(
    "设备基线返回每日 XP（账号切换时延续）",
    dayBaseline.data.deviceBaseline?.xpDaily?.["2026-11-20"] === 420,
    dayBaseline.data.deviceBaseline?.xpDaily,
  );
  const invalidBoard = await call("/api/leaderboard?type=unknown", { cookie: cookieA });
  ok("非法排行榜类型返回 400", invalidBoard.status === 400 && invalidBoard.data.error === "invalid_type");

  const detailB = await call(`/api/users/${userIdB}`, { cookie: cookieA });
  ok(
    "访问他人个人主页成功",
    detailB.status === 200 && detailB.data.user.id === userIdB && detailB.data.user.isSelf === false,
    detailB.data,
  );
  ok(
    "他人主页展示 XP、连胜与局数",
    detailB.data.user.xp === 120 &&
      detailB.data.user.streak?.current === 3 &&
      detailB.data.user.streak?.longest === 7 &&
      detailB.data.user.totalSessions > 0,
    detailB.data.user,
  );
  ok("好友主页可见联系方式", detailB.data.user.contact?.platform === "Discord");
  ok(
    "他人主页展示关注/粉丝/好友数量",
    detailB.data.user.followingCount === 1 &&
      detailB.data.user.followerCount === 1 &&
      detailB.data.user.friendCount === 1,
    detailB.data.user,
  );
  const selfDetail = await call(`/api/users/${userIdA}`, { cookie: cookieA });
  ok(
    "访问自己的主页标记 isSelf 并可见联系方式",
    selfDetail.data.user.isSelf === true && selfDetail.data.user.contact?.platform === "Discord",
  );
  const missingUser = await call("/api/users/not-a-real-user", { cookie: cookieA });
  ok("不存在的用户返回 404", missingUser.status === 404 && missingUser.data.error === "user_not_found");
  const invalidUser = await call(`/api/users/${"x".repeat(80)}`, { cookie: cookieA });
  ok("非法用户 ID 返回 400", invalidUser.status === 400 && invalidUser.data.error === "invalid_user");

  const unfollowAB = await call(`/api/follows/${userIdB}`, { method: "DELETE", cookie: cookieA });
  ok("A 取关 B 后不再是好友", unfollowAB.status === 200 && unfollowAB.data.isFollowing === false && unfollowAB.data.isFriend === false);
  const friendsAfterUnfollow = await call("/api/follows?type=friends", { cookie: cookieA });
  ok("取关后好友列表移除 B", friendsAfterUnfollow.data.friendCount === 0 && friendsAfterUnfollow.data.users.length === 0);
  const followersAfterUnfollow = await call("/api/follows?type=followers", { cookie: cookieA });
  ok("取关不影响对方对我的关注", followersAfterUnfollow.data.followerCount === 1);
  const detailBAfter = await call(`/api/users/${userIdB}`, { cookie: cookieA });
  ok(
    "非好友主页隐藏联系方式",
    detailBAfter.status === 200 && detailBAfter.data.user.isFriend === false && !detailBAfter.data.user.contact,
    detailBAfter.data.user,
  );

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
  const meBDeleted = await call("/api/auth/me", { cookie: cookieB });
  ok("删除后会话失效", meBDeleted.status === 401);
  const loginB = await call("/api/auth/login", {
    method: "POST",
    body: { username: userB.username, password: userB.password },
  });
  ok("删除后无法登录", loginB.status === 401);
  const followersAfterDelete = await call("/api/follows?type=followers", { cookie: cookieA });
  ok("删除账号后关注关系级联清理", followersAfterDelete.data.followerCount === 0, followersAfterDelete.data);

  // 16. 「保留本地」覆盖模式：用本机完整聚合值替换云端对应数据
  const replaceSnapshot = makeSnapshot({ totalQuestions: 5, correctAnswers: 4, xp: 60, settingsUpdatedAt: 5_000_000, theme: "light" });
  const replaced = await putSnapshot(cookieA, deviceA, replaceSnapshot, "replace");
  ok("覆盖模式上传成功", replaced.status === 200, replaced.data);
  ok("覆盖后统计以本机为准（不累加）", replaced.data.snapshot.stats.totalQuestions === 5, replaced.data.snapshot.stats);
  ok("覆盖后 XP 以本机为准", replaced.data.snapshot.stats.xp === 60, replaced.data.snapshot.stats);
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

  // 17. 形辩 / 语法活用 / 当前教材同步（多设备增量、删除墓碑、设置回传）
  const currentBook = {
    id: "stdjp-v2-beginner-upper",
    title: "新标日初级上册动词语法",
    level: "N5",
    description: "test",
    chapterCount: 6,
    questionCount: 53,
  };
  const grammarQuestion = {
    id: "n5-1-q01",
    setId: "n5-1",
    kind: "conjugation_fill",
    prompt: "根据目标语法，将指定动词转换为正确形式。",
    sentence: "毎日日本語を（　）。",
    verb: "書く",
    targetForm: "ます形",
    choices: [],
    answer: "書きます",
    alternatives: ["かきます"],
    translation: "每天（　）日语。",
    explanation: "五段动词ます形。",
    audioText: "毎日日本語を書きます。",
    sentenceRuby: "[毎日](まいにち)[日本語](にほんご)を（　）。",
    choicesRuby: [],
    answerRuby: "[書](か)きます",
    verbRuby: "[書](か)く",
    sortOrder: 1,
  };
  const extraSnapshot = makeSnapshot({
    totalQuestions: 5,
    correctAnswers: 4,
    xp: 60,
    settingsUpdatedAt: 5_000_000,
    theme: "light",
  });
  extraSnapshot.settings.data.grammarCurrentBook = currentBook;
  extraSnapshot.classifyProgress = {
    totalQuestions: 6,
    correctAnswers: 5,
    totalSessions: 1,
    totalElapsedMs: 12_000,
    recentResults: [
      {
        id: "cls-1",
        kind: "classification",
        date: "2026-12-20 10:00",
        totalQuestions: 6,
        correctAnswers: 5,
        accuracy: 5 / 6,
        elapsedMs: 12_000,
      },
    ],
  };
  extraSnapshot.classifyWrongBook = [{ verbId: "taberu", wrongCount: 2, lastWrongAt: 1000 }];
  extraSnapshot.classifyWrongBookDeleted = { iku: 500 };
  extraSnapshot.grammarProgress = {
    totalQuestions: 4,
    correctAnswers: 3,
    totalSessions: 1,
    totalElapsedMs: 9_000,
    recentResults: [
      {
        id: "grm-1",
        kind: "grammar",
        setId: "n5-1",
        setTitle: "ます形",
        date: "2026-12-20 10:00",
        totalQuestions: 4,
        correctAnswers: 3,
        accuracy: 0.75,
        elapsedMs: 9_000,
      },
    ],
  };
  extraSnapshot.grammarWrongBook = [
    { question: grammarQuestion, setTitle: "ます形", wrongCount: 1, lastWrongAt: 1100 },
  ];
  extraSnapshot.grammarWrongBookDeleted = { "n5-1-q02": 600 };

  const extraUpload = await putSnapshot(cookieA, deviceA, extraSnapshot);
  ok("形辩 / 活用 / 当前教材上传成功", extraUpload.status === 200, extraUpload.data);
  ok(
    "当前教材完整往返",
    JSON.stringify(extraUpload.data.snapshot.settings.data.grammarCurrentBook) === JSON.stringify(currentBook),
  );
  ok("形辩统计与记录写入", extraUpload.data.snapshot.classifyProgress?.totalQuestions === 6);
  ok("语法活用统计与记录写入", extraUpload.data.snapshot.grammarProgress?.totalQuestions === 4);
  ok("形辩错题与墓碑写入", extraUpload.data.snapshot.classifyWrongBook?.[0]?.verbId === "taberu" && extraUpload.data.snapshot.classifyWrongBookDeleted?.iku === 500);
  ok("语法错题与墓碑写入（含振假名、句意）", extraUpload.data.snapshot.grammarWrongBook?.[0]?.question?.answerRuby === "[書](か)きます" && extraUpload.data.snapshot.grammarWrongBook?.[0]?.question?.translation === "每天（　）日语。" && extraUpload.data.snapshot.grammarWrongBookDeleted?.["n5-1-q02"] === 600);
  ok("新增同步字段仍排除 TTS 密钥", !JSON.stringify(extraUpload.data.snapshot).includes("sk-should-never-sync"));
  ok("下载快照与上传结果一致", JSON.stringify((await call("/api/sync", { cookie: cookieA })).data.snapshot.classifyProgress) === JSON.stringify(extraUpload.data.snapshot.classifyProgress));

  const extraBaseline = await call(`/api/sync?deviceId=${deviceA}`, { cookie: cookieA });
  ok("设备基线包含形辩 / 活用累计值", extraBaseline.data.deviceBaseline?.classify?.totalQuestions === 6 && extraBaseline.data.deviceBaseline?.grammar?.totalQuestions === 4, extraBaseline.data.deviceBaseline);

  const deviceBExtra = makeSnapshot({
    totalQuestions: 5,
    correctAnswers: 4,
    xp: 60,
    settingsUpdatedAt: 5_000_000,
    theme: "light",
  });
  deviceBExtra.classifyProgress = {
    totalQuestions: 3,
    correctAnswers: 3,
    totalSessions: 1,
    totalElapsedMs: 8_000,
    recentResults: [],
  };
  deviceBExtra.grammarProgress = {
    totalQuestions: 2,
    correctAnswers: 2,
    totalSessions: 1,
    totalElapsedMs: 7_000,
    recentResults: [],
  };
  const deviceBFirst = await putSnapshot(cookieA, deviceA2, deviceBExtra);
  ok("第二设备首次上报形辩 / 活用累加到云端", deviceBFirst.data.snapshot.classifyProgress?.totalQuestions === 9 && deviceBFirst.data.snapshot.grammarProgress?.totalQuestions === 6, {
    classify: deviceBFirst.data.snapshot.classifyProgress,
    grammar: deviceBFirst.data.snapshot.grammarProgress,
  });
  deviceBExtra.classifyProgress = {
    totalQuestions: 9,
    correctAnswers: 8,
    totalSessions: 2,
    totalElapsedMs: 20_000,
    recentResults: [
      {
        id: "cls-2",
        kind: "classification",
        date: "2026-12-21 10:00",
        totalQuestions: 3,
        correctAnswers: 3,
        accuracy: 1,
        elapsedMs: 8_000,
      },
    ],
  };
  deviceBExtra.grammarProgress = {
    totalQuestions: 7,
    correctAnswers: 6,
    totalSessions: 2,
    totalElapsedMs: 16_000,
    recentResults: [],
  };
  const deviceBExtraUpload = await putSnapshot(cookieA, deviceA2, deviceBExtra);
  ok(
    "第二设备形辩 / 活用增量累加，不重复计数",
    deviceBExtraUpload.data.snapshot.classifyProgress?.totalQuestions === 15 &&
      deviceBExtraUpload.data.snapshot.grammarProgress?.totalQuestions === 11,
    {
      classify: deviceBExtraUpload.data.snapshot.classifyProgress,
      grammar: deviceBExtraUpload.data.snapshot.grammarProgress,
    },
  );

  const extraDeleteSnapshot = JSON.parse(JSON.stringify(extraSnapshot));
  extraDeleteSnapshot.classifyWrongBook = [{ verbId: "iku", wrongCount: 1, lastWrongAt: 2000 }];
  extraDeleteSnapshot.classifyWrongBookDeleted = { taberu: 1500 };
  extraDeleteSnapshot.grammarWrongBook = [];
  extraDeleteSnapshot.grammarWrongBookDeleted = { "n5-1-q01": 1500, "n5-1-q02": 600 };
  const extraDeletedWrong = await putSnapshot(cookieA, deviceA, extraDeleteSnapshot);
  ok("形辩错题删除墓碑生效且再次答错可恢复", extraDeletedWrong.data.snapshot.classifyWrongBook?.length === 1 && extraDeletedWrong.data.snapshot.classifyWrongBook[0].verbId === "iku", extraDeletedWrong.data.snapshot.classifyWrongBook);
  ok("语法错题删除墓碑生效", extraDeletedWrong.data.snapshot.grammarWrongBook?.length === 0 && extraDeletedWrong.data.snapshot.grammarWrongBookDeleted?.["n5-1-q01"] === 1500);

  // 18. にま币经济系统（云端权威、幂等、兑换、补签挑战）
  const econ = (path, body) =>
    call(path, { method: body === undefined ? "GET" : "POST", body, cookie: cookieA });
  const initialWallet = await econ("/api/economy/wallet");
  ok("初始钱包余额与库存为 0", initialWallet.status === 200 && initialWallet.data.balance === 0 && (initialWallet.data.inventory.makeup_card ?? 0) === 0, initialWallet.data);

  const evt1 = `evt_${suffix}_1`;
  const reward1 = await econ("/api/economy/reward", { eventId: evt1, mode: "conjugation", total: 10, correct: 10 });
  ok("练习奖励按公式发放（10/10 → 35）", reward1.status === 200 && reward1.data.coins === 35 && reward1.data.balance === 35, reward1.data);
  const reward1Dup = await econ("/api/economy/reward", { eventId: evt1, mode: "conjugation", total: 10, correct: 10 });
  ok("重复 eventId 不重复发币", reward1Dup.status === 200 && reward1Dup.data.duplicate === true && reward1Dup.data.balance === 35, reward1Dup.data);
  const concurrentDup = await Promise.all([
    econ("/api/economy/reward", { eventId: evt1, mode: "conjugation", total: 10, correct: 10 }),
    econ("/api/economy/reward", { eventId: evt1, mode: "conjugation", total: 10, correct: 10 }),
  ]);
  ok("并发重复发币请求幂等", concurrentDup.every((r) => r.status === 200) && (await econ("/api/economy/wallet")).data.balance === 35);

  const poorBuy = await econ("/api/economy/shop/purchase", { itemId: "makeup_card", idempotencyKey: `poor_${suffix}` });
  ok("余额不足时拒绝兑换", poorBuy.status === 400 && poorBuy.data.error === "insufficient_balance", poorBuy.data);

  const bigReward = await econ("/api/economy/reward", { eventId: `evt_${suffix}_big`, mode: "conjugation", total: 1000, correct: 1000 });
  ok("大额奖励按服务端公式计算", bigReward.status === 200 && bigReward.data.coins === 2510, bigReward.data);
  const buyKey = `buy_${suffix}`;
  const bought = await econ("/api/economy/shop/purchase", { itemId: "makeup_card", idempotencyKey: buyKey });
  ok("兑换扣 1000 并增加 1 张补签卡", bought.status === 200 && bought.data.balance === bigReward.data.balance - 1000 && bought.data.inventory.makeup_card === 1, bought.data);
  const boughtDup = await econ("/api/economy/shop/purchase", { itemId: "makeup_card", idempotencyKey: buyKey });
  ok("重复兑换请求幂等（不重复扣款）", boughtDup.status === 200 && boughtDup.data.balance === bought.data.balance && boughtDup.data.inventory.makeup_card === 1, boughtDup.data);

  const walletAfterBuy = (await econ("/api/economy/wallet")).data;
  ok("流水记录收入与支出", walletAfterBuy.ledger.some((l) => l.reason === "practice_reward" && l.delta === 2510) && walletAfterBuy.ledger.some((l) => l.reason === "shop_purchase" && l.delta === -1000));

  const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  const chFailStart = await econ("/api/economy/repair/challenge", { targetDate: yesterday });
  ok("发起补签挑战返回 20 题且不含答案", chFailStart.status === 200 && chFailStart.data.items.length === 20 && !("answer" in chFailStart.data.items[0]), chFailStart.data);
  const chFail = await econ("/api/economy/repair/complete", { challengeId: chFailStart.data.challengeId, answers: new Array(20).fill("wrong-answer") });
  ok("挑战失败不扣补签卡", chFail.status === 200 && chFail.data.ok === false && chFail.data.reason === "challenge_failed" && (await econ("/api/economy/wallet")).data.inventory.makeup_card === 1, chFail.data);

  const chAbandonStart = await econ("/api/economy/repair/challenge", { targetDate: yesterday });
  const abandoned = await econ("/api/economy/repair/abandon", { challengeId: chAbandonStart.data.challengeId });
  ok("中途退出挑战不扣补签卡", abandoned.status === 200 && (await econ("/api/economy/wallet")).data.inventory.makeup_card === 1);

  const chOkStart = await econ("/api/economy/repair/challenge", { targetDate: yesterday });
  const correctAnswers = chOkStart.data.items.map((item) => {
    const verb = VERB_MAP.get(item.verbId);
    return item.direction === "reverse" ? verb.kana : conjugate(verb, item.form).kana;
  });
  const chOk = await econ("/api/economy/repair/complete", { challengeId: chOkStart.data.challengeId, answers: correctAnswers });
  ok("挑战全对后扣 1 张卡并写入补签", chOk.status === 200 && chOk.data.ok === true && chOk.data.inventory.makeup_card === 0 && chOk.data.checkins.includes(yesterday), chOk.data);
  const walletAfterRepair = (await econ("/api/economy/wallet")).data;
  ok("补签后余额不变且日历 streak 权威更新", walletAfterRepair.balance === walletAfterBuy.balance && walletAfterRepair.streak.lastStudyDate === yesterday && walletAfterRepair.repairs.some((r) => r.targetDate === yesterday), walletAfterRepair);

  const staleSync = makeSnapshot({ totalQuestions: 5, correctAnswers: 4, xp: 60, settingsUpdatedAt: 5_000_000, theme: "light" });
  staleSync.stats.streak = { current: 0, longest: 0, lastStudyDate: null };
  staleSync.checkins = ["2026-11-19"];
  const afterStaleSync = await putSnapshot(cookieA, deviceA, staleSync);
  ok("旧客户端同步不会回滚补签 streak", afterStaleSync.data.snapshot.stats.streak.lastStudyDate === yesterday && afterStaleSync.data.snapshot.checkins.includes(yesterday), afterStaleSync.data.snapshot.stats.streak);

  const boardWithBalance = await call("/api/leaderboard?type=xp", { cookie: cookieA });
  const boardA = boardWithBalance.data.users.find((u) => u.id === userIdA);
  ok("排行榜展示与钱包一致的云端余额", boardA && boardA.balance === walletAfterRepair.balance, boardA);
  const profileA = await call(`/api/users/${userIdA}`, { cookie: cookieA });
  ok("个人主页展示与钱包一致的云端余额", profileA.data.user.balance === walletAfterRepair.balance, profileA.data.user);

  // 19. 清理测试账号（用户 A）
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
