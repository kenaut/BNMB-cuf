import { errorJson, json, readJsonBody } from "../lib/http";
import { parseSensitiveWords } from "../lib/sensitive";
import { getSessionUser } from "../lib/session";
import type { Env } from "../types";
import { loadDeviceBaseline, loadSnapshot, mergeAndSave, replaceAndSave } from "../sync/store";
import { isRecord, parseSnapshot } from "../sync/types";

/** 设备标识：由客户端生成并持久化，用于按设备计算增量 */
const DEVICE_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;

/**
 * GET /api/sync：下载当前用户的完整云端快照。
 * 可选 ?deviceId=：同时返回该设备上次上报的累计值（基线），
 * 供账号切换时把本机贡献值重置/叠加到正确起点。
 */
export async function handleSyncGet(request: Request, env: Env): Promise<Response> {
  const user = await getSessionUser(request, env);
  if (!user) return errorJson("unauthorized", 401);

  const snapshot = await loadSnapshot(env, user.id);
  const deviceId = new URL(request.url).searchParams.get("deviceId");
  if (!deviceId) return json({ snapshot, serverTime: Date.now() });
  if (!DEVICE_ID_RE.test(deviceId)) return errorJson("invalid_device", 400);

  const baseline = await loadDeviceBaseline(env, user.id, deviceId);
  return json({
    snapshot,
    serverTime: Date.now(),
    deviceBaseline: {
      totalQuestions: baseline.stats.totalQuestions,
      correctAnswers: baseline.stats.correctAnswers,
      totalSessions: baseline.stats.totalSessions,
      totalElapsedMs: baseline.stats.totalElapsedMs,
      xp: baseline.stats.xp,
      xpDaily: baseline.xpDaily,
      forms: baseline.forms,
      verbs: baseline.verbs,
      classify: baseline.classify,
      grammar: baseline.grammar,
    },
  });
}

/**
 * PUT /api/sync：上传设备本地的累计值，服务端按设备增量累加到云端并返回聚合快照。
 * mode === "replace" 时改为「保留本地」覆盖：用上传快照替换云端对应数据（仅用户确认后使用）。
 * 服务端只信任会话中的 user_id，请求体里的任何用户标识都会被忽略。
 */
export async function handleSyncPut(request: Request, env: Env): Promise<Response> {
  const user = await getSessionUser(request, env);
  if (!user) return errorJson("unauthorized", 401);

  const body = await readJsonBody(request, 3_000_000);
  if (!isRecord(body)) return errorJson("invalid_payload", 400);
  const deviceId = typeof body.deviceId === "string" ? body.deviceId : "";
  if (!DEVICE_ID_RE.test(deviceId)) return errorJson("invalid_device", 400);
  const snapshot = parseSnapshot(
    body.snapshot,
    Date.now(),
    parseSensitiveWords(env.SENSITIVE_WORDS),
  );
  if (!snapshot) return errorJson("invalid_payload", 400);

  const merged =
    body.mode === "replace"
      ? await replaceAndSave(env, user.id, deviceId, snapshot)
      : await mergeAndSave(env, user.id, deviceId, snapshot);
  return json({ snapshot: merged, serverTime: Date.now() });
}
