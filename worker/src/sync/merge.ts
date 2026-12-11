import type { RecentResult, SyncSnapshot, WrongBookEntry } from "./types";
import { MAX_RECENT_RESULTS, MAX_WRONG_BOOK, MAX_WRONG_BOOK_DELETED } from "./types";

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

/**
 * 错题本跨设备合并：
 * - 有效条目按 key 取并集，错误次数与最近错误时间取较大值（幂等，不重复累加）；
 * - 删除墓碑优先于更早的错题记录，避免已删除的题复活；
 * - 删除后再次答错（lastWrongAt 晚于删除时间）会重新收录并清除墓碑。
 */
export function mergeWrongBook(
  currentEntries: WrongBookEntry[],
  currentDeleted: Record<string, number>,
  incomingEntries: WrongBookEntry[],
  incomingDeleted: Record<string, number>,
): { entries: WrongBookEntry[]; deleted: Record<string, number> } {
  const entries = new Map(currentEntries.map((e) => [e.id, { ...e }]));
  const deleted: Record<string, number> = { ...currentDeleted };

  for (const incoming of incomingEntries) {
    const removedAt = deleted[incoming.id];
    if (removedAt !== undefined && removedAt >= incoming.lastWrongAt) continue;
    delete deleted[incoming.id];
    const prev = entries.get(incoming.id);
    entries.set(incoming.id, {
      ...incoming,
      wrongCount: prev ? Math.max(prev.wrongCount, incoming.wrongCount) : incoming.wrongCount,
      lastWrongAt: prev
        ? Math.max(prev.lastWrongAt, incoming.lastWrongAt)
        : incoming.lastWrongAt,
    });
  }

  for (const [id, removedAt] of Object.entries(incomingDeleted)) {
    const current = entries.get(id);
    if (current && current.lastWrongAt > removedAt) continue;
    entries.delete(id);
    deleted[id] = Math.max(deleted[id] ?? 0, removedAt);
  }

  const entryList = [...entries.values()]
    .sort((a, b) => b.lastWrongAt - a.lastWrongAt)
    .slice(0, MAX_WRONG_BOOK);
  const deletedList = Object.entries(deleted)
    .sort((a, b) => a[1] - b[1])
    .slice(-MAX_WRONG_BOOK_DELETED);
  return { entries: entryList, deleted: Object.fromEntries(deletedList) };
}

/** 最近成绩按稳定 ID 去重，优先保留带逐题明细的记录，按日期倒序保留最新 N 条 */
export function mergeRecent(a: RecentResult[], b: RecentResult[]): RecentResult[] {
  const byId = new Map<string, RecentResult>();
  for (const item of [...a, ...b]) {
    const prev = byId.get(item.id);
    if (!prev) {
      byId.set(item.id, item);
    } else if (!prev.details?.length && item.details?.length) {
      byId.set(item.id, item);
    }
  }
  return [...byId.values()]
    .sort((x, y) => (x.date === y.date ? (x.id < y.id ? 1 : -1) : x.date < y.date ? 1 : -1))
    .slice(0, MAX_RECENT_RESULTS);
}
