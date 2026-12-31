# byt-harness

> 英文版见 [README.md](./README.md)。
一个模型无关的 agent harness（运行时）。完整规划见 [PLAN.md](./PLAN.md)。

当前进度：**46 个评测任务；360 个测试全绿**

npm 包暂未发布；从源码构建后使用 `pnpm byt`。Harness 同时支持库、CLI、TUI、HTTP/Web、MCP client 与 MCP server。

## 功能概览

- **运行形态**：CLI（`-p`/`--json`/行式 chat）、全屏 TUI（`--tui`）、HTTP 服务 + Web UI、
  MCP client 与 MCP server、可嵌入库（`Harness`）、工具插件。
- **模型**：任意 OpenAI-compatible 端点；流式、取消、轮数/token 预算；429/5xx 退避重试。
- **上下文**：自动压缩、大输出落盘分页、读取缓存、`AGENTS.md`/`CLAUDE.md` 项目指令。
- **工具**：读写编辑、glob/grep（可搜 Office/PDF、跨工作表、大文件流式）、命令执行、
  `todo_write`、`subagent`、`use_skill`、`read_tool_output`；Office 读写
  （DOCX/XLSX/PPTX）与 PDF 文本提取。
- **会话**：持久化、`--continue`、`--resume`（短 ID 前缀）、`byt sessions`、
  自动标题、收藏置顶（`byt sessions pin|unpin`）、`byt export`（Markdown）、trace/replay。
- **安全**：权限模式（read-only/plan/ask/allowlist/yolo）、工作区 jail、命令 denylist、
  macOS seatbelt / Linux bwrap 沙箱。
- **工程化**：46 个评测任务（可并行）、`byt doctor`、`byt init`、360 个测试。
- **Web UI**：实时流、会话历史与审批框都会把 `write_file`/`edit_file` 渲染成带增删配色的 diff；侧栏搜索框按消息内容检索会话并显示命中片段；代码块可一键复制；历史消息支持 Edit 与 Regenerate（发送时自动创建分支），会话可点 ★ 置顶并自动取首条消息作为标题。
- **Web 输入补全**：输入框键入 `@` 会按相关度提示工作区文件，行首 `/` 会提示自定义命令；`↑`/`↓` 选择、`Tab`/`Enter` 插入、`Esc` 关闭，也支持鼠标点击。
- **TUI 文件选择器**：`Ctrl+P` 打开可过滤的工作区文件列表，`↑`/`↓` 或 `Tab` 选择，`Enter` 在光标处插入 `@路径`；从已有 `@` 补全词打开时原地替换。
- **断点续跑**：长任务被 Ctrl+C、Web Stop 或断线中断后，未完成步骤和已完成工具调用保留在会话中。`byt --continue` / `byt --resume <id>` 不带新 prompt 时从待处理步骤继续，不重复追加用户消息；只读工具允许重跑，已开始的副作用工具绝不自动重放，模型会收到「已中断、结果未知」的占位结果。Web UI 在中断的会话上显示 Resume run。
- **Web 实时操作与模型信息**：运行完成后当前消息立即出现 Edit/Regenerate，不必刷新；运行中按钮禁用、可 Stop；模型下拉展示各模型上下文窗口与每百万 token 价格，并说明下一次运行将使用的模型。

### 相对其他 agent 的亮点与不足

亮点（定性比较）：

- 办公文档读写与搜索是内置能力，而不是让模型自己写脚本。
- 同一套 harness 覆盖 CLI/TUI/Web/MCP/库多种形态。
- 技能可从自己的会话历史提炼，但必须人工 `approve` 才生效。
- 自带可并行、可回归的评测体系与安全默认（沙箱 + 权限门 + 不向命令泄漏 API key）。

不足：

- 图像输入支持命令行 `--image` 与 Web UI 的粘贴/拖拽/选择；Web 访问仅通过显式工具（`fetch_url` / `web_search`，需审批且受 SSRF 防护），`run_command` 仍默认无网络，`web_search` 依赖 DuckDuckGo 可达性。
- 编辑器集成通过 ACP（`byt acp`，Zed 等）与 LSP 工具（`--lsp <ext>=<command>`）实现，暂无自研 IDE 插件；git 提供结构化只读查询与 add/commit/push（不强制推送）；多 agent 编排为 `subagent`（可并行 2-4 个）。
- Office 写出支持主题、块级字体/颜色/字号/段距/行距、XLSX 样式与列宽、PPTX 主题，但不做 Word 分栏、脚注等复杂版式；生态与打磨仍不及成熟产品。

## 开发

```bash
pnpm install
pnpm test        # 360 个测试
pnpm typecheck
pnpm build       # 输出到 dist/
pnpm pack:smoke  # 打包后在临时目录安装，验证 bin/import/MCP
pnpm test:web    # 无头 Chrome CDP 浏览器回归（需要 Chrome/Chromium）
pnpm test:tui    # 确定性 TUI pty 回归
```

首次使用可运行：

```bash
pnpm byt init --base-url https://opencode.ai/inference/go/v1 --model deepseek-v4.1-flash
export BYT_API_KEY=...
pnpm byt doctor
```

`init` 写入 `~/.byt-harness/config.json`（权限 600，默认不覆盖；`--force` 才替换），
不会自动把环境变量里的 key 写进文件；`doctor` 检查 Node 版本、配置文件权限、API key、
PDF 提取工具、
工作区可写性、会话目录和 OS 沙箱，有阻断问题时退出码为 1。

## 作为库使用

```ts
import { Harness, OpenAIProvider } from "byt-harness";

const harness = new Harness({
  provider: new OpenAIProvider({
    baseUrl: "https://api.openai.com/v1",
    apiKey: process.env.BYT_API_KEY,
  }),
  model: "gpt-4o-mini",
  workspace: process.cwd(),
  // 库默认 read-only；自动化任务显式选择 yolo/allowlist/ask。
  permission: { mode: "yolo" },
});

const result = await harness.run("修好测试并说明改了什么");
console.log(result.ok, result.text, result.usage);
```

流式消费事件：

```ts
for await (const event of harness.stream("检查项目结构")) {
  if (event.type === "text_delta") process.stdout.write(event.text);
}
```

`Harness` 可以注入自定义 `Provider`、`ToolRegistry`、`PermissionGate`、`SessionStore`
和 `TraceSink`；传入 `sessionId` 时会从会话存储恢复历史并持久化新消息。

Provider 会对 429、5xx 和初始网络失败做指数退避重试（默认 2 次，尊重 `Retry-After`）；
一旦已经输出流式内容，不会自动重放，避免重复文本或重复工具调用。

`write_xlsx` 支持单个 `rows` 或多个 `sheets`（`{sheet, rows}` 数组）；公式用显式
`{formula:"SUM(A1:A3)", value?}` 单元格表示，字符串永远不会被当作公式，`value` 是可选缓存值。
`read_file` 对 `.xlsx` 可用 `sheet` 参数按名称或 1-based 序号选择工作表，默认第一张。

`write_docx` 支持纯文本或结构化块：`heading`(level 1-6, align?)、`bullet`、`numbered`、
`table`(rows/header)、`paragraph`(align?)、`rule`、`page_break`、`image`(path/width/height/alt)，
段落文本里的 `[label](https://…)` 会变成真正的 Word 超链接；可生成标题、列表、表格、
分隔线、对齐文本、分页符、超链接和图片；
纯文本输入保持向后兼容。自动编号会按连续编号块递增，遇到其他块重置。
`paragraph`/`heading`/`bullet`/`numbered` 还支持块级排版覆盖：`color`、`font_family`、
`size_pt`、`spacing_before_pt`、`spacing_after_pt`、`line_spacing`；文档级 `theme` 可设置
默认字体、字号与标题颜色。

`read_file` 直接支持 `.docx`、`.xlsx` 与 `.pptx`：DOCX 提取段落文本，XLSX 提取第一个
工作表为制表符分隔文本，PPTX 按页提取标题/正文；无需额外 Python/Office 依赖，
压缩包解压有大小上限。`.pdf` 通过可选的 `pdftotext`（Poppler）提取文本：
macOS `brew install poppler`，Debian/Ubuntu `apt install poppler-utils`；未安装时
返回明确错误，不影响其他格式。

工作区根目录存在 `AGENTS.md` 或 `CLAUDE.md` 时，会自动作为项目指令加入 system prompt
（最多 16 KiB）；适合放构建命令、代码规范和禁区。指令文件必须位于工作区内，
指向外部的符号链接会被忽略，避免把工作区外的文件内容送进模型。

## 编辑器集成（ACP）

`byt acp` 以 stdio 运行一个 Agent Client Protocol 服务器（JSON-RPC 2.0，换行分隔）：
`initialize`、`session/new`、`session/prompt`（流式 `session/update`）、`session/cancel`。
Zed 等支持 ACP 的编辑器可以直接把它配置为 agent：

```bash
byt acp --yolo -C .
```
默认 `read-only`；也可以在编辑器配置里传入 `--ask`/`--allow`。
提示词中的图片块会作为 `image_url` 转发给模型。

## HTTP API 与 Web UI

```bash
pnpm byt serve --port 8787 --workspace .
# 打开 http://127.0.0.1:8787/
# 与 CLI 相同的工具扩展：--plugin <path>、--lsp <ext>=<command>

# 需要从其他主机访问时，必须设置 token
BYT_SERVER_TOKEN=change-me pnpm byt serve --host 0.0.0.0 --port 8787
# 或 pnpm byt serve --host 0.0.0.0 --token change-me
```

默认只绑定回环地址，权限为 `read-only`；本地可信环境可显式加 `--yolo`。
Web UI 中 Enter 发送，Shift+Enter 换行；点击左侧会话后继续发送会追加到该会话。
会话列表每一项都有重命名（✎）和删除（×）按钮，重命名/删除会立即同步到服务端。
会话列表上方的搜索框调用 `GET /api/sessions/search?q=...` 按已保存消息内容检索当前工作区，
结果展示标题、相对时间与命中片段，点击即可打开对应会话，清空搜索框恢复完整列表。
输入框键入 `@` 时会调用 `GET /api/mentions?q=...` 提示工作区文件，行首 `/` 会根据
`GET /api/commands` 提示自定义命令；候选菜单支持 `↑`/`↓`、`Tab`/`Enter`、`Esc` 与点击。
窄屏（≤700px）下侧边栏变为抽屉：点 ☰ 打开，选择会话后自动关闭。
`byt serve --ask` 时，需要审批的工具调用会在输入框上方弹出面板（Allow / Always / Deny），
浏览器通过 `POST /api/approvals/:id` 回复；120 秒未回复自动拒绝，断开连接会拒绝所有等待中的请求。
`--no-approvals` 可关闭该机制（直接拒绝）。
输入框支持图片：点 📎 选择、直接粘贴或拖拽 PNG/JPEG/WebP/GIF（最多 4 张、每张 ≤2 MiB），
发送前显示缩略图可删除；会话重新打开时图片也会显示。助手回复以 Markdown 渲染
（标题、列表、代码块、粗体、行内代码、安全链接），流式输出期间节流重绘。可用 Stop 取消正在运行的一轮。

设置 `--token` / `BYT_SERVER_TOKEN` 后，所有 `/api/*` 都要求
`Authorization: Bearer <token>`；Web UI 首次请求会提示输入 token 并仅保存在 sessionStorage。
**非回环绑定没有 token 会直接拒绝启动。**

API：

- `GET /api/health`
- `GET /api/sessions` / `GET /api/sessions/:id`
- `POST /api/sessions`（`{"title":"..."}`）
- `POST /api/run`（`{"prompt":"...","sessionId":"..."}`，返回 SSE 事件；同一会话并发运行返回 409）

```bash
curl -N http://127.0.0.1:8787/api/run \
  -H 'content-type: application/json' \
  -d '{"prompt":"总结这个项目"}'
```

## MCP 工具（client）

通过 `--mcp` 连接一个 MCP stdio server，或通过 `--mcp-config` 读取 JSON：

```bash
pnpm byt --mcp 'files=npx -y @modelcontextprotocol/server-filesystem .' \
  "列出文档并总结"
```

```json
{
  "mcpServers": {
    "files": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-filesystem", "."],
      "env": {},
      "cwd": "."
    }
  }
}
```

MCP 工具会被命名为 `mcp_<server>_<tool>`，`readOnlyHint` 会映射为只读权限；
其余工具仍走正常审批。服务在进程退出时关闭。

## 把 Harness 暴露为 MCP server

```bash
pnpm byt mcp-serve --read-only --workspace .
# 默认 read-only；可信工作区可用 --yolo
```

它通过 stdin/stdout 使用换行分隔的 JSON-RPC 2.0，支持 `initialize`、`tools/list`、
`tools/call`，stdout 只输出协议消息（日志走 stderr）。其他 MCP client 可以这样接入：

```json
{
  "mcpServers": {
    "byt": {
      "command": "byt",
      "args": ["mcp-serve", "--read-only", "-C", "."]
    }
  }
}
```

MCP server 使用与 CLI 相同的权限门；默认不提供认证，不要暴露到不可信进程。

## 撤销文件改动

`write_file` / `edit_file` 在修改前会自动备份原文件（checkpoint），可以一键撤销：

```bash
byt undo                 # 撤销最近一次改动（TTY 下会确认）
byt undo --list          # 列出可撤销的 checkpoint
byt undo --id <前缀>     # 撤销指定 checkpoint
byt undo --yes --json    # 跳过确认并输出 JSON
```

chat 与 TUI 里也可以直接输入 `/undo`。
备份保存在 `~/.byt-harness/checkpoints`（`BYT_CHECKPOINTS_DIR` 可覆盖），
默认保留最近 100 个；超过 20 MiB 的文件不会被备份，撤销时会明确报告跳过。
撤销只允许写回原工作区内的路径。

## 导出会话记录

把某次会话导出为 Markdown，方便保存/分享/复盘：

```bash
byt sessions                              # 列出最近会话（含 id），便于 resume/export
byt sessions search "rollback deployment"  # 全文搜索历史会话（BM25，显示最佳匹配行）
byt sessions fork <id> --title "branch A" --at 2   # 从会话分支出新会话（可截断）
byt sessions search npm --workspace . --limit 5 --json
byt sessions rename <id> "new title"       # 重命名（支持短 ID 前缀）
byt sessions delete <id>                  # 删除会话
byt sessions --workspace . --limit 10 --json
byt export --latest                        # 最近一次会话 → <id>.md
byt export <session-id> --output recap.md  # 指定会话与输出文件
byt export <id> --no-tools --system        # 省略工具记录、包含 system prompt
byt export <id> --force --json             # 覆盖已存在文件，输出 JSON
```

导出的内容包含会话元信息、你的消息、byt 的回复，以及（默认）工具调用与结果；
工具结果和参数放在代码块中，不会破坏 Markdown 结构。

## 使用

在终端直接运行，不带 prompt 会进入交互模式：

```bash
export BYT_API_KEY=sk-...
pnpm byt
```

```text
byt> 看一下这个仓库，告诉我怎么跑测试
...
byt> /new
byt> /exit
```

聊天命令：`/help`、`/new`、`/session`、`/sessions`、`/resume`、`/rename`、`/fork`、`/delete`、`/exit`。它复用同一条
`Harness`、工具、权限审批和会话持久化；工具审批会直接使用当前聊天输入。

全屏 TUI（Ink）：

```bash
pnpm byt --tui
pnpm byt --tui --resume <session-id>
```

TUI 有固定头部和状态栏、Markdown/代码块渲染、工具 diff 预览、流式回答、
输入历史、多行粘贴；审批面板会展示完整命令或 diff，直接按 `y` / `a` / `n`。
`/resume <id-prefix>` 可在 TUI 内恢复会话，`/rename <title>` 重命名，`/delete`（再 `/delete confirm`）删除当前会话；`Ctrl+J` 插入换行；PgUp/PgDn 滚动；
运行中 Ctrl+C 取消当前轮，空闲时退出。
`--tui` 不能与 `--print` / `--json` / `--replay` 组合。

单次执行：

```bash
pnpm byt "把 add 的 bug 修掉并跑测试"
pnpm byt "把 add 的 bug 修掉并跑测试"
```

任意 OpenAI-compatible 端点：

```bash
pnpm byt --base-url http://127.0.0.1:8080/v1 --model local "hi"
```

Anthropic Messages API（原生适配器，含工具调用与图片）：

```bash
ANTHROPIC_API_KEY=... pnpm byt --provider anthropic --model claude-sonnet-4-5 "hi"
# --base-url 默认 https://api.anthropic.com/v1
```

引用工作区文件（`@路径`，一次最多 10 个、总计 100 KB；不存在的路径保持原样，
工作区外路径会被拒绝；TUI 中输入 `@` 后按 Tab 可从工作区补全，按 `Ctrl+P` 可打开
可过滤文件选择器，用 `↑`/`↓` 或 `Tab` 选择、`Enter` 插入）：

```bash
pnpm byt "解释 @src/agent/loop.ts 和 @src/harness.ts"
```

从标准输入读取 prompt：

```bash
echo "say hi" | pnpm byt
```

附带图片（需要支持视觉输入的模型；PNG/JPEG/WebP/GIF，最多 4 张，每张 ≤5 MiB）：

```bash
pnpm byt --image screenshot.png --image chart.jpg "这两个图说明了什么？"
```

图片以 data URL 形式作为 OpenAI 风格 `image_url` content part 发送；在 chat/TUI 模式下
会附加到第一条消息。图像内容会随会话写入本地 transcript。

接入语言服务器（`lsp` 工具提供 diagnostics/definition/hover/references）：

```bash
pnpm byt --lsp cpp=clangd --lsp rs=rust-analyzer "修复 main.cpp 的编译错误"
```

## 工具与权限

内置工具：`read_file`、`write_file`、`write_docx`、`write_xlsx`、`write_pptx`、
`edit_file`、`list_dir`、`glob`、`grep`、`run_command`、`todo_write`、`subagent`、
`read_tool_output`、`fetch_url`、`web_search`、`git_info`、`git_change`、`lsp`、
`memory_save`、`memory_search`、`memory_forget`、`workspace_search`。
普通文件路径都被限制在工作区内（含 symlink 解析）；`read_tool_output` 只能读取当前会话的
artifact 目录。`write_docx` 用纯文本生成简单 Word
（每行一个段落）；`write_xlsx` 用行/列数据生成 Excel（可多工作表、自动列宽、单元格样式
`{value, style:{bold,italic,color,fill,format}}`、超链接 `link`、合并单元格 `merges`、
冻结窗格 `freeze` 和原生图表 `{type,categories,values}`），字符串按字面写入，不会变成公式；`write_pptx` 生成宽屏演示文稿（标题/副标题/嵌套要点（可带超链接）/表格/图片/图表/备注），`theme` 可设置标题/正文字体与标题颜色。三者写入前都走正常审批。

`edit_file` 支持 `edits:[...]` 批量原子编辑：多处替换一次性完成，任一处失败则整批不写入；原有的 `old_string`/`new_string` 单处编辑完全兼容。

默认权限为 `ask`：只读工具直接执行，写文件/跑命令会在终端询问
`[y]es / [a]lways / [N]o`。`a` 只记住当前会话中的同一个操作。

```bash
pnpm byt --read-only "分析这个仓库"           # 禁止写文件/跑命令
pnpm byt --plan "先给改造方案，不要动文件"      # 只读规划模式（零写入）
pnpm byt --yolo "修好测试"                    # 全部放行（谨慎）
pnpm byt --json -p "总结这次改动"              # CI：单行 JSON 结果
pnpm byt --allow "run_command:pnpm test" "跑测试"  # 精确放行
pnpm byt -p "总结 README"                     # 非交互：危险操作会被拒绝
pnpm byt --plugin ./my-tools.mjs "用自定义工具" # 加载插件（可重复）
```

`--print`（`-p`）下不会弹出审批；未在 `--allow` 中的写操作会被拒绝并作为工具错误返回给模型。
`--plan` 只允许只读工具；写文件和命令会以 `plan mode` 原因拒绝。写工具审批时会显示行级 diff。
`run_command` 带有保守 denylist（提权、磁盘格式化、下载后直接执行、递归删除绝对路径等）。
`--json` 输出 `{"ok":true,"text":"...","session":"...","turns":2,"usage":{...},"error":null}`，
适合 CI；`--jsonl` 则逐行输出事件流（start、text_delta、tool_*、usage、done、summary），
便于用 `jq` 等工具消费；它隐含非交互模式。`--trace run.jsonl` 可记录完整事件流；无显式路径时，trace 写入当前会话目录。

### 命令沙箱

`run_command` 默认尝试启用 OS 级沙箱：

- macOS：`sandbox-exec` seatbelt profile
- Linux：`bwrap`（ro-bind `/`、bind 工作区、`--unshare-net`）
- 不可用时明确在输出中标记 `[sandbox: none; ...]`，不会静默假装隔离

默认策略：只读系统路径和当前工作区；只写工作区、临时目录和常见包缓存；
**禁止网络**；拒绝读取 `~/.ssh`、`~/.aws`、`~/.gnupg`、`~/.kube` 等敏感目录。
`run_command` 的输出第一行会标记 `[sandbox: seatbelt]`/`[sandbox: bwrap]`/`[sandbox: none]`。

需要兼容旧环境时可显式关闭（危险）：

```bash
pnpm byt --no-sandbox "..."
BYT_SANDBOX=off pnpm byt "..."
```

沙箱不是完整的安全边界：它依赖平台工具，且允许的包缓存目录仍可写。不要用它执行
不受信任的代码；真正需要强隔离时应使用容器/虚拟机。

## 自定义命令

把常用提示词写成 Markdown，之后用 `/<name> 参数` 直接调用（CLI、chat、TUI 都支持）：

```text
.byt/commands/review.md
~/.byt-harness/commands/review.md
```

```markdown
---
description: Review a file for bugs
---
Review $1 for bugs and report file names and line numbers.
```

- 工作区命令优先于全局同名命令
- 正文可用 `$ARGUMENTS`（全部参数）或 `$1`…`$9`（单个参数）；没有占位符时参数会追加到末尾
- 内置命令（/help、/new 等）优先于同名自定义命令

```bash
byt commands                 # 列出可用命令
byt "/review src/a.ts"        # 直接调用
```

## 钩子（hooks）

可以在工具调用前后运行 shell 命令。配置写在 `~/.byt-harness/hooks.json`；工作区的
`.byt/hooks.json` 只有在加 `--allow-workspace-hooks` 时才会被信任：

```json
{
  "preToolUse":  [{ "matcher": "run_command", "command": "check-command.sh" }],
  "postToolUse": [{ "matcher": "write_*", "command": "format-changed.sh" }]
}
```

`matcher` 是工具名的 glob（`*`、`write_*`、`a?c`）。钩子进程会拿到
`BYT_HOOK_EVENT`、`BYT_TOOL_NAME`、`BYT_TOOL_INPUT`、`BYT_TOOL_RESULT`（仅 post）、
`BYT_TOOL_OK`、`BYT_WORKSPACE`、`BYT_SESSION_ID`，并在命令沙箱内执行。
`preToolUse` 钩子以退出码 2 结束时该工具调用会被阻止；其他非零退出码只记录日志。
`byt hooks` 可查看当前配置。

## 技能

技能是可按需加载的提示词与流程说明，不会自动执行脚本。

```text
.byt/skills/<name>/SKILL.md
~/.byt-harness/skills/<name>/SKILL.md
```

工作区技能优先于全局同名技能。`SKILL.md` 使用最小 frontmatter：

```markdown
---
name: fix-failing-test
description: Reproduce a failing test, make the smallest fix, rerun it
---
## Steps
...
```

系统提示只包含技能名称和描述；模型在匹配任务时调用 `use_skill(name)` 加载正文。`.drafts` 目录不会被加载。

```bash
byt skills list
byt skills list --json
```

从重复的成功工作流生成草稿：

```bash
byt learn --dry-run                       # 只看候选、置信度与是否会自动批准
byt learn                                 # 生成草稿；置信度达标时自动批准
byt learn --auto-approve 0.5               # 自定义阈值（0-1）
byt learn --no-auto-approve               # 全部留待人工审阅
byt skills drafts
byt skills diff <name>
byt skills approve <name>
byt skills reject <name>
```

技能可以在 TUI 里用 `/skills [approve|reject|show] <name>` 管理，也可以在 Web UI 左侧的
Skills 面板里查看草稿、展开内容、批准或删除。每次成功运行后还会自动学习：重复出现的工作流
会得到置信度，达到阈值的草稿会自动批准；阈值用 `skillAutoApproveThreshold`（默认 0.7）、
`BYT_SKILL_AUTO_APPROVE` 或 `byt learn --auto-approve` 设置，`--no-auto-learn` /
`BYT_SKILL_AUTO_LEARN=false` 可关闭自动学习。

`learn` 只分析当前工作区的成功会话：要求正常结束、至少两次工具调用、没有明显的工具错误，并且同一归一化工具序列至少出现两次。每个候选都有 0-1 的**置信度**：

```
confidence = (runs / (runs + 1)) × (0.6 + 0.4 × runs / successfulSessions)
```

同类流程出现次数越多、占成功会话比例越高，置信度越高（2 次为 0.67，3 次为 0.75，4 次为 0.8）。草稿写入 `.byt/skills/.drafts`；置信度达到阈值时自动移动到活动技能目录，否则保留草稿等待 `approve`。

阈值优先级：`--auto-approve` > `BYT_SKILL_AUTO_APPROVE` > 配置项 `skillAutoApproveThreshold` > 默认 `0.7`；`--no-auto-approve` 可完全关闭自动批准。

## 长期记忆

`memory_save` / `memory_search` / `memory_forget` 让 agent 跨会话记住事实、偏好与决定；
检索是本地 BM25（中文字符二元组、轻量词干化、停用词）与向量相似度的混合排序：
默认使用零依赖的字符 n-gram 哈希向量，配置 `BYT_EMBEDDINGS_BASE_URL` /
`BYT_EMBEDDINGS_MODEL`（可选 `BYT_EMBEDDINGS_API_KEY`）后改用 OpenAI-compatible
`/embeddings` 接口。
近似重复的记忆会合并，较新的记忆在同等相关度下优先。也可以用 CLI 管理：

```bash
byt memory list
byt memory add "CI runs pnpm test on ubuntu" --tag ci
byt memory search staging
byt memory remove <id-prefix>
```

存储为 `~/.byt-harness/memory/memories.jsonl`（可用 `BYT_MEMORY_PATH` 覆盖）；
记忆按工作区归属，搜索时同时返回全局记忆和当前工作区的记忆。

## 配置

优先级：命令行参数 > 环境变量 > `~/.byt-harness/config.json` > 默认值。

```json
{
  "apiKey": "sk-...",
  "baseUrl": "https://api.openai.com/v1",
  "model": "gpt-4o-mini",
  "systemPrompt": "You are byt...",
  "contextWindow": 128000
}
```

环境变量：`BYT_API_KEY`、`BYT_BASE_URL`、`BYT_MODEL`、`BYT_SYSTEM_PROMPT`、
`BYT_MAX_TOKENS`、`BYT_TEMPERATURE`、`BYT_CONTEXT_WINDOW`、`BYT_CONFIG_PATH`、
`BYT_SESSIONS_DIR`。

## 会话、上下文与回放

每次运行默认创建会话：

```
~/.byt-harness/sessions/<id>/
  meta.json          # 工作区、模型、标题、时间
  transcript.jsonl   # user/assistant/tool 消息
  trace.jsonl        # 事件流（turn/tool/compact/error）
```

```bash
pnpm byt --continue "继续刚才的任务"        # 恢复当前工作区最近会话
pnpm byt --resume <id> "继续"               # 恢复指定会话（支持唯一前缀/短 ID）
pnpm byt --no-session "一次性任务"          # 不落盘
pnpm byt --context-window 32000 "..."       # 调整上下文预算（默认 128000）
pnpm byt --max-total-tokens 200000 "..."    # 限制单次运行累计 token（按 provider usage 计算）
pnpm byt --replay ~/.byt-harness/sessions/<id>/trace.jsonl
```

上下文超阈值时，主循环把较早历史压成结构化摘要（用户请求、助手结论、工具调用与结果），
保留最近消息原文；完整 transcript 仍保留在会话目录。进程被 kill 后，加载时会补齐缺失的
tool 结果并跳过截断的 JSONL 行，因此可以继续运行。

## 插件、subagent 与评测

插件模块导出 `createTools(api)`（或默认函数），返回工具数组；`api` 提供 `z`、
`defineTool`、`ToolError`。插件路径用 `--plugin` 传入，示例：

```js
// my-tools.mjs
export function createTools({ z, defineTool }) {
  return [defineTool({
    name: "word_count",
    description: "Count words in a file",
    readOnly: true,
    parameters: z.object({ path: z.string() }),
    async execute({ path }, ctx) {
      const fs = await import("node:fs/promises");
      const text = await fs.readFile(ctx.workspace.resolve(path), "utf8");
      return String(text.trim().split(/\s+/).length);
    },
  })];
}
```

`subagent` 把独立子任务交给没有对话历史、共享工作区的子 agent：`prompt` 跑一个，
`tasks`（2-4 个）并行跑多个并按任务标注结果；`agents`（2-4 个）可带角色
（researcher / implementer / reviewer），`strategy: "pipeline"` 时每个阶段的输出会传给下一阶段。
它适合并行调研、分阶段实现或自包含修改，子 agent 仍受同一权限门约束。

评测任务位于 `evals/tasks/<name>/`，`pnpm eval` 默认读取该目录，包含 `task.md`、可选的 `workspace/` 与 `setup.sh`，
以及 `verify.sh`。运行：

```bash
export BYT_API_KEY=...
pnpm eval                         # 全部任务，通过率/token/轮数报表
pnpm eval --task fix-add          # 单个任务
pnpm eval --repeat 3              # 重复 3 次，输出每任务通过率/平均 token/轮数
pnpm eval -j 4                    # 4 个任务并行（默认 1）
pnpm eval --json                  # 机器可读报告（repeat>1 时包含 runs + aggregate）
pnpm eval --list                  # 只列出任务，不需要 API key
```

当前 46 个任务覆盖：创建文件、修 bug、跨文件重命名、写测试、shell 检查、CLI 解析器修复、
多文件平均函数修复、并发缓存修复、大日志聚合、缓存恢复、日志汇总、跨文件库/订单管线，
富文本 DOCX 创建、多工作表 XLSX 创建、XLSX 公式单元格、
PPTX 表格/备注/嵌套项目符号、长文档末尾权威计费规则修复（`long-context-billing-addendum`）、
跨文件 handler 拆分（`cross-file-handler-split`）、多轮需求纠偏（`multi-turn-*`）、
安全注入分诊/秘密脱敏（`security-*`）、无 TTY 库存 REPL（`interactive-inventory-repl`），
以及 DOCX/XLSX/PPTX 读取与创建。
当前测试模型：**DeepSeek V4.1 Flash**（`deepseek-v4.1-flash`，OpenCode Go，2026-12-31，`-j 3`）：
46 个任务 × `--repeat 3` = 138 次尝试，原始结果 **136/138（98.55%）通过**；每次尝试平均
64,836 ± 35,060 tokens、17.1 ± 12.3s，合计 8,947,389 tokens，三轮共 803.4s（三轮分别
45/46、46/46、45/46）。其中 pricing 失败是验收脚本的两次误判：对折行 README 的
`basis points` 匹配失败，以及强制测试文件出现字面量 `1250`（模型用了 `2500` 等
等价 cases）；分别改为 `/basis\s+points/i` 并移除任意字面量断言后，该任务单独复跑
**3/3**。剩余唯一真实失败是 `long-context-billing-addendum`（2/3），修正验收后计
**137/138（99.28%）**。
新增任务结果：`multi-turn-duration-contract` 3/3、`interactive-inventory-repl` 3/3、
`security-prompt-injection-triage` 3/3、`security-secret-redaction` 3/3、
`multi-turn-pricing-correction` 修正验收后 3/3。
历史基线（SubQ Savant 1.4 Free，2026-12-17）：38/38 通过，1,753,417 tokens，470.3s。

OpenCode Go 使用 `https://opencode.ai/inference/go/v1` 作为 base URL；harness 会自动
发送 `x-opencode-session` 路由头。
