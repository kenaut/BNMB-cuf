/**
 * 用户名 / 昵称敏感词过滤（服务端权威防线）。
 *
 * 词库不写入源码，由 Worker 环境变量 / Secret SENSITIVE_WORDS 提供
 * （逗号或换行分隔），未配置时不拦截。
 */

/** 解析词库：逗号 / 分号 / 换行分隔，去重去空 */
export function parseSensitiveWords(raw?: string): string[] {
  if (!raw) return [];
  return [
    ...new Set(
      raw
        .split(/[\n,，;；]+/)
        .map((word) => word.trim())
        .filter(Boolean),
    ),
  ];
}

/** 归一化：全角转半角、转小写、去掉空白与常见分隔符 */
export function normalizeForFilter(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s\u3000._\-·・*]+/g, "");
}

/** 是否包含敏感词（子串匹配，已做归一化）；未配置词库时始终返回 false */
export function containsSensitiveWord(
  text: string,
  words: readonly string[],
): boolean {
  if (!text || words.length === 0) return false;
  const normalized = normalizeForFilter(text);
  return words.some((word) => {
    const target = normalizeForFilter(word);
    return target !== "" && normalized.includes(target);
  });
}
