import { errorJson, json } from "../lib/http";
import { getSessionUser } from "../lib/session";
import { MAX_AVATAR_LENGTH } from "../sync/types";
import type { Env } from "../types";

/** 社交列表中返回的公开资料（不包含密码、会话等私有字段） */
export interface PublicUser {
  id: string;
  username: string;
  nickname: string;
  gender?: string;
  country?: string;
  region?: string;
  jlpt?: string;
  /** 内置头像 ID，或上传头像的 data URL（长度受 MAX_AVATAR_LENGTH 限制） */
  avatar?: string;
  totalQuestions: number;
  correctAnswers: number;
  totalSessions: number;
  /** 累计 XP，用于公开显示与排行榜 */
  xp: number;
  /** 云端权威にま币余额（仅从 user_wallets 读取） */
  balance: number;
  /** 正确率（0~100 的整数） */
  accuracy: number;
  /** 连续学习天数 */
  streak: { current: number; longest: number };
  /** 账号注册时间（秒级时间戳） */
  joinedAt: number;
  isFollowing: boolean;
  isFollower: boolean;
  /** 互相关注即为好友 */
  isFriend: boolean;
  /** 关注 / 粉丝关系建立时间（毫秒） */
  followedAt?: number;
  /** 联系方式仅互关好友可见 */
  contact?: { platform: string; id: string };
}

/** 排行榜条目：公开资料 + 名次 */
export interface LeaderboardUser extends PublicUser {
  rank: number;
  /** 指定周期（日 / 周 / 月）内获得的 XP；总榜与连胜榜不返回该字段 */
  periodXp?: number;
}

interface UserRow {
  id: string;
  username: string;
  nickname: string | null;
  gender: string | null;
  country: string | null;
  region: string | null;
  jlpt: string | null;
  avatar: string | null;
  contact_platform: string | null;
  contact_id: string | null;
  total_questions: number | null;
  correct_answers: number | null;
  total_sessions: number | null;
  xp: number | null;
  balance: number | null;
  streak_current: number | null;
  streak_longest: number | null;
  joined_at: number;
}

interface RelationRow {
  id: string;
  created_at: number;
}

interface Relations {
  following: Map<string, number>;
  followers: Map<string, number>;
}

const RELATION_LIMIT = 1000;
const LIST_LIMIT = 100;
const SEARCH_LIMIT = 20;
const QUERY_MAX = 32;
const USER_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** 公共查询片段：用户名 + 设置中的公开资料 + 统计 */
const USER_COLUMNS = `
         u.id AS id,
         u.username AS username,
         CASE WHEN json_valid(s.data) THEN json_extract(s.data, '$.profile.nickname') END AS nickname,
         CASE WHEN json_valid(s.data) THEN json_extract(s.data, '$.profile.gender') END AS gender,
         CASE WHEN json_valid(s.data) THEN json_extract(s.data, '$.profile.country') END AS country,
         CASE WHEN json_valid(s.data) THEN json_extract(s.data, '$.profile.region') END AS region,
         CASE WHEN json_valid(s.data) THEN json_extract(s.data, '$.profile.jlpt') END AS jlpt,
         CASE
           WHEN json_valid(s.data) AND length(json_extract(s.data, '$.profile.avatar')) <= ${MAX_AVATAR_LENGTH}
           THEN json_extract(s.data, '$.profile.avatar')
         END AS avatar,
         CASE WHEN json_valid(s.data) THEN json_extract(s.data, '$.profile.contact.platform') END AS contact_platform,
         CASE WHEN json_valid(s.data) THEN json_extract(s.data, '$.profile.contact.id') END AS contact_id,
         st.total_questions AS total_questions,
         st.correct_answers AS correct_answers,
         st.total_sessions AS total_sessions,
         st.xp AS xp,
         COALESCE(w.balance, 0) AS balance,
         st.streak_current AS streak_current,
         st.streak_longest AS streak_longest,
         u.created_at AS joined_at`;

const USER_FROM = `
  FROM users u
  LEFT JOIN user_settings s ON s.user_id = u.id
  LEFT JOIN user_stats st ON st.user_id = u.id
  LEFT JOIN user_wallets w ON w.user_id = u.id`;

const USER_SELECT = `SELECT ${USER_COLUMNS} ${USER_FROM}`;

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function toPublicUser(
  row: UserRow,
  relations: Relations,
  includeContact: boolean,
  followedAt?: number,
): PublicUser {
  const isFollowing = relations.following.has(row.id);
  const isFollower = relations.followers.has(row.id);
  const totalQuestions = row.total_questions ?? 0;
  const correctAnswers = row.correct_answers ?? 0;
  const user: PublicUser = {
    id: row.id,
    username: row.username,
    nickname: text(row.nickname) ?? "学习者",
    totalQuestions,
    correctAnswers,
    totalSessions: row.total_sessions ?? 0,
    xp: row.xp ?? 0,
    balance: row.balance ?? 0,
    accuracy: totalQuestions > 0 ? Math.round((correctAnswers / totalQuestions) * 100) : 0,
    streak: { current: row.streak_current ?? 0, longest: row.streak_longest ?? 0 },
    joinedAt: row.joined_at,
    isFollowing,
    isFollower,
    isFriend: isFollowing && isFollower,
  };
  const gender = text(row.gender);
  if (gender) user.gender = gender;
  const country = text(row.country);
  if (country) user.country = country;
  const region = text(row.region);
  if (region) user.region = region;
  const jlpt = text(row.jlpt);
  if (jlpt) user.jlpt = jlpt;
  const avatar = text(row.avatar);
  if (avatar) user.avatar = avatar;
  if (followedAt !== undefined) user.followedAt = followedAt;
  const platform = text(row.contact_platform);
  const contactId = text(row.contact_id);
  if (includeContact && platform && contactId) user.contact = { platform, id: contactId };
  return user;
}

/** 读取当前用户的全部关注 / 粉丝关系，用于计算相对关注状态 */
async function loadRelations(env: Env, userId: string): Promise<Relations> {
  const [followingResult, followersResult] = await env.DB.batch([
    env.DB.prepare(
      "SELECT following_id AS id, created_at FROM follows WHERE follower_id = ? ORDER BY created_at DESC LIMIT ?",
    ).bind(userId, RELATION_LIMIT),
    env.DB.prepare(
      "SELECT follower_id AS id, created_at FROM follows WHERE following_id = ? ORDER BY created_at DESC LIMIT ?",
    ).bind(userId, RELATION_LIMIT),
  ]);
  const toMap = (rows: unknown): Map<string, number> => {
    const map = new Map<string, number>();
    for (const row of (rows as RelationRow[]) ?? []) map.set(row.id, row.created_at);
    return map;
  };
  return {
    following: toMap(followingResult.results),
    followers: toMap(followersResult.results),
  };
}

/** 按给定顺序批量读取用户公开资料（保持传入顺序） */
async function loadUsers(
  env: Env,
  ids: readonly string[],
  relations: Relations,
  includeContact: boolean,
  followedAt: Map<string, number>,
): Promise<PublicUser[]> {
  if (ids.length === 0) return [];
  const placeholders = ids.map(() => "?").join(",");
  const result = await env.DB.prepare(`${USER_SELECT} WHERE u.id IN (${placeholders})`)
    .bind(...ids)
    .all<UserRow>();
  const byId = new Map<string, UserRow>();
  for (const row of (result.results ?? []) as UserRow[]) byId.set(row.id, row);
  const users: PublicUser[] = [];
  for (const id of ids) {
    const row = byId.get(id);
    if (row) users.push(toPublicUser(row, relations, includeContact, followedAt.get(id)));
  }
  return users;
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (match) => `\\${match}`);
}

/**
 * GET /api/users/search?q=：按用户名或昵称搜索用户（模糊匹配，最多 20 条）。
 * 仅返回公开资料，不包含联系方式。
 */
export async function handleUserSearch(request: Request, env: Env): Promise<Response> {
  const me = await getSessionUser(request, env);
  if (!me) return errorJson("unauthorized", 401);

  const raw = new URL(request.url).searchParams.get("q") ?? "";
  const query = raw.trim().slice(0, QUERY_MAX);
  if (!query) return json({ users: [] });

  const pattern = `%${escapeLike(query)}%`;
  const [result, relations] = await Promise.all([
    env.DB.prepare(
      `${USER_SELECT}
       WHERE u.id <> ?
         AND (u.username LIKE ? ESCAPE '\\' OR COALESCE(
               CASE WHEN json_valid(s.data) THEN json_extract(s.data, '$.profile.nickname') END, ''
             ) LIKE ? ESCAPE '\\')
       ORDER BY (u.username LIKE ? ESCAPE '\\') DESC, u.username COLLATE NOCASE ASC
       LIMIT ?`,
    )
      .bind(me.id, pattern, pattern, pattern, SEARCH_LIMIT)
      .all<UserRow>(),
    loadRelations(env, me.id),
  ]);

  const users = ((result.results ?? []) as UserRow[]).map((row) =>
    toPublicUser(row, relations, false),
  );
  return json({ users });
}

/**
 * GET /api/follows?type=following|followers|friends：
 * 我的关注 / 粉丝 / 好友（互关）列表，并返回三类数量。
 * 好友列表额外包含联系方式。
 */
export async function handleFollowList(request: Request, env: Env): Promise<Response> {
  const me = await getSessionUser(request, env);
  if (!me) return errorJson("unauthorized", 401);

  const type = new URL(request.url).searchParams.get("type") ?? "friends";
  if (type !== "following" && type !== "followers" && type !== "friends") {
    return errorJson("invalid_type", 400);
  }

  const [relations, countsResult] = await Promise.all([
    loadRelations(env, me.id),
    env.DB.prepare(
      `SELECT
         (SELECT COUNT(*) FROM follows WHERE follower_id = ?) AS following_count,
         (SELECT COUNT(*) FROM follows WHERE following_id = ?) AS follower_count,
         (SELECT COUNT(*) FROM follows f1
            JOIN follows f2 ON f2.follower_id = f1.following_id AND f2.following_id = f1.follower_id
          WHERE f1.follower_id = ?) AS friend_count`,
    )
      .bind(me.id, me.id, me.id)
      .first<{ following_count: number; follower_count: number; friend_count: number }>(),
  ]);

  const followedAt = new Map<string, number>();
  let ids: string[];
  if (type === "following") {
    ids = [...relations.following.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([id, at]) => {
        followedAt.set(id, at);
        return id;
      });
  } else if (type === "followers") {
    ids = [...relations.followers.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([id, at]) => {
        followedAt.set(id, at);
        return id;
      });
  } else {
    ids = [...relations.following.keys()]
      .filter((id) => relations.followers.has(id))
      .sort(
        (a, b) =>
          Math.max(relations.followers.get(b) ?? 0, relations.following.get(b) ?? 0) -
          Math.max(relations.followers.get(a) ?? 0, relations.following.get(a) ?? 0),
      );
    for (const id of ids) {
      followedAt.set(
        id,
        Math.max(relations.followers.get(id) ?? 0, relations.following.get(id) ?? 0),
      );
    }
  }

  const users = await loadUsers(
    env,
    ids.slice(0, LIST_LIMIT),
    relations,
    type === "friends",
    followedAt,
  );
  return json({
    users,
    followingCount: countsResult?.following_count ?? 0,
    followerCount: countsResult?.follower_count ?? 0,
    friendCount: countsResult?.friend_count ?? 0,
  });
}

/** 关注 / 取关后返回的关系状态 */
async function relationState(env: Env, meId: string, targetId: string) {
  const row = await env.DB.prepare(
    "SELECT 1 AS ok FROM follows WHERE follower_id = ? AND following_id = ? LIMIT 1",
  )
    .bind(targetId, meId)
    .first<{ ok: number }>();
  return { isFollower: Boolean(row), isFriend: Boolean(row) };
}

/** POST /api/follows/:userId：关注某个用户（重复关注幂等） */
export async function handleFollow(
  request: Request,
  env: Env,
  targetId: string,
): Promise<Response> {
  const me = await getSessionUser(request, env);
  if (!me) return errorJson("unauthorized", 401);
  if (!USER_ID_RE.test(targetId)) return errorJson("invalid_user", 400);
  if (targetId === me.id) return errorJson("cannot_follow_self", 400);

  const target = await env.DB.prepare("SELECT id FROM users WHERE id = ? LIMIT 1")
    .bind(targetId)
    .first<{ id: string }>();
  if (!target) return errorJson("user_not_found", 404);

  await env.DB.prepare(
    "INSERT OR IGNORE INTO follows (follower_id, following_id, created_at) VALUES (?, ?, ?)",
  )
    .bind(me.id, targetId, Date.now())
    .run();

  const reverse = await relationState(env, me.id, targetId);
  return json({ ok: true, isFollowing: true, isFollower: reverse.isFollower, isFriend: reverse.isFriend });
}

/** DELETE /api/follows/:userId：取消关注（未关注时同样返回成功） */
export async function handleUnfollow(
  request: Request,
  env: Env,
  targetId: string,
): Promise<Response> {
  const me = await getSessionUser(request, env);
  if (!me) return errorJson("unauthorized", 401);
  if (!USER_ID_RE.test(targetId)) return errorJson("invalid_user", 400);

  await env.DB.prepare("DELETE FROM follows WHERE follower_id = ? AND following_id = ?")
    .bind(me.id, targetId)
    .run();

  const reverse = await relationState(env, me.id, targetId);
  return json({ ok: true, isFollowing: false, isFollower: reverse.isFollower, isFriend: false });
}

/** 排行榜周期：日 / 周 / 月 / 总榜 */
export type LeaderboardPeriod = "day" | "week" | "month" | "all";

const PERIODS: readonly string[] = ["day", "week", "month", "all"];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

/** 在 YYYY-MM-DD 上按天偏移（用 UTC 计算，避免服务器时区影响） */
function shiftDate(date: string, days: number): string {
  const [y, m, d] = date.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d) + days * 86_400_000);
  return `${t.getUTCFullYear()}-${pad2(t.getUTCMonth() + 1)}-${pad2(t.getUTCDate())}`;
}

/** 本周一（周一为一周起点） */
function startOfWeek(date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0 = 周日
  return shiftDate(date, -((dow + 6) % 7));
}

/** 本期日期区间（含首尾），基于客户端传入的本地日期计算 */
function periodRange(
  period: Exclude<LeaderboardPeriod, "all">,
  today: string,
): { from: string; to: string } {
  if (period === "day") return { from: today, to: today };
  if (period === "week") return { from: startOfWeek(today), to: today };
  return { from: `${today.slice(0, 7)}-01`, to: today };
}

/**
 * GET /api/leaderboard?type=xp|streak&period=day|week|month|all&date=YYYY-MM-DD
 * - XP 总榜：按累计 XP 降序；
 * - XP 日 / 周 / 月榜：按本期（本地日历日 / 本周一至今 / 本月 1 日至今）获得的 XP 降序，
 *   仅返回本期有 XP 的用户；多设备的每日 XP 汇总后参与排名；
 * - 连胜榜：按当前连续学习天数降序，不接受周期参数（始终为总榜）。
 * `date` 为客户端本地日期，缺省或非法时使用服务器 UTC 日期。
 */
export async function handleLeaderboard(request: Request, env: Env): Promise<Response> {
  const me = await getSessionUser(request, env);
  if (!me) return errorJson("unauthorized", 401);

  const url = new URL(request.url);
  const type = url.searchParams.get("type") ?? "xp";
  if (type !== "xp" && type !== "streak") return errorJson("invalid_type", 400);

  const periodParam = url.searchParams.get("period") ?? "all";
  if (!PERIODS.includes(periodParam)) return errorJson("invalid_period", 400);
  // 连胜榜没有周期维度，忽略 period
  const period: LeaderboardPeriod = type === "streak" ? "all" : (periodParam as LeaderboardPeriod);

  const dateParam = url.searchParams.get("date");
  const today =
    dateParam && DATE_RE.test(dateParam) ? dateParam : new Date().toISOString().slice(0, 10);

  if (period !== "all") {
    const { from, to } = periodRange(period, today);
    const [result, relations] = await Promise.all([
      env.DB.prepare(
        `SELECT * FROM (
           SELECT ${USER_COLUMNS},
                  (SELECT COALESCE(SUM(d.xp), 0) FROM device_xp_daily d
                    WHERE d.user_id = u.id AND d.stat_date >= ? AND d.stat_date <= ?) AS period_xp
           ${USER_FROM}
         )
         WHERE period_xp > 0
         ORDER BY period_xp DESC, COALESCE(xp, 0) DESC, joined_at ASC, id ASC`,
      )
        .bind(from, to)
        .all<UserRow & { period_xp: number }>(),
      loadRelations(env, me.id),
    ]);

    const rows = (result.results ?? []) as Array<UserRow & { period_xp: number }>;
    const users: LeaderboardUser[] = rows.map((row, index) => ({
      rank: index + 1,
      ...toPublicUser(row, relations, false),
      periodXp: row.period_xp,
    }));
    return json({ type, period, from, to, users });
  }

  const orderBy =
    type === "xp"
      ? "COALESCE(st.xp, 0) DESC, COALESCE(st.streak_current, 0) DESC, u.created_at ASC, u.id ASC"
      : "COALESCE(st.streak_current, 0) DESC, COALESCE(st.streak_longest, 0) DESC, COALESCE(st.xp, 0) DESC, u.created_at ASC, u.id ASC";

  const [result, relations] = await Promise.all([
    env.DB.prepare(`${USER_SELECT} ORDER BY ${orderBy}`).all<UserRow>(),
    loadRelations(env, me.id),
  ]);

  const rows = (result.results ?? []) as UserRow[];
  const users: LeaderboardUser[] = rows.map((row, index) => ({
    rank: index + 1,
    ...toPublicUser(row, relations, false),
  }));
  return json({ type, period, users });
}

/**
 * GET /api/users/:userId：查看他人（或自己）的公开个人主页。
 * 联系方式仅本人或互关好友可见。
 */
export async function handleUserProfile(
  request: Request,
  env: Env,
  userId: string,
): Promise<Response> {
  const me = await getSessionUser(request, env);
  if (!me) return errorJson("unauthorized", 401);
  if (!USER_ID_RE.test(userId)) return errorJson("invalid_user", 400);

  const [row, relations, counts] = await Promise.all([
    env.DB.prepare(`${USER_SELECT} WHERE u.id = ?`).bind(userId).first<UserRow>(),
    loadRelations(env, me.id),
    env.DB.prepare(
      `SELECT
         (SELECT COUNT(*) FROM follows WHERE follower_id = ?) AS following_count,
         (SELECT COUNT(*) FROM follows WHERE following_id = ?) AS follower_count,
         (SELECT COUNT(*) FROM follows f1
            JOIN follows f2 ON f2.follower_id = f1.following_id AND f2.following_id = f1.follower_id
          WHERE f1.follower_id = ?) AS friend_count`,
    )
      .bind(userId, userId, userId)
      .first<{ following_count: number; follower_count: number; friend_count: number }>(),
  ]);

  if (!row) return errorJson("user_not_found", 404);
  const isSelf = me.id === userId;
  const isFriend = relations.following.has(userId) && relations.followers.has(userId);
  return json({
    user: {
      ...toPublicUser(row, relations, isSelf || isFriend),
      isSelf,
      followingCount: counts?.following_count ?? 0,
      followerCount: counts?.follower_count ?? 0,
      friendCount: counts?.friend_count ?? 0,
    },
  });
}

