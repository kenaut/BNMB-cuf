-- 修正最近成绩的主键：改为 (user_id, id) 复合主键。
-- 原因：稳定 id 只由成绩内容生成，不同用户可能产生相同 id，
-- 单一 id 主键会导致跨用户的成绩被 INSERT OR IGNORE 静默丢弃，破坏数据隔离。

CREATE TABLE IF NOT EXISTS recent_results_new (
  user_id TEXT NOT NULL,
  id TEXT NOT NULL,
  date_label TEXT NOT NULL,
  total_questions INTEGER NOT NULL,
  correct_answers INTEGER NOT NULL,
  accuracy REAL NOT NULL,
  elapsed_ms INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, id),
  FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
);

INSERT OR IGNORE INTO recent_results_new
  (user_id, id, date_label, total_questions, correct_answers, accuracy, elapsed_ms, created_at)
SELECT user_id, id, date_label, total_questions, correct_answers, accuracy, elapsed_ms, created_at
FROM recent_results;

DROP TABLE recent_results;

ALTER TABLE recent_results_new RENAME TO recent_results;

CREATE INDEX IF NOT EXISTS idx_recent_results_user
  ON recent_results (user_id, date_label);
