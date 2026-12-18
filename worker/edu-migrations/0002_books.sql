-- 语法书架：语法集（章节）归属于一本“书”，用户像选书一样选择教材
CREATE TABLE IF NOT EXISTS grammar_books (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  level TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL,
  free INTEGER NOT NULL DEFAULT 1,
  version INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL
);

-- 章节（原语法集）归属的书；已有的 N5 章节归入《变にまびJLPT-N5级动词语法》
ALTER TABLE grammar_sets ADD COLUMN book_id TEXT NOT NULL DEFAULT '';
UPDATE grammar_sets SET book_id = 'bnmb-n5' WHERE book_id = '';

CREATE INDEX IF NOT EXISTS idx_grammar_sets_book ON grammar_sets (book_id, sort_order);
CREATE INDEX IF NOT EXISTS idx_grammar_books_order ON grammar_books (sort_order);
