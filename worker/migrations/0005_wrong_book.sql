-- 错题本云同步：按 (user_id, wrong_key) 唯一存储，
-- wrong_key = verb_id|form|direction，保证同一道题不会重复。
-- wrong_book_deleted 记录用户主动删除的时间戳（墓碑），
-- 用于跨设备同步删除，避免已删除的错题在下次同步时复活。

CREATE TABLE IF NOT EXISTS wrong_book (
  user_id TEXT NOT NULL,
  wrong_key TEXT NOT NULL,
  verb_id TEXT NOT NULL,
  form TEXT NOT NULL,
  direction TEXT NOT NULL,
  kind TEXT NOT NULL,
  wrong_count INTEGER NOT NULL DEFAULT 1,
  last_wrong_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, wrong_key),
  FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS wrong_book_deleted (
  user_id TEXT NOT NULL,
  wrong_key TEXT NOT NULL,
  deleted_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, wrong_key),
  FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
);
