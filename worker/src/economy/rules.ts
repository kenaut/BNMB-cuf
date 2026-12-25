/**
 * にま币经济规则与补签挑战出题（服务端权威）。
 * 复用前端纯领域模块 conjugate 与动词词库，避免两套活用规则漂移。
 */
import {
  conjugate,
  CONJUGATABLE_FORMS,
  type ConjugatableFormId,
} from "../../../src/domain/conjugate";
import type { ConjugatedForm, Verb, VerbBank } from "../../../src/domain/types";
import verbsData from "../../../src/data/verbs.json";

export type RewardMode = "conjugation" | "classify" | "grammar";
export type QuestionDirection = "forward" | "reverse";
export type QuestionKind = "choice" | "input";

const VERBS: Verb[] = (verbsData as VerbBank).verbs;
const VERB_BY_ID = new Map(VERBS.map((v) => [v.id, v]));

export function getVerb(id: string): Verb | undefined {
  return VERB_BY_ID.get(id);
}

/** 与前端 src/training/xp.ts 保持一致 */
export function xpForSession(total: number, correct: number): number {
  const t = Math.max(0, Math.floor(total));
  if (t === 0) return 0;
  const c = Math.min(t, Math.max(0, Math.floor(correct)));
  return 10 + c * 10 + (c === t ? 30 : 0);
}

export function xpForMode(mode: RewardMode, total: number, correct: number): number {
  const base = xpForSession(total, correct);
  return mode === "classify" ? Math.floor(base * 0.5) : base;
}

/** にま币 = XP × 正确率 × 0.25，四舍五入取整 */
export function coinsForSession(mode: RewardMode, total: number, correct: number): number {
  const t = Math.max(0, Math.floor(total));
  if (t === 0) return 0;
  const c = Math.min(t, Math.max(0, Math.floor(correct)));
  const xp = xpForMode(mode, t, c);
  return Math.round(xp * (c / t) * 0.25);
}

const FORM_BATCHES: readonly (readonly ConjugatableFormId[])[] = [
  ["masu", "nai", "te", "ta"],
  ["potential", "volitional", "imperative", "conditional"],
  ["passive", "causative", "causative_passive"],
];
const FORM_MASTERY_CORRECT = 5;

/** 按服务端 form_stats 计算已解锁形态（闯关模式） */
export function unlockedForms(
  formStats: Record<string, { correct: number }>,
  practiceMode: string | undefined,
): ConjugatableFormId[] {
  if (practiceMode === "free") return [...CONJUGATABLE_FORMS];
  const unlocked: ConjugatableFormId[] = [];
  for (const batch of FORM_BATCHES) {
    unlocked.push(...batch);
    if (!batch.every((f) => (formStats[f]?.correct ?? 0) >= FORM_MASTERY_CORRECT)) break;
  }
  return unlocked;
}

export interface ChallengeItem {
  verbId: string;
  form: ConjugatableFormId;
  direction: QuestionDirection;
  kind: QuestionKind;
}

export interface ChallengeQuestionSpec extends ChallengeItem {
  /** 服务端保存的标准答案（绝不下发给客户端） */
  answer: ConjugatedForm;
}

/** 确定性 shuffle，避免客户端预测题目 */
function seededShuffle<T>(items: T[], seed: number): T[] {
  const arr = [...items];
  let state = seed >>> 0;
  const next = () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x100000000;
  };
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = Math.floor(next() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

export function hashSeed(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** 生成 20 道仅使用已解锁形态的补签挑战题 */
export function generateChallengeQuestions(
  formStats: Record<string, { correct: number }>,
  practiceMode: string | undefined,
  challengeId: string,
  count = 20,
): ChallengeQuestionSpec[] {
  const forms = unlockedForms(formStats, practiceMode);
  const combos: ChallengeItem[] = [];
  for (const verb of VERBS) {
    for (const form of forms) {
      combos.push({ verbId: verb.id, form, direction: "forward", kind: "choice" });
      combos.push({ verbId: verb.id, form, direction: "reverse", kind: "input" });
    }
  }
  if (combos.length < count) {
    throw new Error("可用题目不足，无法生成补签挑战");
  }
  const picked = seededShuffle(combos, hashSeed(challengeId)).slice(0, count);
  return picked.map((item) => {
    const verb = VERB_BY_ID.get(item.verbId)!;
    const answer =
      item.direction === "reverse"
        ? { kanji: verb.kanji, kana: verb.kana }
        : conjugate(verb, item.form);
    return { ...item, answer };
  });
}

/** 与前端 src/quiz/quiz.ts checkAnswer 一致：汉字或假名均可 */
export function checkConjugationAnswer(input: string, answer: ConjugatedForm): boolean {
  const normalized = input.replace(/[\s\u3000]+/g, "");
  return normalized === answer.kanji || normalized === answer.kana;
}
