CREATE TABLE IF NOT EXISTS templates (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL DEFAULT 'slide',
  bg TEXT NOT NULL DEFAULT '#fff7f4',
  ink TEXT NOT NULL DEFAULT '#3d2127',
  accent TEXT NOT NULL DEFAULT '#b61035',
  doc TEXT NOT NULL DEFAULT '',
  doc_name TEXT NOT NULL DEFAULT '',
  media TEXT NOT NULL DEFAULT '',
  sort INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

-- 旧库如果已经有 templates 表，运行时会自动补上 kind/doc/doc_name/media 四列，不需要在这里写 ALTER。
INSERT OR IGNORE INTO templates (id,name,description,kind,bg,ink,accent,doc,doc_name,media,sort,created_at) VALUES
  ('classic','清晰课件','浅底红色重点，适合理科讲解','slide','#fff7f4','#3d2127','#b61035',
   '# 清晰课件\n\n## 适用场景\n理科、通识课的知识点讲解。浅色底、深色字，重点用暗红强调。\n\n## 画面构成\n- 画布 1920×1080（16:9）\n- 背景 #fff7f4，正文 #3d2127\n- 顶部强调条 #b61035，高 4px\n\n## 内容规则\n- 单页正文不超过 40 字\n- 一页只讲一个动作','清晰课件.md','',0,0),
  ('board','课堂板书','墨绿底与暖色文字，适合慢节奏推导','slide','#173e35','#fff3cc','#f7d986',
   '# 课堂板书\n\n## 适用场景\n数学推导、实验复盘这类需要长时间停留的页面。\n\n## 画面构成\n- 画布 1920×1080（16:9）\n- 背景 #173e35，正文 #fff3cc\n- 顶部强调条 #f7d986，高 4px\n\n## 内容规则\n- 单页正文不超过 32 字','课堂板书.md','',1,0),
  ('editorial','知识卡片','蓝色侧栏与大标题，适合概念总结','slide','#edf0fa','#26396d','#3c58a3',
   '# 知识卡片\n\n## 适用场景\n概念总结、章节回顾。左侧色带加大标题。\n\n## 画面构成\n- 画布 1920×1080（16:9）\n- 背景 #edf0fa，正文 #26396d\n- 左侧色带 #3c58a3，宽 23px，通高\n\n## 内容规则\n- 单页正文不超过 34 字\n- 标题不超过 12 字','知识卡片.md','',2,0);
