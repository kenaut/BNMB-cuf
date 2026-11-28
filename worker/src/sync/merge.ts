import type { RecentResult, SyncSnapshot } from "./types";
import { MAX_RECENT_RESULTS } from "./types";

/** 连胜合并：最后学习日期更晚的一方为准；同一天取更大的 current，longest 取最大 */
export function mergeStreak(
  a: SyncSnapshot["stats"]["streak"],
  b: SyncSnapshot["stats"]["streak"],
): SyncSnapshot["stats"]["streak"] {
  const aDate = a.lastStudyDate ?? "";
  const bDate = b.lastStudyDate ?? "";
  const latest = aDate >= bDate ? a : b;
  const sameDay = aDate === bDate;
  return {
    current: sameDay ? Math.max(a.current, b.current) : latest.current,
    longest: Math.max(a.longest, b.longest),
    lastStudyDate: latest.lastStudyDate,
  };
}

/** 最近成绩按稳定 ID 去重，按日期倒序保留最新 N 条 */
export function mergeRecent(a: RecentResult[], b: RecentResult[]): RecentResult[] {
  const byId = new Map<string, RecentResult>();
  for (const item of [...a, ...b]) {
    if (!byId.has(item.id)) byId.set(item.id, item);
  }
  return [...byId.values()]
    .sort((x, y) => (x.date === y.date ? (x.id < y.id ? 1 : -1) : x.date < y.date ? 1 : -1))
    .slice(0, MAX_RECENT_RESULTS);
}
