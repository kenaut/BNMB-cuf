-- 形辩 / 语法活用 / 当前教材等用户数据的云同步存储。
-- 以单个 JSON payload 保存按设备增量基线、聚合统计、最近成绩及错题本墓碑，
-- 与既有 user_settings / user_stats 的同步语义保持一致。
CREATE TABLE IF NOT EXISTS user_extra_sync (
  user_id TEXT PRIMARY KEY,
  payload TEXT NOT NULL DEFAULT '{}',
  updated_at INTEGER NOT NULL DEFAULT 0,
  FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
);
