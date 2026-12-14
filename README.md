# 学！(Ebbinghaus)

一个本地优先的间隔重复复习工具。记录每天学到的知识点，按遗忘曲线在到期日提醒复习，并根据「记得 / 模糊 / 忘了」自动调整下一次间隔。

不内置题库、不需要账号。默认不联网；只有在你自己配置了大模型 API 并点击「AI 出题」时，才会把选中的内容发送给你选择的服务商。

## 功能

- **快速录入**：多行粘贴，一行一条；`分类：` 行切换分类，`标签：` 行设置标签，行内 Tab 或 `||` 分隔问题与答案
- **间隔调度**：三级评价驱动的 SM-2 变体，间隔上限 365 天
- **今日复习**：到期队列、一次一张、本次上限 50/100/全部、逾期与未来 7 天预测
- **错题重练**：本轮没记住的条目可以继续练，不写复习记录、不改间隔
- **单词卡**：英译中四选一 → 中译英四选一 → 默写，内置离线词库
- **卡片增强**：标签（支持 `医学/解剖` 层级筛选）、笔记、cloze 挖空 `{{c1::关键词}}`、原文 `==高亮==` / `++下划线++`
- **导入导出**：ZIP 完整备份（含讲义、页图与手写标注）、CSV/TSV 导入与导出、Anki `.apkg` 牌组导入（文字、标签、牌组）
- **讲义**：PDF / Word（docx）导入，自动识别标题并生成条目；PDF 页图支持手写标注（画笔、荧光笔、橡皮、撤销）
- **备份**：每日首次启动自动备份数据与手写标注，保留 7 份
- **AI 出题（可选）**：接入自己的 OpenAI 兼容服务（DeepSeek、Ollama、OpenRouter 等），按讲义标题批量出题，或对单张卡换一个问法；生成结果必须预览确认后才加入复习
- **默认离线**：不配置 AI 时不会上传任何内容；自动更新只访问 GitHub Releases，没有遥测

## 安装

从 [Releases](../../releases) 下载：

- `Ebbinghaus-Setup-x.y.z.exe`：安装版（当前用户安装，不需要管理员）
- `Ebbinghaus-Portable-x.y.z.exe`：免安装便携版

要求 Windows 10/11 x64。目前没有代码签名，首次运行 SmartScreen 会提示未知发布者。

安装版会自动检查更新：发现新版本先询问，同意后才下载，右下角显示下载进度，下载完成可重启安装；可以跳过某个版本，但新版本仍会提醒。便携版仍需手动下载。升级时安装包会先卸载同一应用的旧版本，再安装新版本，数据不受影响。

## 数据与隐私

- 所有数据保存在本机 `%APPDATA%\学！`，不上传任何地方。
- 1.0 之前的版本目录是 `%APPDATA%\艾宾浩斯`，首次启动会自动迁移。
- 每日备份在 `%APPDATA%\学！\backups`，保留最近 7 份。
- 不配置 AI 时不需要登录，也不会发送内容。自动更新会访问 GitHub Releases 检查版本。
- 配置 AI 后，API Key 由系统凭据加密保存在 `%APPDATA%\学！\ai-settings.json`，不写日志，也不会进入 ZIP 备份。
- 只有点击「AI 出题」时，才会把选中的讲义正文或当前卡片发送到你填写的 Base URL 对应的服务商。

## 从源码运行

需要 Node.js 22+、Windows 10/11。

```bash
npm install
npm run dev
```

常用命令：

```bash
npm test        # 单元与集成测试（node --test）
npm run typecheck
npm run build   # 生成 out/
npm run package # 打 Windows 安装包与便携版
```

打包依赖 electron-builder；国内网络可设置：

```bash
ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/
ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/
```

## 技术栈

- Electron 33 + React 19 + TypeScript + electron-vite
- 本地 JSON 存储（原子写入），PDF 用 pdfjs-dist 4.10.38
- Anki 导入：fflate 解包、fzstd 解 zstd、sql.js 读 SQLite
- 测试：Node.js 内置 `node --test`

## 内容与版权

本工具不附带任何题库或课程内容。导入的 PDF、Word、Anki 牌组和录入的文字由使用者自行准备，请确保你有相应使用权。

## 许可证

[MIT](LICENSE)
