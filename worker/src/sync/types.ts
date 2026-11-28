/** 云同步数据结构（与前端 src/sync/types.ts 保持一致） */

export interface Counter {
  attempts: number;
  correct: number;
}

export interface SettingsData {
  profile: { nickname: string; avatar?: string };
  preferences: {
    showFurigana: boolean;
    showFormLabel: boolean;
    showVerbType: boolean;
    showSpecialTag: boolean;
  };
  practiceMode?: "adventure" | "free";
  theme: "system" | "light" | "dark";
  soundVolume: number;
}

export interface StreakData {
  current: number;
  longest: number;
  lastStudyDate: string | null;
}

export interface StatsData {
  totalQuestions: number;
  correctAnswers: number;
  totalSessions: number;
  totalElapsedMs: number;
  streak: StreakData;
  updatedAt: number;
}

export interface RecentResult {
  /** 稳定 ID：date|elapsedMs|total|correct，用于跨设备去重 */
  id: string;
  date: string;
  totalQuestions: number;
  correctAnswers: number;
  accuracy: number;
  elapsedMs: number;
}

export interface SyncSnapshot {
  version: 1;
  settings: { data: SettingsData; updatedAt: number };
  stats: StatsData;
  forms: Record<string, Counter>;
  verbs: Record<string, Counter>;
  checkins: string[];
  recentResults: RecentResult[];
}

export const MAX_FORMS = 100;
export const MAX_VERBS = 2000;
export const MAX_CHECKINS = 3000;
export const MAX_RECENT_RESULTS = 50;
export const MAX_AVATAR_LENGTH = 200_000;

export function defaultSettings(): SettingsData {
  return {
    profile: { nickname: "学习者" },
    preferences: {
      showFurigana: true,
      showFormLabel: true,
      showVerbType: true,
      showSpecialTag: true,
    },
    theme: "system",
    soundVolume: 0.6,
  };
}

export function emptySnapshot(): SyncSnapshot {
  return {
    version: 1,
    settings: { data: defaultSettings(), updatedAt: 0 },
    stats: {
      totalQuestions: 0,
      correctAnswers: 0,
      totalSessions: 0,
      totalElapsedMs: 0,
      streak: { current: 0, longest: 0, lastStudyDate: null },
      updatedAt: 0,
    },
    forms: {},
    verbs: {},
    checkins: [],
    recentResults: [],
  };
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonNegativeInt(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.floor(value)
    : 0;
}

function clampUnit(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.min(1, Math.max(0, value))
    : fallback;
}

function isDateString(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

/** 校验设置字段并生成规范化对象；结构错误返回 null */
export function parseSettings(raw: unknown): SettingsData | null {
  if (!isRecord(raw)) return null;
  const base = defaultSettings();
  const profile = isRecord(raw.profile) ? raw.profile : {};
  const prefs = isRecord(raw.preferences) ? raw.preferences : {};
  const nickname =
    typeof profile.nickname === "string" ? profile.nickname.trim().slice(0, 24) || "学习者" : "学习者";
  const avatar =
    typeof profile.avatar === "string" &&
    profile.avatar.length > 0 &&
    profile.avatar.length <= MAX_AVATAR_LENGTH
      ? profile.avatar
      : undefined;
  return {
    profile: { nickname, ...(avatar ? { avatar } : {}) },
    preferences: {
      showFurigana:
        typeof prefs.showFurigana === "boolean" ? prefs.showFurigana : base.preferences.showFurigana,
      showFormLabel:
        typeof prefs.showFormLabel === "boolean" ? prefs.showFormLabel : base.preferences.showFormLabel,
      showVerbType:
        typeof prefs.showVerbType === "boolean" ? prefs.showVerbType : base.preferences.showVerbType,
      showSpecialTag:
        typeof prefs.showSpecialTag === "boolean" ? prefs.showSpecialTag : base.preferences.showSpecialTag,
    },
    ...(raw.practiceMode === "adventure" || raw.practiceMode === "free"
      ? { practiceMode: raw.practiceMode }
      : {}),
    theme:
      raw.theme === "light" || raw.theme === "dark" || raw.theme === "system" ? raw.theme : "system",
    soundVolume: clampUnit(raw.soundVolume, base.soundVolume),
  };
}

function parseCounterMap(raw: unknown, maxKeys: number, keyLimit: number): Record<string, Counter> {
  const out: Record<string, Counter> = {};
  if (!isRecord(raw)) return out;
  for (const [key, value] of Object.entries(raw)) {
    if (Object.keys(out).length >= maxKeys) break;
    if (!key || key.length > keyLimit || !isRecord(value)) continue;
    const attempts = nonNegativeInt(value.attempts);
    const correct = Math.min(nonNegativeInt(value.correct), attempts);
    if (attempts === 0 && correct === 0) continue;
    out[key] = { attempts, correct };
  }
  return out;
}

function parseRecentResults(raw: unknown): RecentResult[] {
  if (!Array.isArray(raw)) return [];
  const out: RecentResult[] = [];
  for (const item of raw) {
    if (out.length >= MAX_RECENT_RESULTS) break;
    if (!isRecord(item)) continue;
    if (typeof item.id !== "string" || item.id.length === 0 || item.id.length > 200) continue;
    if (typeof item.date !== "string" || item.date.length > 40) continue;
    out.push({
      id: item.id,
      date: item.date,
      totalQuestions: nonNegativeInt(item.totalQuestions),
      correctAnswers: nonNegativeInt(item.correctAnswers),
      accuracy: clampUnit(item.accuracy, 0),
      elapsedMs: nonNegativeInt(item.elapsedMs),
    });
  }
  return out;
}

/**
 * 解析并规范化客户端上传的快照；结构错误返回 null。
 * updatedAt 会被限制在 [0, now]，避免客户端时钟超前导致永久压过其他设备。
 */
export function parseSnapshot(raw: unknown, now: number): SyncSnapshot | null {
  if (!isRecord(raw) || raw.version !== 1) return null;
  const settingsRaw = isRecord(raw.settings) ? raw.settings : {};
  const data = parseSettings(settingsRaw.data);
  if (!data) return null;
  const statsRaw = isRecord(raw.stats) ? raw.stats : {};
  const streakRaw = isRecord(statsRaw.streak) ? statsRaw.streak : {};
  const clampTime = (value: unknown): number => Math.min(nonNegativeInt(value), now);
  const totalQuestions = nonNegativeInt(statsRaw.totalQuestions);

  return {
    version: 1,
    settings: { data, updatedAt: clampTime(settingsRaw.updatedAt) },
    stats: {
      totalQuestions,
      correctAnswers: Math.min(nonNegativeInt(statsRaw.correctAnswers), totalQuestions),
      totalSessions: nonNegativeInt(statsRaw.totalSessions),
      totalElapsedMs: nonNegativeInt(statsRaw.totalElapsedMs),
      streak: {
        current: nonNegativeInt(streakRaw.current),
        longest: nonNegativeInt(streakRaw.longest),
        lastStudyDate: isDateString(streakRaw.lastStudyDate) ? streakRaw.lastStudyDate : null,
      },
      updatedAt: clampTime(statsRaw.updatedAt),
    },
    forms: parseCounterMap(raw.forms, MAX_FORMS, 100),
    verbs: parseCounterMap(raw.verbs, MAX_VERBS, 100),
    checkins: Array.isArray(raw.checkins)
      ? [...new Set(raw.checkins.filter(isDateString))].sort().slice(0, MAX_CHECKINS)
      : [],
    recentResults: parseRecentResults(raw.recentResults),
  };
}
