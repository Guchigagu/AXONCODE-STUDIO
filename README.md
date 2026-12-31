# AXONCODE STUDIO

**面向非技术用户与新手开发者的 Windows 只读项目阅读器：打开任意本地代码库，自动生成中文路线图、块级伪代码、学习导览与关系图谱。**

![文件树与块级伪代码树](docs/screenshots/01-files-pseudo.jpg)

## 界面截图

> 以下截图来自实际运行的 Windows 桌面应用；演示代码为合成示例项目，截图不包含任何 API Key、本机用户名或个人路径。

| 块级伪代码（展开一组） | 只读源码页（Monaco） |
| --- | --- |
| ![伪代码展开](docs/screenshots/02-pseudo-expanded.jpg) | ![源码页](docs/screenshots/03-source.jpg) |

| 学习导览与说明卡 | 关系图谱（模块总览） |
| --- | --- |
| ![导览与说明卡](docs/screenshots/04-guide.jpg) | ![关系图谱](docs/screenshots/05-graph.jpg) |

![扫描摘要弹窗](docs/screenshots/06-scan-modal.jpg)

## 核心功能

- **文件作用与文件树**：Obsidian 式文件树；每个文件一句话职责、对外提供与位置说明，快速判断「先读哪个文件」。
- **块级伪代码树**：tree-sitter 静态切片确定结构边界，模型只负责命名与描述；代码原样保留在每块下方，按缩进与竖线表达层级，可逐组展开/折叠。
- **学习导览与说明卡**：按「入口 → 主流程 → 支撑模块」生成有向阅读路线；每一步标注作用、问题、调用方、依赖、关键状态与改动影响，右侧说明卡随滚动定位并支持拖动与记忆。
- **关系图谱**：Canvas + d3-force 渲染模块与文件关系，支持模块总览、分帧展开、选中聚焦（高亮相邻关系）、筛选引入/调用/逻辑边与节点搜索。
- **只读与本地缓存**：应用是只读阅读器，不写入、不重命名、不删除被打开项目中的任何文件；扫描缓存、摘要、伪代码、笔记与术语表保存在本机 SQLite（`%LOCALAPPDATA%\AXONCODE STUDIO\`），支持重扫缓存命中。
- **费用与用量可追溯**：扫描摘要拆分展示解析缓存命中、输入 token（缓存命中/未命中/合计）、输出 token 与预估费用；价格表来源与生效日期随设置保存并在摘要中标注。
- **默认 DeepSeek**：首次启动向导默认选中 DeepSeek；支持自定义 OpenAI 兼容 / Anthropic 接口。

## 安装与运行

### 运行环境

- Windows 10 / 11（x64），系统自带或已安装 WebView2 Runtime。
- **自备 API Key**：默认使用 DeepSeek（`https://api.deepseek.com`）；Key 通过 Windows 凭据管理器（DPAPI）保存，不以明文写入磁盘。
- 从源码构建还需：Node.js 20+、Rust stable 工具链、Tauri 2 构建依赖。

### 从源码构建与启动

```powershell
# 安装前端依赖
npm install

# 启动开发模式（Vite + Tauri）
npm run tauri dev

# 类型检查并构建前端
npm run build

# 打包 Windows 安装包（NSIS）
npm run tauri build
```

> 项目路径包含 `#` 时，`scripts/vite-launch.mjs` 会自动通过系统临时目录联接以无 `#` 路径启动 Vite，项目目录内不生成额外链接。

## 使用流程

1. 首次启动：按向导选择服务商（默认 DeepSeek），粘贴 API Key 并校验，拉取可用模型列表。
2. 打开本地项目目录：应用只读扫描文件、静态解析结构并在本地建立缓存；大文件默认折叠二级分组，按需展开。
3. 查看扫描摘要：核对文件账本（成功 / 失败 / 跳过 / 解析缓存命中）、内容块与关系边数量、token 用量与预估费用。
4. 阅读代码：在「文件」树中打开文件，使用伪代码 ⇄ 源码切换；点击块或代码行，在右侧「详情 / 对话」中查看说明或继续追问。
5. 按「导览」路线逐步阅读，结合「关系图谱」理解模块与文件之间的引入、调用与逻辑关系。
6. 在设置中可调整并发、忽略规则、请求预算、价格表与主题；重新扫描时未变更文件直接命中本地缓存。

## 技术栈

**Tauri 2 + React + TypeScript + Monaco + tree-sitter + SQLite**

- Tauri 2（Rust 核心 + 系统 WebView2）
- React 18 + TypeScript + Vite
- Monaco Editor（只读，复用 VS Code 语言定义与内置开源主题）
- tree-sitter 静态解析（符号、行范围、导入关系）
- SQLite（WAL，本地缓存与笔记）
- d3-force + Canvas（关系图谱）
- Windows 凭据管理器（keyring / DPAPI，保存 API Key）
- 内置字体：思源黑体 Source Han Sans SC、JetBrains Mono（SIL OFL 1.1，许可证见 `LICENSES/`）

## 目录结构

```text
AXONCODE-STUDIO/
├─ src/                     前端（React + TypeScript + Monaco）
│  ├─ components/           文件树、伪代码/源码阅读页、导览、图谱、设置、扫描弹窗等
│  └─ styles.css            灰阶界面外壳与布局样式
├─ src-tauri/               Rust 核心
│  ├─ src/                  扫描编排、解析、AI 网关、存储、凭据、配置
│  ├─ capabilities/         Tauri 权限声明
│  ├─ icons/                应用与托盘图标
│  ├─ Cargo.toml
│  └─ tauri.conf.json
├─ scripts/vite-launch.mjs  Vite 启动包装（处理含 # 路径）
├─ docs/
│  ├─ screenshots/          README 界面截图
│  └─ design/               设计书与优化方案
├─ LICENSES/                内置字体 OFL 许可证
├─ index.html
├─ package.json
├─ LICENSE                  MIT
└─ README.md
```

## 隐私说明

- **本地只读**：AXONCODE STUDIO 不在被打开的项目目录中创建、修改或删除任何文件；代码始终留在你的磁盘上。
- **不上传代码到本应用服务器**：本应用没有自有后端服务器，不收集遥测，不向任何第三方上传代码或统计信息。
- **AI 调用直达服务商**：只有当你配置了 API Key 并发起扫描/解释/对话时，必要的代码片段才会直接发送到你配置的模型服务商接口（默认 DeepSeek）；具体数据使用受该服务商条款约束。
- **密钥本地保护**：API Key 保存在 Windows 凭据管理器（DPAPI），不写入项目文件、配置文件或日志。
- **本地数据位置**：扫描缓存、摘要、伪代码、笔记与日志仅写入 `%LOCALAPPDATA%\AXONCODE STUDIO\`。

## 已知限制

- 仅支持 Windows（依赖 WebView2、Windows 凭据管理器与 NSIS 安装包）。
- 只读阅读器，不提供编辑与保存功能。
- 超长单行 JSON（如数万组对象挤在一行）目前仍按行号展示，尚未实现按 key 路径/字符区间切块。
- 超大文件的全部模块完全展开会渲染大量节点，应用默认折叠二级分组以避免卡顿；建议按需逐组展开。
- 需要自备可用的模型 API Key；离线状态下仅能查看静态解析结果与已有缓存。
- 仓库暂未提供预编译安装包与自动更新，需按上文从源码构建。

## 许可证

本项目使用 [MIT License](LICENSE)。

内置字体与第三方开源组件遵循各自许可证，字体许可证全文见 `LICENSES/`。
