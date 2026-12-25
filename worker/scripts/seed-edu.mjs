#!/usr/bin/env node
/**
 * 把 edu-seed/*.json 中的语法集导入 bnmb-edu（默认本地 D1）。
 *
 * 用法：
 *   node scripts/seed-edu.mjs            # 导入本地库（开发用）
 *   node scripts/seed-edu.mjs --remote   # 导入线上库（需先配置真实 database_id）
 *
 * 脚本只负责“内容 → SQL → drizzle”，题库内容不进入前端打包产物。
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const seedDir = join(root, "edu-seed");
const remote = process.argv.includes("--remote");

/** SQL 字符串转义（单引号翻倍） */
const quote = (value) => `'${String(value ?? "").replace(/'/g, "''")}'`;

const files = readdirSync(seedDir)
  .filter((name) => name.endsWith(".json"))
  .sort();

if (files.length === 0) {
  console.error("edu-seed 目录下没有 JSON 题库文件");
  process.exit(1);
}

/** 同一语法集重复导入时先清空，保证可重复执行 */
const statements = [
  "DELETE FROM grammar_questions;",
  "DELETE FROM grammar_sets;",
  "DELETE FROM grammar_books;",
];
let bookCount = 0;
let setCount = 0;
let questionCount = 0;

for (const file of files) {
  const data = JSON.parse(readFileSync(join(seedDir, file), "utf8"));

  for (const book of data.books ?? []) {
    statements.push(
      `INSERT INTO grammar_books (id, title, level, description, sort_order, free, version, updated_at) VALUES (` +
        [
          quote(book.id),
          quote(book.title),
          quote(book.level),
          quote(book.description ?? ""),
          String(book.sortOrder ?? 0),
          book.free === 0 ? "0" : "1",
          String(book.version ?? 1),
          String(Date.now()),
        ].join(", ") +
        ");",
    );
    bookCount += 1;
  }

  for (const set of data.sets ?? []) {
    const updatedAt = Date.now();
    statements.push(
      `INSERT INTO grammar_sets (id, book_id, level, title, summary, sort_order, free, version, updated_at) VALUES (` +
        [
          quote(set.id),
          quote(set.bookId ?? `bnmb-${String(set.level).toLowerCase()}`),
          quote(set.level),
          quote(set.title),
          quote(set.summary),
          String(set.sortOrder ?? 0),
          set.free === 0 ? "0" : "1",
          String(set.version ?? 1),
          String(updatedAt),
        ].join(", ") +
        ");",
    );
    setCount += 1;

    (set.questions ?? []).forEach((q, index) => {
      const id = `${set.id}-q${String(index + 1).padStart(2, "0")}`;
      statements.push(
        `INSERT INTO grammar_questions (id, set_id, kind, prompt, sentence, verb, target_form, choices, answer, alternatives, explanation, audio_text, sentence_ruby, choices_ruby, answer_ruby, verb_ruby, translation, sort_order) VALUES (` +
          [
            quote(id),
            quote(set.id),
            quote(q.kind),
            quote(q.prompt),
            quote(q.sentence ?? ""),
            quote(q.verb ?? ""),
            quote(q.targetForm ?? ""),
            quote(JSON.stringify(q.choices ?? [])),
            quote(q.answer),
            quote(JSON.stringify(q.alternatives ?? [])),
            quote(q.explanation ?? ""),
            quote(q.audioText ?? ""),
            quote(q.sentenceRuby ?? ""),
            quote(JSON.stringify(q.choicesRuby ?? [])),
            quote(q.answerRuby ?? ""),
            quote(q.verbRuby ?? ""),
            quote(q.translation ?? ""),
            String(index + 1),
          ].join(", ") +
          ");",
      );
      questionCount += 1;
    });
  }
}

mkdirSync(join(root, ".tmp"), { recursive: true });
const sqlPath = join(root, ".tmp", "seed-edu.sql");
writeFileSync(sqlPath, statements.join("\n") + "\n", "utf8");

const args = ["wrangler", "d1", "execute", "EDU_DB", "--file", sqlPath, "--yes"];
if (remote) args.push("--remote");
else args.push("--local");

console.log(
  `导入 ${bookCount} 本书、${setCount} 个章节（语法集）、${questionCount} 道题 → ${remote ? "线上" : "本地"} bnmb-edu`,
);
execFileSync("npx", args, { cwd: root, stdio: "inherit" });
