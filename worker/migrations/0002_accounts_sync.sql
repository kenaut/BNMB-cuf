-- 账号系统与云同步数据结构
-- 说明：所有用户数据表均通过 user_id 外键关联 users，并启用级联删除。

-- 用户名大小写不敏感唯一（防止 Alice / alice 重复注册）
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username_nocase
  ON users (username COLLATE NOCASE);

-- 登录/注册频率限制记录（按窗口期查询，定期清理）
CREATE TABLE IF NOT EXISTS auth_attempts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  username TEXT NOT NULL DEFAULT '',
  ip TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_auth_attempts_lookup
  ON auth_attempts (kind, username, ip, created_at);

-- 用户设置（资料、偏好、主题、音量、练习模式）：整体 JSON 保存
CREATE TABLE IF NOT EXISTS user_settings (
  user_id TEXT PRIMARY KEY,
  data TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
);

-- 学习总量与连胜（结构化字段，便于合并与统计）
CREATE TABLE IF NOT EXISTS user_stats (
  user_id TEXT PRIMARY KEY,
  total_questions INTEGER NOT NULL DEFAULT 0,
  correct_answers INTEGER NOT NULL DEFAULT 0,
  total_sessions INTEGER NOT NULL DEFAULT 0,
  total_elapsed_ms INTEGER NOT NULL DEFAULT 0,
  streak_current INTEGER NOT NULL DEFAULT 0,
  streak_longest INTEGER NOT NULL DEFAULT 0,
  last_study_date TEXT,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
);

-- 分形态统计
CREATE TABLE IF NOT EXISTS form_stats (
  user_id TEXT NOT NULL,
  form_id TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  correct INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, form_id),
  FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
);

-- 分动词统计（弱项分析）
CREATE TABLE IF NOT EXISTS verb_stats (
  user_id TEXT NOT NULL,
  verb_id TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  correct INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, verb_id),
  FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
);

-- 签到记录（每用户每日最多一条，天然去重）
CREATE TABLE IF NOT EXISTS checkins (
  user_id TEXT NOT NULL,
  study_date TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, study_date),
  FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
);

-- 最近训练成绩（稳定 id 用于跨设备去重）
CREATE TABLE IF NOT EXISTS recent_results (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  date_label TEXT NOT NULL,
  total_questions INTEGER NOT NULL,
  correct_answers INTEGER NOT NULL,
  accuracy REAL NOT NULL,
  elapsed_ms INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_recent_results_user
  ON recent_results (user_id, date_label);
