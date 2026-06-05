# Moodle Quiz Scraper & Practice Tool

一套用于 Moodle 平台课程测验的工具链：爬取题目答案 → 自动答题辅助 → 离线刷题练习。

## 文件说明

| 文件 | 用途 |
|------|------|
| `spider.py` | 爬虫脚本，自动开启 Moodle 测验试答、随机作答提交后抓取复习页的题目和正确答案 |
| `auto_answer.user.js` | Tampermonkey 油猴脚本，在 Moodle 答题页面自动匹配题库并勾选答案 |
| `quiz_practice.html` | 本地刷题练习工具（需配合 quiz_select.txt / quiz_fill.txt） |
| `quiz_practice_offline.html` | 离线单文件版本，题库数据内嵌，可直接在手机浏览器打开使用 |

## 使用方式

### 爬虫

```bash
pip install requests beautifulsoup4 lxml
```

修改 `spider.py` 中的 `MOODLE_SESSION` 和 `COURSE_ID`，运行即可抓取指定课程中含关键词的测验题目。

### 油猴脚本

安装 Tampermonkey 后导入 `auto_answer.user.js`，修改 `@match` 为目标站点域名。打开测验页后导入爬下来的 txt 题库文件即可自动答题。

### 练习工具

直接浏览器打开 `quiz_practice.html`（需同目录放置题库 txt）或 `quiz_practice_offline.html`（无需额外文件）。

功能：选择题/填空题模式、章节选择、选项随机、错题重做、错题历史记录、断点续练。
