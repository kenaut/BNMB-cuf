/**
 * 语法活用题库接口（公开、只读）。
 *
 * 内容存放在独立的 D1 数据库 bnmb-edu 中，不打进前端包；
 * 前端按语法集缓存，离线时可继续使用已缓存的语法集。
 */
import { errorJson, json } from "../lib/http";
import type { Env } from "../types";

interface GrammarSetRow {
  id: string;
  level: string;
  title: string;
  summary: string;
  sort_order: number;
  free: number;
  version: number;
  updated_at: number;
  question_count: number;
}

interface GrammarQuestionRow {
  id: string;
  set_id: string;
  kind: string;
  prompt: string;
  sentence: string;
  verb: string;
  target_form: string;
  choices: string;
  answer: string;
  alternatives: string;
  explanation: string;
  audio_text: string;
  sentence_ruby: string;
  choices_ruby: string;
  answer_ruby: string;
  verb_ruby: string;
  translation: string;
  sort_order: number;
}

/** 语法题库不可用（未绑定 bnmb-edu 或表未初始化） */
function unavailable(): Response {
  return errorJson("grammar_unavailable", 503);
}

/** 安全解析 JSON 数组字段，坏数据不影响整份返回 */
function parseList(raw: string): string[] {
  try {
    const value = JSON.parse(raw) as unknown;
    return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}

/** GET /api/edu/grammar-sets：语法集列表（含题量与版本，供前端缓存校验） */
export async function handleGrammarSetList(env: Env): Promise<Response> {
  if (!env.EDU_DB) return unavailable();
  try {
    const { results } = await env.EDU_DB.prepare(
      `SELECT s.id, s.level, s.title, s.summary, s.sort_order, s.free, s.version, s.updated_at,
              (SELECT COUNT(*) FROM grammar_questions q WHERE q.set_id = s.id) AS question_count
         FROM grammar_sets s
        ORDER BY s.sort_order ASC`,
    ).all<GrammarSetRow>();

    return json({
      sets: (results ?? []).map((row) => ({
        id: row.id,
        level: row.level,
        title: row.title,
        summary: row.summary,
        sortOrder: row.sort_order,
        free: row.free === 1,
        version: row.version,
        updatedAt: row.updated_at,
        questionCount: row.question_count,
      })),
    });
  } catch {
    return unavailable();
  }
}

interface GrammarBookRow {
  id: string;
  title: string;
  level: string;
  description: string;
  sort_order: number;
  free: number;
  version: number;
  updated_at: number;
  chapter_count: number;
  question_count: number;
}

interface GrammarSetRow {
  id: string;
  book_id: string;
  level: string;
  title: string;
  summary: string;
  sort_order: number;
  free: number;
  version: number;
  updated_at: number;
  question_count: number;
}

/** GET /api/edu/grammar-books：书架（书 + 每本书的章节列表） */
export async function handleGrammarBookList(env: Env): Promise<Response> {
  if (!env.EDU_DB) return unavailable();
  try {
    const books = await env.EDU_DB.prepare(
      `SELECT b.id, b.title, b.level, b.description, b.sort_order, b.free, b.version, b.updated_at,
              (SELECT COUNT(*) FROM grammar_sets s WHERE s.book_id = b.id) AS chapter_count,
              (SELECT COUNT(*) FROM grammar_questions q
                 JOIN grammar_sets s ON q.set_id = s.id
                WHERE s.book_id = b.id) AS question_count
         FROM grammar_books b
        ORDER BY b.sort_order ASC, b.id ASC`,
    ).all<GrammarBookRow>();

    const chapters = await env.EDU_DB.prepare(
      `SELECT s.id, s.book_id, s.level, s.title, s.summary, s.sort_order, s.free, s.version, s.updated_at,
              (SELECT COUNT(*) FROM grammar_questions q WHERE q.set_id = s.id) AS question_count
         FROM grammar_sets s
        ORDER BY s.sort_order ASC, s.id ASC`,
    ).all<GrammarSetRow>();

    const byBook = new Map<string, ReturnType<typeof mapChapter>[]>();
    for (const row of chapters.results ?? []) {
      const list = byBook.get(row.book_id) ?? [];
      list.push(mapChapter(row));
      byBook.set(row.book_id, list);
    }

    return json({
      books: (books.results ?? []).map((row) => ({
        id: row.id,
        title: row.title,
        level: row.level,
        description: row.description,
        sortOrder: row.sort_order,
        free: row.free === 1,
        version: row.version,
        updatedAt: row.updated_at,
        chapterCount: row.chapter_count,
        questionCount: row.question_count,
        chapters: byBook.get(row.id) ?? [],
      })),
    });
  } catch {
    return unavailable();
  }
}

function mapChapter(row: GrammarSetRow) {
  return {
    id: row.id,
    bookId: row.book_id,
    level: row.level,
    title: row.title,
    summary: row.summary,
    sortOrder: row.sort_order,
    free: row.free === 1,
    version: row.version,
    updatedAt: row.updated_at,
    questionCount: row.question_count,
  };
}

/** GET /api/edu/grammar-sets/:id：章节详情（含全部题目与解析） */
export async function handleGrammarSetDetail(env: Env, setId: string): Promise<Response> {
  if (!env.EDU_DB) return unavailable();
  try {
    const set = await env.EDU_DB.prepare(
      `SELECT id, level, title, summary, sort_order, free, version, updated_at
         FROM grammar_sets WHERE id = ?`,
    )
      .bind(setId)
      .first<Omit<GrammarSetRow, "question_count">>();
    if (!set) return errorJson("not_found", 404);

    const { results } = await env.EDU_DB.prepare(
      `SELECT id, set_id, kind, prompt, sentence, verb, target_form, choices,
              answer, alternatives, explanation, audio_text,
              sentence_ruby, choices_ruby, answer_ruby, verb_ruby, translation, sort_order
         FROM grammar_questions WHERE set_id = ? ORDER BY sort_order ASC`,
    )
      .bind(setId)
      .all<GrammarQuestionRow>();

    return json({
      set: {
        id: set.id,
        level: set.level,
        title: set.title,
        summary: set.summary,
        sortOrder: set.sort_order,
        free: set.free === 1,
        version: set.version,
        updatedAt: set.updated_at,
      },
      questions: (results ?? []).map((row) => ({
        id: row.id,
        setId: row.set_id,
        kind: row.kind,
        prompt: row.prompt,
        sentence: row.sentence,
        verb: row.verb,
        targetForm: row.target_form,
        choices: parseList(row.choices),
        answer: row.answer,
        alternatives: parseList(row.alternatives),
        explanation: row.explanation,
        audioText: row.audio_text,
        sentenceRuby: row.sentence_ruby,
        choicesRuby: parseList(row.choices_ruby),
        answerRuby: row.answer_ruby,
        verbRuby: row.verb_ruby,
        translation: row.translation,
        sortOrder: row.sort_order,
      })),
    });
  } catch {
    return unavailable();
  }
}
