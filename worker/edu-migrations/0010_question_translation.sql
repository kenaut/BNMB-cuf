-- 语法活用题目增加中文句意（不泄露填空答案）
ALTER TABLE grammar_questions ADD COLUMN translation TEXT NOT NULL DEFAULT '';
