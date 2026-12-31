# AXONCODE STUDIO 交接入口（HANDOFF）

> **当前阶段：第二步已完成（删除与整理，2026-12-31）。本地工作区仅保留文档、品牌/图标资源、许可证、交接入口与 `.git`；源码与工程文件以远端仓库为准：`https://github.com/Guchigagu/AXONCODE-STUDIO`。未做本地备份。**
> 本文件是总入口：先读这里，再按需进入 `docs/handoff/` 对应文档；后续任何 AI 接手开发，请先读完 `09-改动前必读约束清单.md`。

## 1. 项目速览

- **项目名**：AXONCODE STUDIO
- **定位**：面向非技术用户与新手开发者的 Windows 桌面**只读**项目阅读器：打开本地代码库，生成中文路线图、块级伪代码、学习导览与关系图谱。
- **技术栈**：Tauri 2（Rust）+ React 18 + TypeScript + Vite + Monaco（只读）+ tree-sitter + SQLite（WAL）+ d3-force/Canvas。
- **许可证**：MIT（见 `LICENSE`）；内置字体 OFL 许可证见 `LICENSES/`。
- **公开仓库**：`https://github.com/Guchigagu/AXONCODE-STUDIO`（公开，默认分支 `main`，101 个文件；删除本地源码后**代码以该仓库为准**）。
- **本地代码根**：`D:\work\repo#1`（路径含 `#`，启动脚本 `scripts/vite-launch.mjs` 已处理，见 08 文档）。
- **最近验证基线**：真实 DeepSeek 4 文件端到端 4/4 成功；14k 行大文件伪代码首屏 0.57s（热）/1.57s（冷）、源码页 0.15–0.23s；摘要与 `logs/scan.log`、`ai-usage.log` 逐项对账一致；1024×700 与最大化逐页自检无横向溢出/裁剪。详见 `07-已知限制与未完成项.md` 第 5 节。

## 2. 文档地图（`docs/handoff/`）

| 文档 | 内容 | 什么时候读 |
| --- | --- | --- |
| [01-项目定位与边界.md](docs/handoff/01-项目定位与边界.md) | 一句话定位、目标用户、只读/隐私/平台/语言边界、交付状态 | 第一次接手、对外介绍、判断需求是否越界 |
| [02-架构与模块职责.md](docs/handoff/02-架构与模块职责.md) | 进程结构、Rust 各模块与前端各组件职责、Tauri 命令一览、扫描数据流 | 定位改哪个文件 |
| [03-数据模型与数据库.md](docs/handoff/03-数据模型与数据库.md) | 数据目录、localStorage 键、SQLite 全表结构、核心结构体、缓存与失效规则 | 改数据/表/缓存/设置 |
| [04-扫描与AI调用链路.md](docs/handoff/04-扫描与AI调用链路.md) | 五阶段扫描、候选与并发/重试/预算、提示词版本与约束、`validate_response` 校验规则、用量/费用/日志口径 | 改扫描、提示词、模型适配、费用 |
| [05-界面结构与交互规则.md](docs/handoff/05-界面结构与交互规则.md) | 三栏布局、响应式断点、伪代码树几何规则、Monaco、图谱力场与三态、导览说明卡、扫描弹窗、设置、自检清单 | 改 UI/交互/样式/图谱 |
| [06-启动与开发指南.md](docs/handoff/06-启动与开发指南.md) | 新环境依赖安装、拉取、dev/build 命令、首次启动、数据位置与重置、纯命令行构建验收 | 新环境跑起来 / 从零恢复 |
| [07-已知限制与未完成项.md](docs/handoff/07-已知限制与未完成项.md) | 平台/解析/校验/性能/UI 限制与待办、历史验收基线、收尾待办 | 评估需求可行性、避免重复踩坑 |
| [08-常见坑与排障.md](docs/handoff/08-常见坑与排障.md) | `#` 路径、Monaco NBSP/滚动、树线几何、大文件折叠、力导向参数、DB 迁移、校验/缓存/日志坑、调试端口/进程坑、定位表 | 出问题先查这里 |
| [09-改动前必读约束清单.md](docs/handoff/09-改动前必读约束清单.md) | 安全/数据/AI/UI/工程硬约束 + 禁止的省事改法（checkbox 清单） | **任何改动前必读** |
| [10-保留与删除清单草案.md](docs/handoff/10-保留与删除清单草案.md) | 逐项路径的保留/删除清单、备份方案、剩余结构、待确认问题 | 用户确认删除前 |

其它文档：

- [README.md](README.md)：公开项目说明与截图（面向使用者/贡献者）。
- [LICENSE](LICENSE)：MIT 许可证。
- `LICENSES/`：内置字体 OFL 许可证。
- `docs/design/01-设计书.md`、`docs/design/02-优化方案.md`：历史设计与优化背景（内部设计记录，已清洗私有项目名）。
- `docs/screenshots/`：6 张脱敏运行截图（README 引用）。
- `docs/brand/`：品牌与图标资源（final / candidates / archive，不进入公开仓库）。
- `PROJECT.md`（本地）：内部开发日志/验收原始记录（含本机路径与内部项目名，**已 `.gitignore`，不进入公开仓库**）。

## 3. 三步状态

| 步骤 | 状态 |
| --- | --- |
| ① 写交接文档（本文件 + `docs/handoff/01~10`） | **已完成**（已提交并推送至 GitHub） |
| ② 创建/推送 GitHub 公开仓库 `AXONCODE-STUDIO` | **已完成**（公开仓库已创建并推送 main；见第 6 节「推送记录」） |
| ③ 按确认后的清单删除本地源码/依赖/产物并整理剩余文件 | **已完成（2026-12-31）**：已按确认清单删除源码/工程文件/依赖/构建产物/缓存并清理临时产物；**未做本地备份，代码以远端仓库为准**；详见第 5 节与 `10` 文档第 8 节 |

## 4. 删除代码后：如何从 GitHub 恢复并继续开发

> 删除的是「工作区里的大部分源码/依赖/产物」，**不是删掉 GitHub 仓库**。恢复只需要 Git + 网络 + 基础工具链。

### 方式 A：从 GitHub 全新克隆（推荐，干净环境）

```powershell
# 1) 安装依赖（Node 20+、Rust stable + MSVC Build Tools、WebView2，见 06 文档）
winget install Rustlang.Rustup      # 若未安装 Rust

# 2) 克隆公开仓库（公开仓库无需登录；私有需先 gh auth login 或配置 PAT/SSH）
git clone https://github.com/Guchigagu/AXONCODE-STUDIO.git
cd AXONCODE-STUDIO

# 3) 安装依赖并构建
npm ci
npm run build
cargo build --release --manifest-path src-tauri/Cargo.toml

# 4) 启动
npm run tauri dev
# 或运行 release：src-tauri\target\release\axoncode-studio.exe
```

- 仓库包含源码、工程文件、`docs/`（design/handoff/screenshots）、`LICENSES/`、`README.md`、`LICENSE`、图标与最小工程骨架（`index.html`、`package*.json`、`tsconfig*`、`vite.config.ts`、`scripts/vite-launch.mjs`、`src-tauri/`）。
- 仓库**不包含** `PROJECT.md`、`docs/brand/`、`.trae/`、构建产物、缓存、日志、测试样例。
- 删除后**未做本地备份**，代码以远端仓库为准；`PROJECT.md` 与 `docs/brand/` 未入公开仓库，仅保留在本地工作区（直接复制回克隆目录即可，不进 Git；若本地也丢失则无法从远端恢复）。

### 方式 B：使用本地保留的 `.git` 直接还原（无需网络）

精简后本地仍保留 `D:\work\repo#1\.git`（**未做本地备份，代码以远端仓库为准**；本地 `.git` 历史同样保留完整源码树）：

```powershell
cd "D:\work\repo#1"
git status                 # 查看被删除的跟踪文件
git checkout -- .          # 用本地 Git 历史恢复全部已跟踪源码/工程文件/文档/截图
# docs/brand、PROJECT.md 未入 Git，但已原样保留在本地，无需恢复
npm ci
npm run build
cargo build --release --manifest-path src-tauri/Cargo.toml
```

> 删除只发生在工作区、未提交，因此 `.git` 历史与远端仓库保留完整源码；还原后再确认远端一致可 `git pull --rebase` 同步后续提交。

### 恢复后继续开发

1. 读 `09-改动前必读约束清单.md`（硬约束）、`02`（模块职责）、`03`/`04`（数据与 AI 链路）。
2. 配置 API Key：启动应用向导或设置页（默认 DeepSeek）；Key 存 Windows 凭据管理器，不写配置。
3. 修改后按 `06` 第 6/7 节构建与从零验证；UI 改动按 `05` 第 8 节两档自检；涉及数据/AI 口径改动必须核对 `scan.log` 与 `ai-usage.log` 对账。
4. 已知待办见 `07` 第 6 节（JS 多段模块初始化、单行大 JSON 分块、伪代码虚拟化、路线图/导览缓存、右栏窄屏抽屉、模型页列表复核、自动化测试等）。
5. 提交前跑仓库体检（禁提交 Key/邮箱/本机路径/PROJECT.md/构建产物/exe/缓存），作者使用 GitHub noreply 邮箱。

## 5. 保留 / 删除结果（已执行）

> 完整逐项清单、执行记录与恢复验证见 [10-保留与删除清单草案.md](docs/handoff/10-保留与删除清单草案.md)。**第二步已于 2026-12-31 执行完成；未做本地备份，代码以远端仓库为准（`https://github.com/Guchigagu/AXONCODE-STUDIO`）。**

- **保留**：`HANDOFF.md`、`README.md`、`LICENSE`、`LICENSES/`、`PROJECT.md`、`.gitignore`、`docs/`（handoff/design/screenshots/brand）、`.git/`（共 306 个文件，约 6.91 MB）。
- **已删除**：`src/`、`src-tauri/`（含 `src/`、`target/`、`gen/`、`capabilities/`、`icons/`、`Cargo.toml`、`Cargo.lock`、`build.rs`、`tauri.conf.json`；图标在 `docs/brand/final/` 有 SHA256 相同的副本）、`node_modules/`、`dist/`、`scripts/`、`.trae/`、`index.html`、`package.json`、`package-lock.json`、`tsconfig.json`、`tsconfig.node.json`、`vite.config.ts`（删除前 18,925 个文件 / 8,756.3 MB → 删除后 306 个文件 / 6.91 MB）。
- **工作区外清理**：`<临时目录>` 下本项目的样例工程、临时脚本与截图证据，以及 `%LOCALAPPDATA%\AXONCODE STUDIO\` 应用数据与缓存；Windows 凭据管理器中的 `provider:*` 凭据未改动。
- **恢复方式**：方式 A 从 `https://github.com/Guchigagu/AXONCODE-STUDIO` 全新克隆；方式 B 用本地保留的 `.git` 执行 `git checkout -- .`（见第 4 节）。

## 6. 推送与备份记录

### 推送记录（已推送）

- 仓库地址：`https://github.com/Guchigagu/AXONCODE-STUDIO`（公开）
- 仓库描述：面向学生的 Windows 桌面代码阅读器：伪代码树、学习导览与关系图谱
- 默认分支：`main`
- 推送方式说明：开发机未安装 `gh`，且本网络环境访问 `github.com:443` 超时；仓库创建与提交推送通过 GitHub REST API 完成（凭据来自 Windows 凭据管理器，全程未打印令牌、未写入文件/URL/日志）。因此历史中有 1 个用于初始化空仓库的 bootstrap 提交：
  - 引导提交：`ff655dd` `chore: bootstrap repository for API push`
  - 首个版本：本地 `4d71893` ↔ 远端 `61b9364`（tree `68340a33…`，90 个文件，树与文件内容完全一致）
  - 交接文档：本地 `3d1b0fe` ↔ 远端 `16083a6`（tree `83e5de70…`，101 个文件，树与文件内容完全一致）
  - 交接文档成熟版：本地 `466a4bd` ↔ 远端 `3a6f664`（tree `1a208444…`，101 个文件）
  - 推送记录回填：本地 `496ee1d` ↔ 远端 `e5dc2f9`（tree `2f713a4e…`，101 个文件）
  - 第二步清理记录提交：本地 `main` 新增仅更新文档的提交（`HANDOFF.md` 与 `docs/handoff/10-保留与删除清单草案.md`；工作区删除不提交，源码仍完整保留在 Git 历史与远端），已通过 GitHub API 同步到远端 `main`，远端树与本地 HEAD 逐文件一致（101 个文件）。
- 远端体检结论：101 个文件全部通过复查——无 API Key/token/密码/QQ 邮箱/个人绝对路径/内部样例名；不含 `PROJECT.md`、`docs/brand/`、`.trae/`、`node_modules/`、`dist/`、`src-tauri/target/`、`*.db`、`*.exe`、日志或安装包；README 引用的 6 张截图均存在且为有效 JPEG。
- 本地 `origin`：`https://github.com/Guchigagu/AXONCODE-STUDIO.git`（干净 URL，不含凭据）。若本机仍需重新推送：在可访问 `github.com:443` 的网络直接 `git push origin main`；当前网络仅 `api.github.com` 可达，可用 GitHub API 追加提交，或恢复网络后再推送。

### 备份记录（未做本地备份）

- 本地备份压缩包：**未做**（用户确认取消：「不需要备份压缩包，代码已经在远端仓库里，直接删即可」；压缩中途产生的临时压缩包已删除）。
- **未做本地备份，代码以远端仓库为准**：`https://github.com/Guchigagu/AXONCODE-STUDIO`（公开，`main`，101 个文件）；本地保留的 `.git` 历史与远端同一棵源码树，可离线 `git checkout -- .` 还原。
- 未入公开仓库的 `PROJECT.md`、`docs/brand/` 仅保留在本地工作区，无额外备份副本。
