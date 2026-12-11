import type { Env } from "../types";
import { parseSensitiveWords } from "../lib/sensitive";
import { mergeRecent, mergeStreak, mergeWrongBook } from "./merge";
import {
  defaultSettings,
  emptySnapshot,
  MAX_RECENT_RESULTS,
  MAX_WRONG_BOOK,
  parseSettings,
  type Counter,
  type RecentResultQuestion,
  type SyncSnapshot,
} from "./types";

interface SettingsRow {
  data: string;
  updated_at: number;
}

interface StatsRow {
  total_questions: number;
  correct_answers: number;
  total_sessions: number;
  total_elapsed_ms: number;
  xp: number;
  streak_current: number;
  streak_longest: number;
  last_study_date: string | null;
  updated_at: number;
}

interface CounterRow {
  key: string;
  attempts: number;
  correct: number;
}

interface RecentRow {
  id: string;
  date_label: string;
  total_questions: number;
  correct_answers: number;
  accuracy: number;
  elapsed_ms: number;
  details?: string | null;
}

/** 解析数据库中的逐题明细 JSON；损坏或为空时忽略 */
function parseStoredDetails(raw: string | null | undefined): RecentResultQuestion[] | undefined {
  if (!raw) return undefined;
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) && parsed.length > 0
      ? (parsed as RecentResultQuestion[])
      : undefined;
  } catch {
    return undefined;
  }
}

interface WrongBookRow {
  wrong_key: string;
  verb_id: string;
  form: string;
  direction: string;
  kind: string;
  wrong_count: number;
  last_wrong_at: number;
}

interface WrongDeletedRow {
  wrong_key: string;
  deleted_at: number;
}

/** 读取某用户的云端完整快照；无数据时返回空快照 */
export async function loadSnapshot(env: Env, userId: string): Promise<SyncSnapshot> {
  const [
    settingsResult,
    statsResult,
    formsResult,
    verbsResult,
    checkinsResult,
    recentResult,
    wrongBookResult,
    wrongDeletedResult,
  ] = await env.DB.batch([
      env.DB.prepare("SELECT data, updated_at FROM user_settings WHERE user_id = ?").bind(userId),
      env.DB.prepare(
        `SELECT total_questions, correct_answers, total_sessions, total_elapsed_ms, xp,
                streak_current, streak_longest, last_study_date, updated_at
         FROM user_stats WHERE user_id = ?`,
      ).bind(userId),
      env.DB.prepare(
        "SELECT form_id AS key, attempts, correct FROM form_stats WHERE user_id = ?",
      ).bind(userId),
      env.DB.prepare(
        "SELECT verb_id AS key, attempts, correct FROM verb_stats WHERE user_id = ?",
      ).bind(userId),
      env.DB.prepare("SELECT study_date FROM checkins WHERE user_id = ? ORDER BY study_date").bind(
        userId,
      ),
      env.DB.prepare(
        `SELECT id, date_label, total_questions, correct_answers, accuracy, elapsed_ms, details
         FROM recent_results WHERE user_id = ?
         ORDER BY date_label DESC, id DESC LIMIT ?`,
      )
        .bind(userId, MAX_RECENT_RESULTS),
      env.DB.prepare(
        `SELECT wrong_key, verb_id, form, direction, kind, wrong_count, last_wrong_at
         FROM wrong_book WHERE user_id = ? ORDER BY last_wrong_at DESC LIMIT ?`,
      ).bind(userId, MAX_WRONG_BOOK),
      env.DB.prepare(
        "SELECT wrong_key, deleted_at FROM wrong_book_deleted WHERE user_id = ?",
      ).bind(userId),
    ]);

  const snapshot = emptySnapshot();

  const settingsRow = (settingsResult.results?.[0] ?? null) as SettingsRow | null;
  if (settingsRow) {
    let parsed: SyncSnapshot["settings"]["data"] | null = null;
    try {
      parsed = parseSettings(
        JSON.parse(settingsRow.data),
        parseSensitiveWords(env.SENSITIVE_WORDS),
      );
    } catch {
      parsed = null;
    }
    snapshot.settings = {
      data: parsed ?? defaultSettings(),
      updatedAt: settingsRow.updated_at,
    };
  }

  const statsRow = (statsResult.results?.[0] ?? null) as StatsRow | null;
  if (statsRow) {
    snapshot.stats = {
      totalQuestions: statsRow.total_questions,
      correctAnswers: statsRow.correct_answers,
      totalSessions: statsRow.total_sessions,
      totalElapsedMs: statsRow.total_elapsed_ms,
      xp: statsRow.xp,
      streak: {
        current: statsRow.streak_current,
        longest: statsRow.streak_longest,
        lastStudyDate: statsRow.last_study_date,
      },
      updatedAt: statsRow.updated_at,
    };
  }

  const toMap = (rows: unknown): Record<string, Counter> => {
    const map: Record<string, Counter> = {};
    for (const row of (rows as CounterRow[]) ?? []) {
      map[row.key] = { attempts: row.attempts, correct: row.correct };
    }
    return map;
  };
  snapshot.forms = toMap(formsResult.results);
  snapshot.verbs = toMap(verbsResult.results);
  snapshot.checkins = ((checkinsResult.results ?? []) as Array<{ study_date: string }>).map(
    (r) => r.study_date,
  );
  snapshot.recentResults = ((recentResult.results ?? []) as RecentRow[]).map((r) => {
    const details = parseStoredDetails(r.details);
    return {
      id: r.id,
      date: r.date_label,
      totalQuestions: r.total_questions,
      correctAnswers: r.correct_answers,
      accuracy: r.accuracy,
      elapsedMs: r.elapsed_ms,
      ...(details ? { details } : {}),
    };
  });
  snapshot.wrongBook = ((wrongBookResult.results ?? []) as WrongBookRow[]).map((r) => ({
    id: r.wrong_key,
    verbId: r.verb_id,
    form: r.form,
    direction: r.direction === "reverse" ? "reverse" : "forward",
    kind: r.kind === "choice" ? "choice" : "input",
    wrongCount: r.wrong_count,
    lastWrongAt: r.last_wrong_at,
  }));
  snapshot.wrongBookDeleted = Object.fromEntries(
    ((wrongDeletedResult.results ?? []) as WrongDeletedRow[]).map((r) => [
      r.wrong_key,
      r.deleted_at,
    ]),
  );
  return snapshot;
}

async function runBatched(env: Env, statements: D1PreparedStatement[]): Promise<void> {
  const CHUNK = 50;
  for (let i = 0; i < statements.length; i += CHUNK) {
    await env.DB.batch(statements.slice(i, i + CHUNK));
  }
}

/**
 * 每日 XP 以「设备 + 日期」为键记录累计值，写入时取较大值：
 * - 重复上报同一份数据幂等；
 * - 延迟到达的较小快照不会回滚；
 * - 多台设备同一天的 XP 由排行榜查询按 user_id 汇总相加。
 */
function pushXpDaily(
  env: Env,
  statements: D1PreparedStatement[],
  userId: string,
  deviceId: string,
  daily: Record<string, number>,
  now: number,
): void {
  for (const [date, xp] of Object.entries(daily)) {
    if (xp <= 0) continue;
    statements.push(
      env.DB.prepare(
        `INSERT INTO device_xp_daily (user_id, device_id, stat_date, xp, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(user_id, device_id, stat_date) DO UPDATE SET
           xp = MAX(device_xp_daily.xp, excluded.xp),
           updated_at = MAX(device_xp_daily.updated_at, excluded.updated_at)`,
      ).bind(userId, deviceId, date, xp, now),
    );
  }
}

interface DeviceBaseline {
  stats: {
    totalQuestions: number;
    correctAnswers: number;
    totalSessions: number;
    totalElapsedMs: number;
    xp: number;
  };
  forms: Record<string, Counter>;
  verbs: Record<string, Counter>;
  /** 该设备按本地日期累计的 XP（YYYY-MM-DD → XP） */
  xpDaily: Record<string, number>;
}

/** 读取某台设备上次上报的累计值（用于计算增量） */
export async function loadDeviceBaseline(
  env: Env,
  userId: string,
  deviceId: string,
): Promise<DeviceBaseline> {
  const [statsResult, formsResult, verbsResult, xpDailyResult] = await env.DB.batch([
    env.DB.prepare(
      `SELECT total_questions, correct_answers, total_sessions, total_elapsed_ms, xp
       FROM sync_devices WHERE user_id = ? AND device_id = ?`,
    ).bind(userId, deviceId),
    env.DB.prepare(
      "SELECT form_id AS key, attempts, correct FROM device_form_stats WHERE user_id = ? AND device_id = ?",
    ).bind(userId, deviceId),
    env.DB.prepare(
      "SELECT verb_id AS key, attempts, correct FROM device_verb_stats WHERE user_id = ? AND device_id = ?",
    ).bind(userId, deviceId),
    env.DB.prepare(
      "SELECT stat_date, xp FROM device_xp_daily WHERE user_id = ? AND device_id = ?",
    ).bind(userId, deviceId),
  ]);

  const toMap = (rows: unknown): Record<string, Counter> => {
    const map: Record<string, Counter> = {};
    for (const row of (rows as CounterRow[]) ?? []) {
      map[row.key] = { attempts: row.attempts, correct: row.correct };
    }
    return map;
  };
  const statsRow = (statsResult.results?.[0] ?? null) as {
    total_questions: number;
    correct_answers: number;
    total_sessions: number;
    total_elapsed_ms: number;
    xp: number;
  } | null;
  const xpDaily: Record<string, number> = {};
  for (const row of (xpDailyResult.results ?? []) as Array<{ stat_date: string; xp: number }>) {
    xpDaily[row.stat_date] = row.xp;
  }
  return {
    stats: {
      totalQuestions: statsRow?.total_questions ?? 0,
      correctAnswers: statsRow?.correct_answers ?? 0,
      totalSessions: statsRow?.total_sessions ?? 0,
      totalElapsedMs: statsRow?.total_elapsed_ms ?? 0,
      xp: statsRow?.xp ?? 0,
    },
    forms: toMap(formsResult.results),
    verbs: toMap(verbsResult.results),
    xpDaily,
  };
}

/**
 * 把设备上报的累计值转换为增量并累加到云端聚合结果。
 * 增量 = max(0, 本次上报 - 该设备上次上报)，因此：
 * - 两台设备各自新增的练习量都会保留；
 * - 重复上报同一份数据增量为 0，天然幂等；
 * - 首次上报（无基线）会把该设备已有的全部数据计入。
 */
function accumulateCounters(
  currentMap: Record<string, Counter>,
  incomingMap: Record<string, Counter>,
  baselineMap: Record<string, Counter>,
): { map: Record<string, Counter>; changed: Record<string, Counter> } {
  const map: Record<string, Counter> = { ...currentMap };
  const changed: Record<string, Counter> = {};
  for (const [key, incoming] of Object.entries(incomingMap)) {
    const base = baselineMap[key];
    const deltaAttempts = Math.max(0, incoming.attempts - (base?.attempts ?? 0));
    const deltaCorrect = Math.min(
      Math.max(0, incoming.correct - (base?.correct ?? 0)),
      deltaAttempts,
    );
    if (deltaAttempts === 0 && deltaCorrect === 0) continue;
    const before = currentMap[key] ?? { attempts: 0, correct: 0 };
    const next = {
      attempts: before.attempts + deltaAttempts,
      correct: before.correct + deltaCorrect,
    };
    map[key] = next;
    changed[key] = next;
  }
  return { map, changed };
}

/** 读取云端聚合快照，按设备增量累加后写回，返回新的聚合快照 */
export async function mergeAndSave(
  env: Env,
  userId: string,
  deviceId: string,
  incoming: SyncSnapshot,
): Promise<SyncSnapshot> {
  const [current, baseline] = await Promise.all([
    loadSnapshot(env, userId),
    loadDeviceBaseline(env, userId, deviceId),
  ]);
  const now = Date.now();
  const statements: D1PreparedStatement[] = [];

  // 设置：按 updatedAt 后写优先；时间相同保留上传方
  const settings =
    incoming.settings.updatedAt >= current.settings.updatedAt
      ? incoming.settings
      : current.settings;
  const settingsChanged =
    settings.updatedAt !== current.settings.updatedAt ||
    JSON.stringify(settings.data) !== JSON.stringify(current.settings.data);
  if (settingsChanged) {
    statements.push(
      env.DB.prepare(
        `INSERT INTO user_settings (user_id, data, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`,
      ).bind(userId, JSON.stringify(settings.data), settings.updatedAt),
    );
  }

  // 总量：按设备增量累加
  const delta = {
    totalQuestions: Math.max(0, incoming.stats.totalQuestions - baseline.stats.totalQuestions),
    correctAnswers: Math.max(0, incoming.stats.correctAnswers - baseline.stats.correctAnswers),
    totalSessions: Math.max(0, incoming.stats.totalSessions - baseline.stats.totalSessions),
    totalElapsedMs: Math.max(0, incoming.stats.totalElapsedMs - baseline.stats.totalElapsedMs),
    xp: Math.max(0, incoming.stats.xp - baseline.stats.xp),
  };
  const countedDelta = {
    ...delta,
    correctAnswers: Math.min(delta.correctAnswers, delta.totalQuestions),
  };
  const stats = {
    totalQuestions: current.stats.totalQuestions + countedDelta.totalQuestions,
    correctAnswers: current.stats.correctAnswers + countedDelta.correctAnswers,
    totalSessions: current.stats.totalSessions + countedDelta.totalSessions,
    totalElapsedMs: current.stats.totalElapsedMs + countedDelta.totalElapsedMs,
    xp: current.stats.xp + countedDelta.xp,
    streak: mergeStreak(current.stats.streak, incoming.stats.streak),
    updatedAt: current.stats.updatedAt,
  };
  const statsChanged =
    countedDelta.totalQuestions > 0 ||
    countedDelta.correctAnswers > 0 ||
    countedDelta.totalSessions > 0 ||
    countedDelta.totalElapsedMs > 0 ||
    countedDelta.xp > 0 ||
    stats.streak.current !== current.stats.streak.current ||
    stats.streak.longest !== current.stats.streak.longest ||
    stats.streak.lastStudyDate !== current.stats.streak.lastStudyDate;
  if (statsChanged) {
    stats.updatedAt = now;
    statements.push(
      env.DB.prepare(
        `INSERT INTO user_stats
           (user_id, total_questions, correct_answers, total_sessions, total_elapsed_ms, xp,
            streak_current, streak_longest, last_study_date, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET
           total_questions = excluded.total_questions,
           correct_answers = excluded.correct_answers,
           total_sessions = excluded.total_sessions,
           total_elapsed_ms = excluded.total_elapsed_ms,
           xp = excluded.xp,
           streak_current = excluded.streak_current,
           streak_longest = excluded.streak_longest,
           last_study_date = excluded.last_study_date,
           updated_at = excluded.updated_at`,
      ).bind(
        userId,
        stats.totalQuestions,
        stats.correctAnswers,
        stats.totalSessions,
        stats.totalElapsedMs,
        stats.xp,
        stats.streak.current,
        stats.streak.longest,
        stats.streak.lastStudyDate,
        stats.updatedAt,
      ),
    );
  }

  const forms = accumulateCounters(current.forms, incoming.forms, baseline.forms);
  const verbs = accumulateCounters(current.verbs, incoming.verbs, baseline.verbs);

  const upsertCounters = (
    table: "form_stats" | "verb_stats",
    idColumn: "form_id" | "verb_id",
    changed: Record<string, Counter>,
  ) => {
    for (const [key, value] of Object.entries(changed)) {
      statements.push(
        env.DB.prepare(
          `INSERT INTO ${table} (user_id, ${idColumn}, attempts, correct, updated_at)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(user_id, ${idColumn}) DO UPDATE SET
             attempts = excluded.attempts,
             correct = excluded.correct,
             updated_at = excluded.updated_at`,
        ).bind(userId, key, value.attempts, value.correct, now),
      );
    }
  };
  upsertCounters("form_stats", "form_id", forms.changed);
  upsertCounters("verb_stats", "verb_id", verbs.changed);

  // 记录本设备本次上报值，作为下次增量的基线。
  // 使用 MAX(旧值, 新值)：延迟到达的较小快照不会回滚基线，否则后续会重复计数或丢失增量。
  statements.push(
    env.DB.prepare(
      `INSERT INTO sync_devices
         (user_id, device_id, total_questions, correct_answers, total_sessions, total_elapsed_ms, xp, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id, device_id) DO UPDATE SET
         total_questions = MAX(sync_devices.total_questions, excluded.total_questions),
         correct_answers = MAX(sync_devices.correct_answers, excluded.correct_answers),
         total_sessions = MAX(sync_devices.total_sessions, excluded.total_sessions),
         total_elapsed_ms = MAX(sync_devices.total_elapsed_ms, excluded.total_elapsed_ms),
         xp = MAX(sync_devices.xp, excluded.xp),
         updated_at = MAX(sync_devices.updated_at, excluded.updated_at)`,
    ).bind(
      userId,
      deviceId,
      incoming.stats.totalQuestions,
      incoming.stats.correctAnswers,
      incoming.stats.totalSessions,
      incoming.stats.totalElapsedMs,
      incoming.stats.xp,
      now,
    ),
  );

  const upsertDeviceCounters = (
    table: "device_form_stats" | "device_verb_stats",
    idColumn: "form_id" | "verb_id",
    incomingMap: Record<string, Counter>,
    baselineMap: Record<string, Counter>,
  ) => {
    for (const [key, value] of Object.entries(incomingMap)) {
      const base = baselineMap[key];
      if (base && base.attempts === value.attempts && base.correct === value.correct) continue;
      statements.push(
        env.DB.prepare(
          `INSERT INTO ${table} (user_id, device_id, ${idColumn}, attempts, correct)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(user_id, device_id, ${idColumn}) DO UPDATE SET
             attempts = MAX(${table}.attempts, excluded.attempts),
             correct = MAX(${table}.correct, excluded.correct)`,
        ).bind(userId, deviceId, key, value.attempts, value.correct),
      );
    }
  };
  upsertDeviceCounters("device_form_stats", "form_id", incoming.forms, baseline.forms);
  upsertDeviceCounters("device_verb_stats", "verb_id", incoming.verbs, baseline.verbs);

  // 每日 XP：按设备 + 日期取较大值（排行榜日 / 周 / 月榜数据源）
  pushXpDaily(env, statements, userId, deviceId, incoming.xpDaily ?? {}, now);

  // 签到：只插入新增日期
  const currentDates = new Set(current.checkins);
  const checkins = [...currentDates];
  for (const date of incoming.checkins) {
    if (currentDates.has(date)) continue;
    checkins.push(date);
    currentDates.add(date);
    statements.push(
      env.DB.prepare(
        "INSERT OR IGNORE INTO checkins (user_id, study_date, created_at) VALUES (?, ?, ?)",
      ).bind(userId, date, now),
    );
  }
  checkins.sort();

  // 最近成绩：按稳定 ID 去重
  const recentResults = mergeRecent(current.recentResults, incoming.recentResults);
  const currentIds = new Set(current.recentResults.map((r) => r.id));
  for (const result of recentResults) {
    if (currentIds.has(result.id)) continue;
    statements.push(
      env.DB.prepare(
        `INSERT OR IGNORE INTO recent_results
           (id, user_id, date_label, total_questions, correct_answers, accuracy, elapsed_ms, details, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(
        result.id,
        userId,
        result.date,
        result.totalQuestions,
        result.correctAnswers,
        result.accuracy,
        result.elapsedMs,
        result.details ? JSON.stringify(result.details) : null,
        now,
      ),
    );
  }

  // 错题本：并集合并 + 删除墓碑（幂等，多设备并发答题/删除都不丢）
  const wrongBook = mergeWrongBook(
    current.wrongBook,
    current.wrongBookDeleted,
    incoming.wrongBook,
    incoming.wrongBookDeleted,
  );
  const currentWrong = new Map(current.wrongBook.map((e) => [e.id, e]));
  const mergedWrongIds = new Set(wrongBook.entries.map((e) => e.id));
  for (const entry of wrongBook.entries) {
    const prev = currentWrong.get(entry.id);
    if (
      prev &&
      prev.wrongCount === entry.wrongCount &&
      prev.lastWrongAt === entry.lastWrongAt
    ) {
      continue;
    }
    statements.push(
      env.DB.prepare(
        `INSERT INTO wrong_book
           (user_id, wrong_key, verb_id, form, direction, kind, wrong_count, last_wrong_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id, wrong_key) DO UPDATE SET
           verb_id = excluded.verb_id,
           form = excluded.form,
           direction = excluded.direction,
           kind = excluded.kind,
           wrong_count = excluded.wrong_count,
           last_wrong_at = excluded.last_wrong_at`,
      ).bind(
        userId,
        entry.id,
        entry.verbId,
        entry.form,
        entry.direction,
        entry.kind,
        entry.wrongCount,
        entry.lastWrongAt,
      ),
    );
  }
  for (const id of currentWrong.keys()) {
    if (mergedWrongIds.has(id)) continue;
    statements.push(
      env.DB.prepare("DELETE FROM wrong_book WHERE user_id = ? AND wrong_key = ?").bind(
        userId,
        id,
      ),
    );
  }
  for (const [id, at] of Object.entries(wrongBook.deleted)) {
    if (current.wrongBookDeleted[id] === at) continue;
    statements.push(
      env.DB.prepare(
        `INSERT INTO wrong_book_deleted (user_id, wrong_key, deleted_at) VALUES (?, ?, ?)
         ON CONFLICT(user_id, wrong_key) DO UPDATE SET
           deleted_at = MAX(wrong_book_deleted.deleted_at, excluded.deleted_at)`,
      ).bind(userId, id, at),
    );
  }
  for (const id of Object.keys(current.wrongBookDeleted)) {
    if (id in wrongBook.deleted) continue;
    statements.push(
      env.DB.prepare(
        "DELETE FROM wrong_book_deleted WHERE user_id = ? AND wrong_key = ?",
      ).bind(userId, id),
    );
  }

  await runBatched(env, statements);
  return {
    version: 1,
    settings,
    stats,
    forms: forms.map,
    verbs: verbs.map,
    checkins,
    recentResults,
    wrongBook: wrongBook.entries,
    wrongBookDeleted: wrongBook.deleted,
  };
}

/**
 * 「保留本地」覆盖模式：用上传快照替换该用户在云端的对应数据。
 * - 设置、统计、分形态 / 分动词计数、签到、最近成绩全部以本次上传为准；
 * - 本设备基线重置为本次上传值（其他设备基线保留，避免影响后续增量）；
 * - 仅由用户明确确认后调用，绝不在自动同步流程中使用。
 */
export async function replaceAndSave(
  env: Env,
  userId: string,
  deviceId: string,
  incoming: SyncSnapshot,
): Promise<SyncSnapshot> {
  const now = Date.now();
  const statements: D1PreparedStatement[] = [];

  // 设置：直接覆盖
  statements.push(
    env.DB.prepare(
      `INSERT INTO user_settings (user_id, data, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`,
    ).bind(userId, JSON.stringify(incoming.settings.data), incoming.settings.updatedAt),
  );

  // 统计：直接覆盖
  statements.push(
    env.DB.prepare(
      `INSERT INTO user_stats
         (user_id, total_questions, correct_answers, total_sessions, total_elapsed_ms, xp,
          streak_current, streak_longest, last_study_date, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         total_questions = excluded.total_questions,
         correct_answers = excluded.correct_answers,
         total_sessions = excluded.total_sessions,
         total_elapsed_ms = excluded.total_elapsed_ms,
         xp = excluded.xp,
         streak_current = excluded.streak_current,
         streak_longest = excluded.streak_longest,
         last_study_date = excluded.last_study_date,
         updated_at = excluded.updated_at`,
    ).bind(
      userId,
      incoming.stats.totalQuestions,
      incoming.stats.correctAnswers,
      incoming.stats.totalSessions,
      incoming.stats.totalElapsedMs,
      incoming.stats.xp,
      incoming.stats.streak.current,
      incoming.stats.streak.longest,
      incoming.stats.streak.lastStudyDate,
      now,
    ),
  );

  // 分形态 / 分动词：先清空该用户，再按上传值重建
  statements.push(env.DB.prepare("DELETE FROM form_stats WHERE user_id = ?").bind(userId));
  for (const [key, value] of Object.entries(incoming.forms)) {
    statements.push(
      env.DB.prepare(
        `INSERT INTO form_stats (user_id, form_id, attempts, correct, updated_at)
         VALUES (?, ?, ?, ?, ?)`,
      ).bind(userId, key, value.attempts, value.correct, now),
    );
  }
  statements.push(env.DB.prepare("DELETE FROM verb_stats WHERE user_id = ?").bind(userId));
  for (const [key, value] of Object.entries(incoming.verbs)) {
    statements.push(
      env.DB.prepare(
        `INSERT INTO verb_stats (user_id, verb_id, attempts, correct, updated_at)
         VALUES (?, ?, ?, ?, ?)`,
      ).bind(userId, key, value.attempts, value.correct, now),
    );
  }

  // 签到 / 最近成绩：先清空该用户，再按上传值重建（签到去重排序）
  const checkins = [...new Set(incoming.checkins)].sort();
  statements.push(env.DB.prepare("DELETE FROM checkins WHERE user_id = ?").bind(userId));
  for (const date of checkins) {
    statements.push(
      env.DB.prepare(
        "INSERT OR IGNORE INTO checkins (user_id, study_date, created_at) VALUES (?, ?, ?)",
      ).bind(userId, date, now),
    );
  }
  statements.push(env.DB.prepare("DELETE FROM recent_results WHERE user_id = ?").bind(userId));
  for (const result of incoming.recentResults) {
    statements.push(
      env.DB.prepare(
        `INSERT OR IGNORE INTO recent_results
           (id, user_id, date_label, total_questions, correct_answers, accuracy, elapsed_ms, details, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(
        result.id,
        userId,
        result.date,
        result.totalQuestions,
        result.correctAnswers,
        result.accuracy,
        result.elapsedMs,
        result.details ? JSON.stringify(result.details) : null,
        now,
      ),
    );
  }

  // 错题本：先清空该用户，再按上传值重建（含删除墓碑）
  statements.push(env.DB.prepare("DELETE FROM wrong_book WHERE user_id = ?").bind(userId));
  for (const entry of incoming.wrongBook) {
    statements.push(
      env.DB.prepare(
        `INSERT INTO wrong_book
           (user_id, wrong_key, verb_id, form, direction, kind, wrong_count, last_wrong_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(
        userId,
        entry.id,
        entry.verbId,
        entry.form,
        entry.direction,
        entry.kind,
        entry.wrongCount,
        entry.lastWrongAt,
      ),
    );
  }
  statements.push(
    env.DB.prepare("DELETE FROM wrong_book_deleted WHERE user_id = ?").bind(userId),
  );
  for (const [id, at] of Object.entries(incoming.wrongBookDeleted)) {
    statements.push(
      env.DB.prepare(
        "INSERT INTO wrong_book_deleted (user_id, wrong_key, deleted_at) VALUES (?, ?, ?)",
      ).bind(userId, id, at),
    );
  }

  // 本设备基线精确重置为本次上传值；其他设备基线保持不变
  statements.push(
    env.DB.prepare(
      `INSERT INTO sync_devices
         (user_id, device_id, total_questions, correct_answers, total_sessions, total_elapsed_ms, xp, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id, device_id) DO UPDATE SET
         total_questions = excluded.total_questions,
         correct_answers = excluded.correct_answers,
         total_sessions = excluded.total_sessions,
         total_elapsed_ms = excluded.total_elapsed_ms,
         xp = excluded.xp,
         updated_at = excluded.updated_at`,
    ).bind(
      userId,
      deviceId,
      incoming.stats.totalQuestions,
      incoming.stats.correctAnswers,
      incoming.stats.totalSessions,
      incoming.stats.totalElapsedMs,
      incoming.stats.xp,
      now,
    ),
  );
  statements.push(
    env.DB.prepare(
      "DELETE FROM device_form_stats WHERE user_id = ? AND device_id = ?",
    ).bind(userId, deviceId),
  );
  for (const [key, value] of Object.entries(incoming.forms)) {
    statements.push(
      env.DB.prepare(
        `INSERT INTO device_form_stats (user_id, device_id, form_id, attempts, correct)
         VALUES (?, ?, ?, ?, ?)`,
      ).bind(userId, deviceId, key, value.attempts, value.correct),
    );
  }
  statements.push(
    env.DB.prepare(
      "DELETE FROM device_verb_stats WHERE user_id = ? AND device_id = ?",
    ).bind(userId, deviceId),
  );
  for (const [key, value] of Object.entries(incoming.verbs)) {
    statements.push(
      env.DB.prepare(
        `INSERT INTO device_verb_stats (user_id, device_id, verb_id, attempts, correct)
         VALUES (?, ?, ?, ?, ?)`,
      ).bind(userId, deviceId, key, value.attempts, value.correct),
    );
  }

  // 每日 XP：保留云端已有历史，仅按设备 + 日期取较大值补写（每日贡献是单调累计值）
  pushXpDaily(env, statements, userId, deviceId, incoming.xpDaily ?? {}, now);

  await runBatched(env, statements);
  return {
    version: 1,
    settings: incoming.settings,
    stats: { ...incoming.stats, updatedAt: now },
    forms: incoming.forms,
    verbs: incoming.verbs,
    checkins,
    recentResults: incoming.recentResults,
    wrongBook: incoming.wrongBook,
    wrongBookDeleted: incoming.wrongBookDeleted,
  };
}
