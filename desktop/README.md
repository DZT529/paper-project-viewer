# 桌面端（Rust / Tauri）

工作台的桌面版：一个窗口选文件夹、看目录、看审阅页面、和本地 agent 对话，不用开命令行。只依赖 Windows 自带的 WebView2；扫描那一步仍调用本仓库的 `scripts/scan_project.py`。

| 层 | 技术 | 职责 |
|---|---|---|
| 窗口 | Tauri 2 + WebView2 | 三栏：目录树、审阅页面、agent 对话 |
| 后端 | Rust（`src-tauri/`） | 选目录、列目录、读文本、调扫描器、ACP 客户端 |
| 扫描 | 仓库里的 `scripts/scan_project.py` | 版本识别、对比、批注页面（已是你机器上的那份） |

扫描仍是 Python：那是这个仓库的核心，Rust 端只负责调它并展示结果。所以目标机器上要有 Python 3.10+；程序会在 PATH 里找 `python`/`python3`/`py`，也可以用环境变量 `PPV_PYTHON` 指定。

## 目录

```
desktop/
  src/index.html            前端（无构建步骤，Tauri 直接加载）
  src-tauri/Cargo.toml
  src-tauri/tauri.conf.json
  src-tauri/src/main.rs     命令注册、启动参数
  src-tauri/src/project.rs  目录、文本、扫描器调用
  src-tauri/src/acp.rs      Agent Client Protocol
```

## 开发运行

```bash
cd desktop/src-tauri
cargo run
```

命令行带目录可直接打开：`cargo run -- "D:\path\to\paper-project"`。
扫描器按顺序找：环境变量 `PPV_SCANNER` 指向的脚本、仓库里的 `scripts/scan_project.py`（开发时用）、安装目录下的 `scripts/scan_project.py`。

## 打包

```bash
cd desktop/src-tauri
cargo install tauri-cli --version "^2"
cargo tauri build
```

产物在 `desktop/src-tauri/target/release/bundle/nsis/`：一个按用户安装的 NSIS 安装包（不需要管理员），安装后桌面有图标。也可只取 `target/release/paper-project-viewer.exe` 直接运行。

## ACP

右侧下拉切换 agent，首次用需本机有 Node.js 和对应 CLI：

| 名称 | 包 | 说明 |
|---|---|---|
| `claude-code` | `@zed-industries/claude-agent-acp` | 需已登录 Claude Code |
| `codex` | `@agentclientprotocol/codex-acp` | 需 Codex CLI 已登录 |
| `gemini` | `gemini --acp` | Gemini CLI 自带 |

协议 v1，一行一条 JSON。权限请求：agent 提供拒绝选项时一律拒绝，否则允许一次；`fs/write_text_file` 只接受项目根目录内的路径。

## 边界

- 扫描只读；生成的页面写到系统临时目录，不进项目。
- Rust 端不假设 agent 一定存在：没装时下拉里标「未安装」，其余功能照常。
- 拖文件夹进来（Tauri 提供真实路径，浏览器做不到）等同于选择文件夹。
