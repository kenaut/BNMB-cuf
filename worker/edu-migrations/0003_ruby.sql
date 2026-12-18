-- 活用题振假名：题库只存汉字文本，注音单独存一份，前端按「显示振假名」偏好渲染
-- 格式：漢字(かな)，如 私(わたし)は先生(せんせい)に作文(さくぶん)を（　）。
ALTER TABLE grammar_questions ADD COLUMN sentence_ruby TEXT NOT NULL DEFAULT '';
ALTER TABLE grammar_questions ADD COLUMN choices_ruby TEXT NOT NULL DEFAULT '[]';
ALTER TABLE grammar_questions ADD COLUMN answer_ruby TEXT NOT NULL DEFAULT '';
ALTER TABLE grammar_questions ADD COLUMN verb_ruby TEXT NOT NULL DEFAULT '';
