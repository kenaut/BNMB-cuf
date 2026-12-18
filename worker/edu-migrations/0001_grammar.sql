-- bnmb-edu：语法活用题库（与用户数据分离，独立 D1 数据库）
-- 语法集按级别 / 序号排列；free = 1 表示免费，为后续付费语法集预留。

CREATE TABLE IF NOT EXISTS grammar_sets (
  id TEXT PRIMARY KEY,
  level TEXT NOT NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  sort_order INTEGER NOT NULL,
  free INTEGER NOT NULL DEFAULT 1,
  version INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS grammar_questions (
  id TEXT PRIMARY KEY,
  set_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  prompt TEXT NOT NULL,
  sentence TEXT NOT NULL DEFAULT '',
  verb TEXT NOT NULL DEFAULT '',
  target_form TEXT NOT NULL DEFAULT '',
  choices TEXT NOT NULL DEFAULT '[]',
  answer TEXT NOT NULL,
  alternatives TEXT NOT NULL DEFAULT '[]',
  explanation TEXT NOT NULL,
  audio_text TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL,
  FOREIGN KEY (set_id) REFERENCES grammar_sets(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_grammar_questions_set
  ON grammar_questions (set_id, sort_order);

CREATE INDEX IF NOT EXISTS idx_grammar_sets_level
  ON grammar_sets (level, sort_order);
