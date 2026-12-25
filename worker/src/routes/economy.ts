import { errorJson, json, readJsonBody } from "../lib/http";
import { getSessionUser } from "../lib/session";
import type { Env } from "../types";
import {
  checkConjugationAnswer,
  coinsForSession,
  generateChallengeQuestions,
  getVerb,
  type ChallengeItem,
  type RewardMode,
} from "../economy/rules";

const MAKEUP_CARD_PRICE = 1000;
const MAKEUP_ITEM_ID = "makeup_card";
const REPAIR_WINDOW_DAYS = 30;
const CHALLENGE_SIZE = 20;
const CHALLENGE_TTL_MS = 20 * 60 * 1000;
const LEDGER_LIMIT = 100;
const ID_RE = /^[A-Za-z0-9_:.|-]{8,200}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const REWARD_MODES: readonly RewardMode[] = ["conjugation", "classify", "grammar"];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function dateToUtcMs(date: string): number {
  const [y, m, d] = date.split("-").map(Number);
  return Date.UTC(y, m - 1, d);
}

function utcMsToDate(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/** 由完整 checkins 派生当前连胜与最长连胜（补签后权威重算） */
export function streakFromCheckins(checkins: string[]): {
  current: number;
  longest: number;
  lastStudyDate: string | null;
} {
  const dates = [...new Set(checkins)].filter((d) => DATE_RE.test(d)).sort();
  if (dates.length === 0) return { current: 0, longest: 0, lastStudyDate: null };
  let longest = 1;
  let run = 1;
  for (let i = 1; i < dates.length; i += 1) {
    run = dateToUtcMs(dates[i]) - dateToUtcMs(dates[i - 1]) === 86_400_000 ? run + 1 : 1;
    longest = Math.max(longest, run);
  }
  return { current: run, longest, lastStudyDate: dates[dates.length - 1] };
}

async function readWallet(env: Env, userId: string) {
  const row = await env.DB.prepare(
    "SELECT balance, version, updated_at FROM user_wallets WHERE user_id = ?",
  )
    .bind(userId)
    .first<{ balance: number; version: number; updated_at: number }>();
  return {
    balance: row?.balance ?? 0,
    version: row?.version ?? 0,
    updatedAt: row?.updated_at ?? 0,
  };
}

async function readInventory(env: Env, userId: string): Promise<Record<string, number>> {
  const { results } = await env.DB.prepare(
    "SELECT item_id, qty FROM user_inventory WHERE user_id = ?",
  )
    .bind(userId)
    .all<{ item_id: string; qty: number }>();
  const out: Record<string, number> = {};
  for (const row of results ?? []) out[row.item_id] = row.qty;
  return out;
}

async function readCheckins(env: Env, userId: string): Promise<string[]> {
  const { results } = await env.DB.prepare(
    "SELECT study_date FROM checkins WHERE user_id = ? ORDER BY study_date",
  )
    .bind(userId)
    .all<{ study_date: string }>();
  return (results ?? []).map((r) => r.study_date);
}

/** GET /api/economy/wallet：云端权威余额、库存、流水、补签记录与签到日期 */
export async function handleWalletGet(request: Request, env: Env): Promise<Response> {
  const user = await getSessionUser(request, env);
  if (!user) return errorJson("unauthorized", 401);

  const [wallet, inventory, ledgerResult, repairsResult, checkins] = await Promise.all([
    readWallet(env, user.id),
    readInventory(env, user.id),
    env.DB.prepare(
      `SELECT event_id, delta, balance_after, reason, ref_type, ref_id, created_at
       FROM currency_ledger WHERE user_id = ? ORDER BY created_at DESC, event_id DESC LIMIT ?`,
    )
      .bind(user.id, LEDGER_LIMIT)
      .all<{
        event_id: string;
        delta: number;
        balance_after: number;
        reason: string;
        ref_type: string;
        ref_id: string;
        created_at: number;
      }>(),
    env.DB.prepare(
      "SELECT target_date, challenge_id, created_at FROM checkin_repairs WHERE user_id = ? ORDER BY target_date DESC",
    )
      .bind(user.id)
      .all<{ target_date: string; challenge_id: string; created_at: number }>(),
    readCheckins(env, user.id),
  ]);

  return json({
    balance: wallet.balance,
    inventory,
    ledger: (ledgerResult.results ?? []).map((r) => ({
      eventId: r.event_id,
      delta: r.delta,
      balanceAfter: r.balance_after,
      reason: r.reason,
      refType: r.ref_type,
      refId: r.ref_id,
      createdAt: r.created_at,
    })),
    repairs: (repairsResult.results ?? []).map((r) => ({
      targetDate: r.target_date,
      challengeId: r.challenge_id,
      createdAt: r.created_at,
    })),
    checkins,
    streak: streakFromCheckins(checkins),
    serverTime: Date.now(),
  });
}

/** POST /api/economy/reward：服务端重算并发放にま币，按 eventId 幂等 */
export async function handleReward(request: Request, env: Env): Promise<Response> {
  const user = await getSessionUser(request, env);
  if (!user) return errorJson("unauthorized", 401);

  const body = await readJsonBody(request, 16_000);
  if (!isRecord(body)) return errorJson("invalid_payload", 400);
  const eventId = typeof body.eventId === "string" ? body.eventId.trim() : "";
  const mode = typeof body.mode === "string" ? body.mode : "";
  const total = Number(body.total);
  const correct = Number(body.correct);
  if (!ID_RE.test(eventId) || !REWARD_MODES.includes(mode as RewardMode)) {
    return errorJson("invalid_payload", 400);
  }
  if (!Number.isInteger(total) || total <= 0 || total > 1000) return errorJson("invalid_payload", 400);
  if (!Number.isInteger(correct) || correct < 0 || correct > total) {
    return errorJson("invalid_payload", 400);
  }

  const coins = coinsForSession(mode as RewardMode, total, correct);
  const now = Date.now();
  const wallet = await readWallet(env, user.id);
  const expectedVersion = wallet.version + 1;

  if (coins > 0) {
    try {
      const result = await env.DB.batch([
        env.DB.prepare(
          `INSERT INTO user_wallets (user_id, balance, version, updated_at) VALUES (?, ?, 1, ?)
           ON CONFLICT(user_id) DO UPDATE SET
             balance = user_wallets.balance + excluded.balance,
             version = user_wallets.version + 1,
             updated_at = excluded.updated_at
           WHERE user_wallets.version = ?`,
        ).bind(user.id, coins, now, wallet.version),
        env.DB.prepare(
          `INSERT INTO currency_ledger
             (user_id, event_id, delta, balance_after, reason, ref_type, ref_id, created_at)
           SELECT ?, ?, ?, (SELECT balance FROM user_wallets WHERE user_id = ?),
             'practice_reward', 'practice', ?, ?
           WHERE (SELECT version FROM user_wallets WHERE user_id = ?) = ?`,
        ).bind(user.id, eventId, coins, user.id, mode, now, user.id, expectedVersion),
      ]);
      const changed = (result[0]?.meta?.changes ?? 0) > 0;
      if (!changed) {
        // 版本变化（并发）或重复 eventId 回滚整批，重新读取权威余额
        const current = await readWallet(env, user.id);
        return json({ balance: current.balance, coins: 0, duplicate: true });
      }
    } catch {
      // 主键 event_id 冲突：整批回滚，幂等返回当前余额
      const current = await readWallet(env, user.id);
      return json({ balance: current.balance, coins: 0, duplicate: true });
    }
  }

  return json({ balance: (await readWallet(env, user.id)).balance, coins, duplicate: false });
}

/** POST /api/economy/shop/purchase：服务端校验价格与余额，单批原子扣款+发货 */
export async function handleShopPurchase(request: Request, env: Env): Promise<Response> {
  const user = await getSessionUser(request, env);
  if (!user) return errorJson("unauthorized", 401);

  const body = await readJsonBody(request, 16_000);
  if (!isRecord(body)) return errorJson("invalid_payload", 400);
  const itemId = body.itemId;
  const idempotencyKey = typeof body.idempotencyKey === "string" ? body.idempotencyKey.trim() : "";
  if (itemId !== MAKEUP_ITEM_ID || !ID_RE.test(idempotencyKey)) {
    return errorJson("invalid_payload", 400);
  }

  const cached = await env.DB.prepare(
    "SELECT response_json FROM economy_idempotency WHERE user_id = ? AND key = ?",
  )
    .bind(user.id, `purchase:${idempotencyKey}`)
    .first<{ response_json: string }>();
  if (cached) return json(JSON.parse(cached.response_json));

  const now = Date.now();
  const wallet = await readWallet(env, user.id);
  if (wallet.balance < MAKEUP_CARD_PRICE) return errorJson("insufficient_balance", 400);
  const expectedVersion = wallet.version + 1;
  const eventId = `purchase:${idempotencyKey}`;
  const inventoryBefore = await readInventory(env, user.id);
  const responsePayload = JSON.stringify({
    ok: true,
    balance: wallet.balance - MAKEUP_CARD_PRICE,
    inventory: {
      ...inventoryBefore,
      [MAKEUP_ITEM_ID]: (inventoryBefore[MAKEUP_ITEM_ID] ?? 0) + 1,
    },
  });

  try {
    const result = await env.DB.batch([
      env.DB.prepare(
        `UPDATE user_wallets SET balance = balance - ?, version = version + 1, updated_at = ?
         WHERE user_id = ? AND balance >= ? AND version = ?`,
      ).bind(MAKEUP_CARD_PRICE, now, user.id, MAKEUP_CARD_PRICE, wallet.version),
      env.DB.prepare(
        `INSERT INTO user_inventory (user_id, item_id, qty, updated_at)
         SELECT ?, ?, 1, ? WHERE (SELECT version FROM user_wallets WHERE user_id = ?) = ?
         ON CONFLICT(user_id, item_id) DO UPDATE SET qty = user_inventory.qty + 1,
           updated_at = excluded.updated_at`,
      ).bind(user.id, MAKEUP_ITEM_ID, now, user.id, expectedVersion),
      env.DB.prepare(
        `INSERT INTO currency_ledger
           (user_id, event_id, delta, balance_after, reason, ref_type, ref_id, created_at)
         SELECT ?, ?, ?, (SELECT balance FROM user_wallets WHERE user_id = ?),
           'shop_purchase', 'shop', ?, ?
         WHERE (SELECT version FROM user_wallets WHERE user_id = ?) = ?`,
      ).bind(
        user.id,
        eventId,
        -MAKEUP_CARD_PRICE,
        user.id,
        MAKEUP_ITEM_ID,
        now,
        user.id,
        expectedVersion,
      ),
      env.DB.prepare(
        `INSERT INTO economy_idempotency (user_id, key, response_json, created_at)
         SELECT ?, ?, ?, ? WHERE (SELECT version FROM user_wallets WHERE user_id = ?) = ?`,
      ).bind(user.id, `purchase:${idempotencyKey}`, responsePayload, now, user.id, expectedVersion),
    ]);
    const changed = (result[0]?.meta?.changes ?? 0) > 0;
    if (!changed) return errorJson("conflict_retry", 409);
  } catch {
    return errorJson("conflict_retry", 409);
  }

  return json({
    ok: true,
    balance: (await readWallet(env, user.id)).balance,
    inventory: await readInventory(env, user.id),
  });
}

/** POST /api/economy/repair/challenge：服务端按已解锁形态生成 20 题挑战 */
export async function handleRepairStart(request: Request, env: Env): Promise<Response> {
  const user = await getSessionUser(request, env);
  if (!user) return errorJson("unauthorized", 401);

  const body = await readJsonBody(request, 16_000);
  if (!isRecord(body)) return errorJson("invalid_payload", 400);
  const targetDate = typeof body.targetDate === "string" ? body.targetDate.trim() : "";
  const today = utcMsToDate(Date.now());
  if (!DATE_RE.test(targetDate)) return errorJson("invalid_date", 400);
  const ageDays = Math.round((dateToUtcMs(today) - dateToUtcMs(targetDate)) / 86_400_000);
  if (ageDays < 1 || ageDays > REPAIR_WINDOW_DAYS) return errorJson("date_out_of_range", 400);

  const existing = await env.DB.prepare(
    "SELECT study_date FROM checkins WHERE user_id = ? AND study_date = ?",
  )
    .bind(user.id, targetDate)
    .first();
  if (existing) return errorJson("already_checked_in", 409);
  const repaired = await env.DB.prepare(
    "SELECT target_date FROM checkin_repairs WHERE user_id = ? AND target_date = ?",
  )
    .bind(user.id, targetDate)
    .first();
  if (repaired) return errorJson("already_repaired", 409);

  const active = await env.DB.prepare(
    `SELECT id FROM checkin_repair_challenges
     WHERE user_id = ? AND target_date = ? AND status = 'in_progress' AND expires_at > ?`,
  )
    .bind(user.id, targetDate, Date.now())
    .first<{ id: string }>();
  if (active) return errorJson("challenge_in_progress", 409);

  const inventory = await readInventory(env, user.id);
  if ((inventory[MAKEUP_ITEM_ID] ?? 0) < 1) return errorJson("no_makeup_card", 400);

  const [formResult, settingsRow] = await Promise.all([
    env.DB.prepare("SELECT form_id, correct FROM form_stats WHERE user_id = ?")
      .bind(user.id)
      .all<{ form_id: string; correct: number }>(),
    env.DB.prepare("SELECT data FROM user_settings WHERE user_id = ?")
      .bind(user.id)
      .first<{ data: string }>(),
  ]);
  const formStats: Record<string, { correct: number }> = {};
  for (const row of formResult.results ?? []) formStats[row.form_id] = { correct: row.correct };
  let practiceMode: string | undefined;
  try {
    const data = settingsRow?.data ? JSON.parse(settingsRow.data) : {};
    if (data.practiceMode === "free" || data.practiceMode === "adventure") {
      practiceMode = data.practiceMode;
    }
  } catch {
    /* 忽略损坏设置 */
  }

  const challengeId = crypto.randomUUID();
  let specs;
  try {
    specs = generateChallengeQuestions(formStats, practiceMode, challengeId, CHALLENGE_SIZE);
  } catch {
    return errorJson("challenge_unavailable", 400);
  }
  const items: ChallengeItem[] = specs.map(({ verbId, form, direction, kind }) => ({
    verbId,
    form,
    direction,
    kind,
  }));
  const answers = specs.map(({ verbId, direction, answer }) =>
    direction === "reverse" ? getVerb(verbId)!.kana : answer.kana,
  );
  const now = Date.now();
  const expiresAt = now + CHALLENGE_TTL_MS;
  await env.DB.prepare(
    `INSERT INTO checkin_repair_challenges
       (id, user_id, target_date, status, questions, answers, expires_at, created_at)
     VALUES (?, ?, ?, 'in_progress', ?, ?, ?, ?)`,
  )
    .bind(challengeId, user.id, targetDate, JSON.stringify(items), JSON.stringify(answers), expiresAt, now)
    .run();

  return json({ challengeId, targetDate, items, expiresAt });
}

/** POST /api/economy/repair/complete：校验 20 题全对后原子扣卡并补签 */
export async function handleRepairComplete(request: Request, env: Env): Promise<Response> {
  const user = await getSessionUser(request, env);
  if (!user) return errorJson("unauthorized", 401);

  const body = await readJsonBody(request, 16_000);
  if (!isRecord(body)) return errorJson("invalid_payload", 400);
  const challengeId = typeof body.challengeId === "string" ? body.challengeId.trim() : "";
  const answers = Array.isArray(body.answers)
    ? body.answers.filter((a): a is string => typeof a === "string")
    : [];
  if (!ID_RE.test(challengeId)) return errorJson("invalid_payload", 400);

  const challenge = await env.DB.prepare(
    `SELECT id, target_date, status, questions, answers, expires_at
     FROM checkin_repair_challenges WHERE id = ? AND user_id = ?`,
  )
    .bind(challengeId, user.id)
    .first<{
      id: string;
      target_date: string;
      status: string;
      questions: string;
      answers: string;
      expires_at: number;
    }>();
  if (!challenge || challenge.status !== "in_progress" || challenge.expires_at <= Date.now()) {
    return errorJson("challenge_expired", 409);
  }
  if (answers.length !== CHALLENGE_SIZE) return errorJson("invalid_answers", 400);

  const items = JSON.parse(challenge.questions) as ChallengeItem[];
  const correctAnswers = JSON.parse(challenge.answers) as string[];
  const allCorrect = items.every((item, i) => {
    const verb = getVerb(item.verbId);
    if (!verb) return false;
    const expected =
      item.direction === "reverse" ? { kanji: verb.kanji, kana: verb.kana } : undefined;
    return checkConjugationAnswer(
      answers[i],
      expected ?? { kanji: correctAnswers[i], kana: correctAnswers[i] },
    );
  });

  const now = Date.now();
  if (!allCorrect) {
    await env.DB.prepare(
      "UPDATE checkin_repair_challenges SET status = 'failed', completed_at = ? WHERE id = ? AND status = 'in_progress'",
    )
      .bind(now, challengeId)
      .run();
    return json({ ok: false, reason: "challenge_failed" });
  }

  const idempotencyKey = `repair:${challengeId}`;
  const cached = await env.DB.prepare(
    "SELECT response_json FROM economy_idempotency WHERE user_id = ? AND key = ?",
  )
    .bind(user.id, idempotencyKey)
    .first<{ response_json: string }>();
  if (cached) return json(JSON.parse(cached.response_json));

  const inventory = await readInventory(env, user.id);
  const cardQty = inventory[MAKEUP_ITEM_ID] ?? 0;
  if (cardQty < 1) return errorJson("no_makeup_card", 400);

  const existingCheckins = await readCheckins(env, user.id);
  const streak = streakFromCheckins([...existingCheckins, challenge.target_date]);
  const responsePayload = JSON.stringify({
    ok: true,
    targetDate: challenge.target_date,
    streak,
  });

  try {
    await env.DB.batch([
      env.DB.prepare(
        `UPDATE user_inventory SET qty = qty - 1, updated_at = ?
         WHERE user_id = ? AND item_id = ? AND qty = ? AND qty >= 1`,
      ).bind(now, user.id, MAKEUP_ITEM_ID, cardQty),
      env.DB.prepare(
        `UPDATE checkin_repair_challenges SET status = 'succeeded', completed_at = ?
         WHERE id = ? AND status = 'in_progress'`,
      ).bind(now, challengeId),
      env.DB.prepare(
        "INSERT OR IGNORE INTO checkins (user_id, study_date, created_at) VALUES (?, ?, ?)",
      ).bind(user.id, challenge.target_date, now),
      env.DB.prepare(
        "INSERT INTO checkin_repairs (user_id, target_date, challenge_id, created_at) VALUES (?, ?, ?, ?)",
      ).bind(user.id, challenge.target_date, challengeId, now),
      env.DB.prepare(
        `INSERT INTO user_stats
           (user_id, streak_current, streak_longest, last_study_date, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET
           streak_current = excluded.streak_current,
           streak_longest = excluded.streak_longest,
           last_study_date = excluded.last_study_date,
           updated_at = excluded.updated_at`,
      ).bind(
        user.id,
        streak.current,
        streak.longest,
        streak.lastStudyDate,
        now,
      ),
      env.DB.prepare(
        `INSERT INTO economy_idempotency (user_id, key, response_json, created_at)
         SELECT ?, ?, ?, ? WHERE (SELECT qty FROM user_inventory WHERE user_id = ? AND item_id = ?) = ?`,
      ).bind(
        user.id,
        idempotencyKey,
        responsePayload,
        now,
        user.id,
        MAKEUP_ITEM_ID,
        cardQty - 1,
      ),
    ]);
  } catch {
    return errorJson("conflict_retry", 409);
  }

  return json({
    ok: true,
    targetDate: challenge.target_date,
    streak,
    inventory: await readInventory(env, user.id),
    checkins: await readCheckins(env, user.id),
  });
}

/** POST /api/economy/repair/abandon：失败/中途退出不扣卡 */
export async function handleRepairAbandon(request: Request, env: Env): Promise<Response> {
  const user = await getSessionUser(request, env);
  if (!user) return errorJson("unauthorized", 401);

  const body = await readJsonBody(request, 16_000);
  if (!isRecord(body)) return errorJson("invalid_payload", 400);
  const challengeId = typeof body.challengeId === "string" ? body.challengeId.trim() : "";
  if (!ID_RE.test(challengeId)) return errorJson("invalid_payload", 400);

  await env.DB.prepare(
    "UPDATE checkin_repair_challenges SET status = 'abandoned', completed_at = ? WHERE id = ? AND user_id = ? AND status = 'in_progress'",
  )
    .bind(Date.now(), challengeId, user.id)
    .run();
  return json({ ok: true });
}
