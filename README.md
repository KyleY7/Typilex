# Typilex

[简体中文](#简体中文) · [English](#english) · [v1.0.0](https://github.com/KyleY7/Typilex/releases/tag/v1.0.0)

## 简体中文

Typilex 是一款本地优先的 Markdown 桌面编辑器。在同一页里写作和阅读。把光标移入标题、表格或公式，就能编辑它的 Markdown 源码。移开光标，排版随即恢复。文档始终保存在你选择的位置。

[下载 Windows x64 安装包](https://github.com/KyleY7/Typilex/releases/download/v1.0.0/Typilex-1.0.0-win-x64.exe) · [查看示例](examples/demo.md) · [版本说明](https://github.com/KyleY7/Typilex/releases/tag/v1.0.0)

![Typilex 白天模式，侧栏和编辑区显示冬日手记](docs/media/light.png)

### 开始写作

- **打开文档**　按 `Ctrl+O` 打开 Markdown 文件，或把文件夹拖进窗口。按 `Ctrl+P` 快速查找文档，用 `Ctrl+Shift+F` 搜索文件夹内容。
- **编辑与阅读**　在表格源码中按 `Tab` 跳到下一格。支持任务列表、脚注、代码高亮、数学公式和 Mermaid 图表。需要集中写作时，可以收起侧栏，或开启专注、打字机模式。
- **整理窗口**　拖动标签调整顺序，按 `Ctrl+Shift+N` 把当前文档移到独立窗口。侧栏开合状态会在重启后保留。白天、夜间模式可以手动切换或跟随系统。
- **保存与恢复**　可开启自动保存，查看历史版本，或在意外退出后恢复草稿。磁盘已有不同内容且本地也有编辑时，Typilex 会请你选择保留哪一版。
- **复制与导出**　`Ctrl+C` 同时提供富文本和 Markdown。可直接导出 PDF、HTML 和整页 PNG。导出 DOCX 等其他格式需要单独安装 Pandoc 3 或更高版本。

**安装提示**　1.0.0 提供 Windows x64 安装包，未做代码签名。可在发布页下载 `SHA256SUMS.txt` 核对文件。解压源码包后，保留 `examples/assets` 文件夹，用 Typilex 打开 `examples/demo.md` 即可试用表格、公式、图表和本地图片。

**数据与网络**　写作无需账号，应用不收集遥测。打开含远程图片的文档时会向图片所在的服务器请求资源。图片上传需要自行配置服务并主动触发。

## English

Typilex is a local-first Markdown editor for the desktop. Write and read on the same page. Move the cursor into a heading, table or equation to edit its Markdown source. Move away to see the formatted result. Your documents stay in the folders you choose.

[Download for Windows x64](https://github.com/KyleY7/Typilex/releases/download/v1.0.0/Typilex-1.0.0-win-x64.exe) · [Sample document](examples/demo.md) · [Release notes](https://github.com/KyleY7/Typilex/releases/tag/v1.0.0)

![Typilex in dark mode with the document sidebar and a winter journal entry](docs/media/dark.png)

### Start writing

- **Open a document.** Press `Ctrl+O` to open a Markdown file or drag a folder into the window. Use `Ctrl+P` to find a document and `Ctrl+Shift+F` to search a folder.
- **Edit in place.** Press `Tab` in a table’s source to move between cells. Write task lists, footnotes, highlighted code, equations and Mermaid diagrams. For longer sessions, collapse the sidebar or turn on focus or typewriter mode.
- **Arrange your workspace.** Drag tabs to reorder them or press `Ctrl+Shift+N` to move a document to its own window. Typilex remembers whether the sidebar was open when you last used it. Choose light or dark mode, or follow the system theme.
- **Save and recover.** Enable autosave, browse previous versions or recover drafts after an unexpected exit. If both your draft and the file on disk have changed, choose which version to keep.
- **Share your work.** `Ctrl+C` places both rich text and Markdown on the clipboard. Export PDF, HTML and full-page PNG directly. Install Pandoc 3 or later for DOCX and other formats.

**Installation**　The 1.0.0 installer targets Windows x64 and is unsigned. Use `SHA256SUMS.txt` from the release page to check your download. To explore the sample, extract the source archive and open `examples/demo.md` in Typilex with the adjacent `assets` folder intact.

**Data and network access**　No account is required and the app collects no telemetry. Documents with remote images request those resources from their hosts. Uploading images requires a service you configure and an explicit upload action.

## 开发与测试 / Development and testing

使用 Node.js 24 和 npm。Windows 构建还需 .NET Framework 的 C# 编译器。运行桌面测试时请保持桌面解锁，避免与测试争用键盘或剪贴板。

Use Node.js 24 and npm. Windows builds also require the .NET Framework C# compiler. Desktop tests open temporary windows and exercise clipboard operations. Run them on an unlocked desktop with no competing input.

```sh
npm ci
npm run runtime:install
npm run dev
```

```sh
npm run runtime:install:tests
npm run typecheck
npm run lint
npm run format:check
npm test
npm run build
npm run test:e2e
npm run test:diagram-performance
npm run package:win
```

## 许可 / License

[MIT](LICENSE) · [第三方许可 / Third-party notices](licenses/)
