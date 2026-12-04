-- 关注关系：follower_id 关注 following_id。
-- 互相关注即为好友（双向关注），无需单独的好友表。
-- 联合主键保证同一对用户只保留一条关注记录，重复关注幂等。

CREATE TABLE IF NOT EXISTS follows (
  follower_id TEXT NOT NULL,
  following_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (follower_id, following_id),
  CHECK (follower_id <> following_id),
  FOREIGN KEY (follower_id) REFERENCES users (id) ON DELETE CASCADE,
  FOREIGN KEY (following_id) REFERENCES users (id) ON DELETE CASCADE
);

-- 查询粉丝列表（谁关注了我）
CREATE INDEX IF NOT EXISTS idx_follows_following ON follows (following_id);
