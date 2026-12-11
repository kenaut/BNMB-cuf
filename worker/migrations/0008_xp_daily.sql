-- 每日 XP：按 (user_id, device_id, stat_date) 记录每台设备在某本地日期累计获得的 XP。
-- stat_date 使用客户端本地日历日期（YYYY-MM-DD），因此日/周/月榜与用户的当地时间一致。
-- 该值在设备上是单调递增的累计值，服务端合并时取较大值，重复上报幂等，
-- 多设备同一天的 XP 由排行榜查询按 user_id 汇总相加。

CREATE TABLE IF NOT EXISTS device_xp_daily (
  user_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  stat_date TEXT NOT NULL,
  xp INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, device_id, stat_date),
  FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_device_xp_daily_date
  ON device_xp_daily (stat_date);
