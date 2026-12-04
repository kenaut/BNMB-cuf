-- XP：每局按成绩结算，累计到用户统计；同步设备表记录本设备已上报的 XP 基线，
-- 服务端按增量合并，保证多设备练习不重复计数。

ALTER TABLE user_stats ADD COLUMN xp INTEGER NOT NULL DEFAULT 0;
ALTER TABLE sync_devices ADD COLUMN xp INTEGER NOT NULL DEFAULT 0;
