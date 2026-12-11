-- 最近成绩逐题明细（JSON）：用于回看题目、用户作答与正确答案
ALTER TABLE recent_results ADD COLUMN details TEXT;
