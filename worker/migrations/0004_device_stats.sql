-- 多设备增量同步：按 (user_id, device_id) 记录每台设备已上报的累计值。
-- 服务端用「本次上报值 - 该设备上次上报值」得到增量，累加到聚合统计，
-- 因此两台设备并发产生的练习量都会保留，而重复上报（重试）不会重复累加。

CREATE TABLE IF NOT EXISTS sync_devices (
  user_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  total_questions INTEGER NOT NULL DEFAULT 0,
  correct_answers INTEGER NOT NULL DEFAULT 0,
  total_sessions INTEGER NOT NULL DEFAULT 0,
  total_elapsed_ms INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, device_id),
  FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS device_form_stats (
  user_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  form_id TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  correct INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, device_id, form_id),
  FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS device_verb_stats (
  user_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  verb_id TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  correct INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, device_id, verb_id),
  FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
);
