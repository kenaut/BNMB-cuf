# BNMB（变にまび）

开源的日语动词活用训练工具，类似多邻国的动词变形练习。纯前端静态应用，无需后端与账号，打开网页即可开始练习。

## 功能特性

- **12 种活用形**：辞书形、ます形、ない形、て形、た形、可能形、意向形、命令形、条件形（ば）、受身形、使役形、使役受身形
- **完整动词分类支持**：五段动词、一段动词、サ变（する）、カ变（来る），以及 行く／ある 等不规则变化
- **双向出题**：正向（辞书形 → 目标活用形）与逆向（活用形 → 还原辞书形）
- **两种题型**：填空题（支持汉字／假名作答，兼容日语 IME 输入）与四选一选择题（干扰项优先取同一动词的其他形态）
- **形态分批解锁**：初始开放 ます・ない・て・た 四形；某形态累计答对 ≥5 次且当前批次全部掌握后，依次解锁「可能・意向・命令・条件」与「受身・使役・使役受身」
- **训练回合**：每回合 10 题、组合空间洗牌不重复、HUD 实时显示题数／用时／正确数、结果页统计正确率与平均每题用时
- **自选变形练习**：自由组合形态开练，支持计分训练与不计分自由练习；可按 JLPT 等级（N5–N1）与动词形态筛选出题范围
- **做题偏好**：可分别开关振假名、形态标签、动词类型与特例标签（行く／ある 等）显示
- **个性与外观**：8 个内置 SVG 头像或上传本地图片（自动居中裁剪压缩为 128×128）；跟随系统／浅色／深色三态主题；统一 160ms 缓动动画，并尊重系统「减少动态效果」设置
- **提示音**：答对、答错、回合完成三种音效由 Web Audio 实时合成，无需加载音频文件，音量可调并可试听
- **TTS 朗读**：自带 Key 接入语音合成服务，自动朗读题面与答对答案，支持手动重播与音量调节（见下方「语音朗读」）
- **学习教程**：内置动词三分类讲解、12 形态活用速查表（示例由活用引擎实时计算）与配套视频
- **词库 597 词**：覆盖 JLPT N5–N1，汉字上方自动标注振假名
- **学习统计**：总体进度、分形态正确率、弱项动词 Top5、最近成绩、火花连胜（连续学习天数）
- **本地持久化**：进度存储于 localStorage（key：`bnmb-progress`），支持导出／导入 JSON 备份与清除数据；存档损坏或版本不兼容时自动降级为默认数据，不会白屏

## 平台

- **Web 版**：当前仓库，基于 React + TypeScript + Vite，部署于 Cloudflare Pages
- **Android 版**：[kenaut/BNMB-android](https://github.com/kenaut/BNMB-android)

## 技术栈

- React 18 + TypeScript + Vite，零运行时第三方依赖
- Vitest 单元测试（200 个用例、17 个测试文件，覆盖活用引擎、振假名、出题、会话、持久化、连胜、主题、音频与 TTS 等）
- Cloudflare Pages 静态托管

## 本地开发

```bash
npm install
npm run dev      # 启动开发服务器
npm test         # 运行全部单元测试
npm run build    # 类型检查并构建生产版本（输出 dist/）
```

## Cloudflare Pages 部署

仓库包含 `wrangler.toml` 和 `.github/workflows/deploy.yml`，可通过 GitHub Actions 自动部署。

### GitHub Actions 自动部署

1. 在 Cloudflare Pages 创建名为 `bnmb-cuf` 的项目，生产分支设为 `main`。
2. 创建具有 **Account → Cloudflare Pages → Edit** 权限的 API Token。
3. 在 GitHub 仓库的 **Settings → Secrets and variables → Actions** 中添加：
   - `CLOUDFLARE_API_TOKEN`：上一步创建的 API Token。
   - `CLOUDFLARE_ACCOUNT_ID`：Cloudflare 账户 ID。
4. 推送到 `main`，工作流会自动安装依赖、运行测试、构建并部署；也可在 Actions 页面手动触发。

如果修改了 Cloudflare 项目名称，需要同步修改 `wrangler.toml` 和工作流中的 `bnmb-cuf`。

### Cloudflare Pages Git 集成

也可以直接在 Cloudflare Pages 中连接当前 Git 仓库，并使用以下构建设置：

- 框架预设：`Vite`
- 构建命令：`npm run build`
- 构建输出目录：`dist`
- Node.js 版本：`20`（可在环境变量中设置 `NODE_VERSION=20`）

应用无需后端环境变量。学习进度保存在浏览器 localStorage 中；`public/_redirects` 会为前端页面提供 SPA 回退。

## 词库维护

动词统一存放于 [`src/data/verbs.json`](src/data/verbs.json)，一行一个动词：

```json
{ "id": "kaku", "kanji": "書く", "kana": "かく", "meaning": "写", "type": "godan", "level": "N5" }
```

`type` 取值为 `godan`（五段）／`ichidan`（一段）／`suru`（サ变）／`kuru`（カ变）。新增动词直接追加到 `verbs` 数组后运行 `npm test`，数据完整性测试会自动校验 id 唯一性、类型与词尾自洽、送假名对齐以及全部 12 种形态可正确活用。

## 语音朗读（TTS）

浏览器内置语音在不同设备上差异很大（部分 Android 设备没有日语语音包），因此朗读采用「自带 Key 接入」模式：在 设置 → AI 接入 → 朗读（TTS） 中选择服务商、填入 API Key，点击「测试并启用」通过后，做题页才会出现朗读按钮。

支持的协议与服务商预设：

| 服务商 | 协议 | 说明 |
| --- | --- | --- |
| OpenAI / 任意兼容接口 | `POST /audio/speech` | 默认 `tts-1` + `alloy`，任何兼容服务改地址即可 |
| 硅基流动 SiliconFlow | OpenAI 兼容 | `CosyVoice2-0.5B`，国内直连、注册赠送额度 |
| DeepInfra | OpenAI 兼容 | `Kokoro-82M`，日语音色 `jf_alpha`，成本极低 |
| OpenRouter | OpenAI 兼容 | 一个 Key 切换多家语音模型 |
| Groq（PlayAI） | OpenAI 兼容 | 仅支持英语／阿拉伯语，不建议日语使用 |
| ElevenLabs | 原生协议 | 音色填 Voice ID，日语自然度最高 |
| MiniMax（海螺） | 原生协议 | 音色填 voice_id，支持 40 种语言 |
| 通义千问（阿里百炼） | 原生协议 | 返回音频 URL，客户端自动下载播放 |

- 朗读文本取自题目的假名，不经过第三方转写
- API Key 仅保存在本机 `bnmb-tts`（localStorage），不写入学习进度，也不会随导出备份泄露
- 接口需允许浏览器跨域（CORS）请求；Key 与调用额度由用户自行承担

## License

MIT
