# byt-harness 规划

> 定位：一个**模型无关的 agent harness**——负责「模型 ↔ 工具 ↔ 上下文 ↔ 权限 ↔ 会话」的运行时，而不是某个具体 agent 产品。CLI 优先，先服务编码任务。

## 1. 定位与约束（已确认）

- 单用户本地优先；核心场景是编码/仓库操作，同时覆盖办公文档读写。
- TypeScript + Node 22+（本机 Node v26.13.1，pnpm 11.28.5）。
- 模型通过 OpenAI-compatible 接口接入，可配 `baseURL/model/apiKey`；Anthropic 适配器后置。
- 单进程 CLI；本地 HTTP server 与 TUI 已接入，仍不做云端/多租户。

## 2. 当前非目标

- 公开发布 npm（按用户要求暂缓，先打磨）。
- 云端会话、多租户、托管服务。
- 向量记忆 / RAG。
- 完整多 agent 编排（已有单层 subagent，并行编排后置）。
- 虚拟机级隔离（已有 OS 沙箱与权限门，VM/容器隔离后置）。

## 3. 核心设计

### 3.1 主循环

```
input → 组装上下文(system + 历史 + 压缩摘要 + 工作区信息)
      → 调模型(流式)
      → 有 tool_calls ? 权限门 → 并行执行 → 结果回填 → 继续
      → 无 tool_calls → 输出最终文本 → 落盘
```

必须支持：流式输出、`AbortSignal` 取消、最大轮数/预算、工具错误回传模型、工具结果截断。

### 3.2 工具（v0）

| 工具 | 说明 |
|---|---|
| `read_file` | 带行号、支持 offset/limit |
| `write_file` | 写临时文件后 rename，避免半写 |
| `write_docx` / `write_xlsx` / `write_pptx` | 生成 Word / Excel / 演示文稿 |
| `edit_file` | 精确字符串替换，失败给出最近似片段 |
| `list_dir` / `glob` / `grep` | 只读检索 |
| `run_command` | 工作目录内执行，默认需审批 |
| `todo_write` | 会话内待办，用于长任务 |
| `subagent` | 单层子任务，隔离上下文 |
| `read_tool_output` | 分页读取被落盘的大工具输出 |
| `mcp_*` / 插件工具 | 外部 MCP server 与本地插件 |

工具 schema 用 zod 定义并自动生成 JSON Schema；工具实现与注册表解耦，为插件化做准备。

### 3.3 权限模型

- 模式：`read-only` / `plan` / `ask`（默认）/ `allowlist` / `yolo`。
- 路径必须落在 workspace root 内（realpath 校验，防 symlink 逃逸）。
- 命令默认逐次审批；denylist 拦 `rm -rf /`、`curl | sh` 等；审批结果写入 trace。
- `plan` 模式：只允许只读工具，不写入文件或执行命令。

### 3.4 上下文

- token 估算以 provider usage 为准，本地估算兜底。
- 超过阈值触发压缩：保留 system + 最近 N 轮 + 结构化摘要（目标/已完成/待办/关键文件）。
- 大输出落盘到会话目录，上下文只留摘要 + 路径（已实现：超过 40k 字符写入
  `<session>/artifacts/`，模型用 `read_tool_output` 分页读取）。
- 文件读取带 mtime/hash，重复读直接命中缓存。

### 3.5 会话与可观测

- 存储：`~/.byt-harness/sessions/<id>/{meta.json,transcript.jsonl}`。
- `--continue` / `--resume <id>`；`--print` 非交互模式（CI 用）。
- 事件总线记录 turn / tool / model / cost；trace 可 replay 复现一次运行。

## 4. 里程碑与验收标准

### M0 骨架（0.5–1 天）

- pnpm + tsconfig + `src/cli.ts` + 配置加载 + provider 适配器 + 单轮流式输出。
- **验收**：`pnpm byt "say hi"` 能流式输出；缺 key 时报错清晰；`--model/--base-url` 生效。

### M1 工具循环（2–3 天）

- 工具注册表 + zod 校验 + 8 个基础工具 + 权限门 + 取消 + 最大轮数。
- **验收**：在 fixture 仓库里修好一个预置 failing test；全程有审批记录；Ctrl-C 中断后无半写文件。

### M2 上下文与会话（2–3 天）

- token 预算、自动压缩、会话持久化/resume、JSONL trace、replay。
- **验收**：构造 200k token 压力会话，压缩后任务仍能完成；kill 后 resume 可继续；trace 能 replay。

### M3 安全与交互（2 天）

- 路径 jail（含 symlink 解析）与越界测试、命令 denylist、写操作 diff 预览、plan 模式、`--print/--json`。
- **验收**：越界路径与危险命令被拦截并说明原因；plan 模式零写入；CI 非交互可跑。

### M4 扩展与评测（3–5 天）

- 插件式工具 API、subagent 工具、eval runner 与报告。
- **验收**：5 个 eval 任务一键跑出通过率/token/轮数报表；新增工具无需改核心。

总计约 2 周（单人）。

## 5. 目录结构

```
src/
  cli.ts, harness.ts, chat.ts, tui.tsx, config.ts, args.ts
  agent/{loop,prompt}.ts
  context/{tokens,compact}.ts
  providers/{types,openai,sse}.ts
  tools/{registry,fs,read-cache,search,shell,todo,plugin,subagent,docx,office,pptx,artifact}.ts
  office/{zip,docx,xlsx,pptx,pdf,*-write}.ts
  session/{store,history,replay}.ts
  eval/{runner,cli}.ts
  server/{app,cli,web}.ts
  mcp/{client,manager,server,config}.ts
  permissions.ts, sandbox.ts, workspace.ts, trace.ts, doctor.ts, init.ts
evals/tasks/<name>/{task.md,setup.sh,verify.sh}
PLAN.md
```

## 6. 已确认决策

| # | 决策 | 结论 |
|---|---|---|
| D1 | 语言/运行时 | TypeScript + Node 22+ |
| D2 | provider | OpenAI-compatible 优先 |
| D3 | 产品形态 | CLI + TUI + 本地 HTTP/Web + 可嵌入库 |
| D4 | 默认权限 | `ask` |
| D5 | 是否发布 npm | 暂不发布，先打磨 |

## 7. 风险

- **provider 流式工具调用差异**：适配器层统一为内部事件，不让差异泄漏进主循环。
- **压缩质量**：先规则化摘要（目标/决定/待办/文件），不做自由总结；保留最近工具结果原文。
- **命令执行安全**：默认审批 + jail + denylist，明确「不是沙箱」；后续接 `sandbox-exec`。
- **评测噪声**：固定 fixture、固定 seed、每任务跑 3 次取通过率。

## 8. 进度

- [x] M0 骨架 —— 2026-12-10
- [x] M1 工具循环 —— 2026-12-10：8 个工具、工作区 jail、权限门/交互审批、
  流式工具调用组装、并行只读执行、JSONL trace、55 个测试（含 CLI + SSE 端到端）
- [x] M2 上下文与会话 —— 2026-12-10：128k 默认预算、规则化压缩（200k 压力测试）、
  会话目录与 resume/`--continue`、被 kill 后 transcript 修复、trace 默认落会话目录、
  `--replay`。
- [x] M3 安全与交互 —— 2026-12-10：realpath/symlink jail 测试、命令 denylist、
  write/edit 审批 diff、plan 零写入、`--json` 单行结果；85 个测试
- [x] M4 扩展与评测 —— 2026-12-10：插件式工具 API、`subagent`、eval runner/report
  与 5 个任务；89 个测试
- [x] M5 公开库与 headless runtime —— 2026-12-10：`Harness`/`createHarness` API、
  事件流与聚合结果、权限/会话/trace 注入、包 exports 与 `.d.ts`；95 个测试
- [x] M6 MCP 工具接入 —— 2026-12-10：stdio JSON-RPC client、initialize/tools/list/tools/call、
  MCP tool 适配器、`--mcp`/`--mcp-config`、生命周期清理；102 个测试
- [x] M7 HTTP API 与 Web UI —— 2026-12-10：`byt serve`、health/sessions/run SSE API、
  最小浏览器 UI、回环绑定与安全默认值；104 个测试
- [x] M8 CLI/eval 强化 —— 2026-12-10：`byt mcp-serve`（MCP server）、`eval --list`、
  3 个更难评测任务（共 8 个）、权限门复用；106 个测试；
  DeepSeek V4.1 Flash 1017 基线 8/8、96,437 tokens、116.8s（seatbelt 下）
- [x] M9.1 命令沙箱 —— 2026-12-10：macOS seatbelt（读系统/工作区、写工作区/临时/缓存、
  禁网、拒绝敏感 home 路径）、Linux bwrap、`--no-sandbox`/`BYT_SANDBOX=off` 显式逃逸、
  3 个逃逸测试；110 个测试（含 `/private` realpath 解析回归）
- [x] M9.2 CI 与打包 smoke —— 2026-12-10：GitHub Actions Node 22/24；`pnpm pack` 后临时安装，
  验证 `byt --version`、库 exports、MCP initialize/tools/list；不发布 npm
- [x] M9.3 HTTP 鉴权 —— 2026-12-10：`--token`/`BYT_SERVER_TOKEN`、`/api/*` bearer 校验、
  非回环无 token 拒绝启动、Web UI token 提示；111 个测试
- [x] M9.4 HTTP 会话并发保护 —— 2026-12-10：同一 session 同时只允许一个 `/api/run`，
  冲突返回 409，客户端断开自动释放；112 个测试

## 10. 产品打磨方向（进行中）

- 用户使用简单、低心智负担
- 最大程度发挥模型能力
- 覆盖编程与办公全场景

- [x] M10.1 交互式终端 —— 2026-12-10：无 prompt 时进入 chat；`/help`、`/new`、
  `/session`、`/sessions`、`/exit`；复用 Harness、工具审批与会话；交互审批共用 readline。
  112 个测试；手动 pty 验证读工具、写工具审批、多轮会话。
- [x] M10.2 全屏 TUI —— 2026-12-10：Ink 8 + React 19；`byt --tui`；固定头部/状态栏、
  流式回答、工具卡片、输入历史、PgUp/PgDn 滚动；审批 y/a/n；Ctrl+C 取消/退出；
  `--tui` 与 print/json/replay 互斥。113 个测试；pty 验证 `/help`、`/exit`、流式回答和写审批。
- [x] M11.1 TUI 可用性增强 —— 2026-12-10：Markdown/代码块、工具 diff 预览、审批面板
  展示完整 summary、多行粘贴与 Ctrl+J 换行、`/resume` 会话恢复、窄终端适配。
  118 个测试；pty 验证审批 diff、命令输入和会话退出。
- [x] M12.1 评测扩充 —— 2026-12-11：新增 10 个任务（多文件、办公 CSV/JSON、日志汇总、
  异步缓存恢复），共 18 个；DeepSeek V4.1 Flash 18/18 单轮 234,419 tokens / 252.8s。
  任务仍偏饱和，下一步需引入更长上下文和更复杂的跨文件改动。
- [x] M12.2 办公文档评测 —— 2026-12-11：新增 DOCX 文本还原、XLSX 分数汇总两个任务，
  共 20 个；DeepSeek V4.1 Flash 20/20 单轮 302,498 tokens / 250.6s。
  两个任务均验证 `read_file` 的 Office 提取路径。
- [x] M12.3 PPTX 评测 —— 2026-12-11：新增 PPTX 大纲提取，共 21 个；全量 21/21
  单轮 363,278 tokens / 342.4s。
- [x] M12.4 XLSX 创建评测 —— 2026-12-11：新增创建 Excel 的评测任务，共 22 个；
  全量 22/22 单轮 379,638 tokens / 327.4s。
- [x] M12.5 DOCX 创建评测 —— 2026-12-11：新增创建 Word 的评测任务，共 23 个；
  全量 23/23 单轮 362,850 tokens / 360.3s。
- [x] M12.6 PPTX 创建评测 —— 2026-12-11：新增创建演示文稿的评测任务，共 24 个；
  全量 24/24 单轮 415,318 tokens / 329.6s。
- [x] M12.7 长上下文/调试评测 —— 2026-12-11：新增 `debug-async-cache`（并发缓存修复）
  与 `large-log-triage`（约 1.2MB 日志聚合），共 26 个任务；DeepSeek V4.1 Flash
  26/26 单轮 480,857 tokens / 345.2s。任务仍偏饱和，下一步需要更长跨文件任务。
- [x] M13.1 Provider 可靠性 —— 2026-12-11：429/5xx/初始网络错误指数退避，
  尊重 `Retry-After`，最多 2 次；流式输出后不重放；新增 3 个测试（共 121 个）。
- [x] M13.2 Office 文档读取 —— 2026-12-11：`read_file` 直接解析 `.docx` 段落和
  `.xlsx` 首个工作表，零额外运行时依赖；ZIP 解压有单条目/总大小限制；3 个测试（共 124 个）。
  已用真实 DOCX/XLSX 让 agent 读出备忘录并汇总分数。
- [x] M13.3 环境自检 —— 2026-12-11：新增 `byt doctor`，检查 Node >=22.6、配置权限、
  API key、工作区、会话目录和沙箱；`--workspace` 可指定目录；2 个测试（共 126 个）。
  不再需要靠一次失败请求判断配置是否可用。
- [x] M13.4 项目上下文与 PPTX —— 2026-12-11：自动读取根目录 `AGENTS.md`/`CLAUDE.md`
  加入 system prompt（16 KiB 上限）；`read_file` 支持 PPTX 按页提取；2 个 prompt 测试
  + 1 个 PPTX 测试（共 129 个）。
- [x] M13.5 初始化命令 —— 2026-12-11：新增 `byt init`，生成权限 600 的最小配置；
  默认不覆盖，`--force` 才替换；不自动持久化环境变量 key；2 个测试（共 131 个）。
- [x] M13.6 项目指令边界 —— 2026-12-11：`AGENTS.md`/`CLAUDE.md` 必须位于工作区内，
  拒绝指向外部的符号链接；最多读取 16 KiB，不整文件载入；新增 1 个测试（共 132 个）。
- [x] M13.7 XLSX 写入 —— 2026-12-11：新增 `write_xlsx`，用行/列数据生成单工作表
  `.xlsx`（inline string + number，字符串不解释为公式）；自研最小 ZIP writer；
  新增 3 个测试（共 135 个），并新增创建 Excel 的评测任务。
- [x] M13.8 DOCX 写入 —— 2026-12-11：新增 `write_docx`，纯文本每行生成一个段落，
  复用最小 ZIP writer；新增 3 个测试（共 138 个），并新增创建 Word 的评测任务。
- [x] M13.9 PDF 读取 —— 2026-12-11：`read_file` 对 `.pdf` 调用可选 `pdftotext`
  （Poppler），60s 超时、20MiB 上限；缺失时给出可操作错误；`doctor` 检查工具；
  新增 2 个测试（共 140 个）。
- [x] M13.10 PPTX 写入 —— 2026-12-11：新增 `write_pptx`，用 `pptxgenjs` 生成宽屏
  演示文稿（标题/要点，最多 100 页）；新增 3 个测试（共 143 个），并新增创建 PPTX
  的评测任务。
- [x] M13.11 启动优化 —— 2026-12-11：TUI 的 Ink/React 与 `pptxgenjs` 改为按需动态
  导入，普通 CLI 启动不再加载它们。
- [x] M13.15 读取缓存 —— 2026-12-11：`read_file` 按路径/窗口/文件指纹缓存文本、
  Office、PDF 提取结果；mtime+size 失效，进程内写入/编辑主动失效；64 条/8M 字符
  LRU；新增 1 个测试（共 145 个）。
- [x] M13.16 跨文件评测 —— 2026-12-11：新增 `multi-file-library`（3 个源文件、6 个测试、
  跨文件库存/日期/费用）与 `multi-file-orders`（4 个源文件、7 个测试、金额/折扣/税/
  库存/报表）；全量 28/28 单轮 591,027 tokens / 495.1s。
- [x] M13.14 大输出落盘 —— 2026-12-11：超过 40k 字符的工具结果写入会话
  `artifacts/`，上下文只保留前 4k 预览和文件名；新增只读 `read_tool_output`
  （行 offset/limit，路径 jail），新增 1 个测试（共 144 个）。复跑 26 个评测
  26/26，496,281 tokens / 344.6s；`large-log-triage` 从 9 turns/53k 降到
  6 turns/21k。

- [x] M13.17 Web UI 会话历史 —— 2026-12-11：点击会话加载 `/api/sessions/:id`，
  展示用户/助手消息、工具调用与结果；新增脚本语法/接口回归测试（共 146 个）。

- [x] M13.18 累计 token 预算 —— 2026-12-11：`--max-total-tokens` / `BYT_MAX_TOTAL_TOKENS` /
  `maxTotalTokens`；在每轮开始前按 provider usage 检查累计预算，超限时停止并报错；
  新增 3 个测试（共 147 个）。
- [x] M13.19 富文本 DOCX —— 2026-12-11：`write_docx` 接受结构化块（标题 1-6、项目符号、
  自动编号、表格含表头、分隔线、段落），纯文本仍兼容；表格行列上限与 XML 转义；
  修正连续编号在普通段落后重置；新增 3 个测试（共 163 个）。
- [x] M13.20 富文本 DOCX 评测 —— 2026-12-11：新增 `office-docx-rich` 任务，模型使用
  结构化块创建含标题/表格/段落的 DOCX；DeepSeek V4.1 Flash 单次通过（25 turns、
  156,052 tokens、141.7s）。评测任务总数 29。
- [x] M13.21 多工作表 XLSX —— 2026-12-11：`buildXlsx` 接受 `{sheets:[{sheet,rows}]}`，
  生成多张命名工作表（名称清洗/去重，最多 50 张）；`write_xlsx` 保持单表 `rows`
  参数兼容并支持 `sheets`；`read_file` 对 XLSX 增加 `sheet` 参数（名称或 1-based 序号），
  缓存键隔离；新增 4 个测试（共 167 个）。
- [x] M13.22 多工作表 XLSX 评测 —— 2026-12-11：新增 `office-xlsx-multisheet` 任务，
  模型用 `sheets` 参数创建含两张命名工作表的 xlsx；DeepSeek V4.1 Flash 单次通过
  （11 turns、52,061 tokens、44.2s）。评测任务总数 30。
- [x] M13.23 XLSX 公式单元格 —— 2026-12-11：`buildXlsx` 支持 `{formula, value?}` 单元格，
  输出 `<f>` + 可选 `<v>` 缓存值；字符串仍一律按 inlineStr 写入，不会被当成公式；
  `write_xlsx` schema 接受公式对象；新增 2 个测试（共 169 个）。
- [x] M13.24 XLSX 公式评测 —— 2026-12-11：新增 `office-xlsx-formula` 任务，模型写入
  `{formula,value}` 单元格；DeepSeek V4.1 Flash 单次通过（13 turns、65,862 tokens、42.7s）。
  评测任务总数 31。
- [x] M13.25 DOCX 行内格式 —— 2026-12-11：`buildDocx` 段落/标题/列表/表格单元格支持
  `**bold**`、`*italic*`/`_italic_`、`` `code` ``，生成真正的 `<w:b/>`、`<w:i/>` 和
  Courier New run；未配对的标记保持字面量；python-docx 实测可识别格式。新增 1 个测试
  （共 170 个）。
- [x] M13.26 DOCX 表格读取 —— 2026-12-11：`extractDocxText` 保留表格结构，单元格以
  `\t` 分隔、行以换行分隔；普通段落行为不变。新增 1 个测试（共 171 个）。
- [x] M13.27 富文本 PPTX —— 2026-12-12：`write_pptx` 支持 subtitle、嵌套/粗体 bullets、
  表格与演讲者备注；PPTX 读取保持文本提取。新增 `office-pptx-rich` 评测任务，
  DeepSeek V4.1 Flash 单次通过（5 turns、24,640 tokens、16.7s）。评测任务总数 32。
- [x] M13.30 批量编辑 —— 2026-12-12：`edit_file` 新增 `edits:[{old_string,new_string,replace_all?}]`
  批量原子编辑；全部匹配成功才写入，任一失败整批中止且不落盘；原有单处编辑参数兼容。
  新增 2 个测试（共 175 个）。
- [x] M13.31 公式缓存字符串修复 —— 2026-12-12：公式单元格的字符串缓存结果现在带
  `t="str"`，避免 Excel 显示 `#VALUE!`；数字缓存保持默认类型。新增 1 个回归测试（共 176 个）。
- [x] M13.36 会话 Markdown 导出 —— 2026-12-12：新增 `byt export <id> | --latest`，
  导出完整会话为 Markdown（元信息、用户/助手消息、可选工具记录与 system prompt），
  `--output`/`--force`/`--no-tools`/`--system`/`--json`；库导出 `renderSessionMarkdown`/
  `exportSessionMarkdown`；4 个测试（共 180 个）。
- [x] M13.37 会话列表命令 —— 2026-12-12：新增 `byt sessions`，按更新时间倒序列出会话
  （id/标题/模型/相对时间），`--workspace`/`--limit`/`--json`；2 个测试（共 183 个）。
- [x] M13.38 系统提示办公工具引导 —— 2026-12-12：在默认 system prompt 中明确
  `read_file` 支持 .docx/.xlsx/.pptx/.pdf 与 sheet 参数，以及 write_xlsx/write_docx/
  write_pptx 创建真实 Office 文件；新增 2 个测试（共 185 个）。
- [x] M13.39 多表 XLSX 读取可见性 —— 2026-12-12：`read_file` 读取多工作表 xlsx 时，
  头部列出全部工作表名与当前选中项，模型可据此决定读取哪个 sheet；新增 2 个测试（共 187 个）。
- [x] M13.40 grep 跳过文件可见性 —— 2026-12-12：`grep` 对超过 1 MiB 的文件不再静默跳过，
  结果中明确列出被跳过的文件与大小；避免大日志里误报「无匹配」；新增 1 个测试（共 185 个）。
- [x] M13.41 grep 搜索 Office —— 2026-12-12：`grep` 新增 `include_office`，开启后对
  `.docx`/`.xlsx`/`.pptx`/`.pdf` 提取文本再匹配（默认关闭避免开销）；新增 1 个测试（共 186 个）。
- [x] M13.40 全量回归 —— 2026-12-12：系统提示办公引导、read_file 多表可见性、
  grep include_office/大文件提示上线后，全量 32/32 单轮 1,273,827 tokens / 604.9s；
  README/evals 基线同步更新。
- [x] M13.41 XLSX 全文搜索 —— 2026-12-12：`grep --include_office` 对 .xlsx 逐工作表提取，
  不再只搜第一张表；新增 1 个测试（共 187 个）。
- [x] M13.42 失败轨迹评测 —— 2026-12-12：新增 `debug-from-log`（194KiB 噪声日志 +
  误导性 stale 行，定位失败并修复 2 个源码 bug），共 33 个任务；单独 1/1，
  6 turns / 49,705 tokens / 23.1s。
- [x] M13.43 版本一致性 —— 2026-12-12：`readVersion()` 抽到 `src/version.ts` 共享，
  CLI 与 MCP server 都从 package.json 读取版本，消除 MCP 硬编码 0.9.0 的陈旧值；
  内部工具与库导出亦可见。测试仍为 187 个。
- [x] M13.44 会话短 ID 解析 —— 2026-12-12：`SessionStore.resolve()` 支持完整 ID、
  唯一后缀/前缀/子串匹配并区分歧义（`AmbiguousSessionError`）；`shortId()` 返回去掉日期前缀的
  可读短 ID；TUI/Web UI 显示短 ID；`--resume`/`byt export` 接受短 ID。189 个测试。
- [x] M13.45 工作区路径过滤修复 —— 2026-12-14：`byt sessions -C` 与 `--resume` 的
  工作区比较改用 realpath，符号链接路径（macOS `/tmp` → `/private/tmp`）不再导致
  会话匹配失败；`resolve()` 中 workspace 仅作歧义消解，完整 ID 可跨工作区恢复。
  190 个测试。
- [x] M13.46 编辑失败提示 —— 2026-12-14：`edit_file` 在 `old_string` 未命中时给出
  最接近的行窗口（`Closest match at lines X-Y`），帮助模型自我纠正空白/拼写漂移；
  无相似内容时不添加噪声。新增 2 个测试（共 192 个）。
- [x] M13.47 多阶段评测任务 —— 2026-12-14：新增 `quarterly-close`（修 CSV 报表脚本的
  两个 bug、跑出 `report.json`、用 `write_docx` 生成汇总），13 turns / 84,027 tokens，
  明显高于普通任务的 3-6 轮，用于区分模型；共 34 个任务。
- [x] M13.48 评测并行执行 —— 2026-12-14：`byt eval -j/--jobs <n>` 用 worker pool 并行跑
  任务，结果仍按任务顺序返回；每个任务本来就在独立临时工作区运行，并行是安全的；
  新增 1 个测试（共 193 个）。全量 34 任务回归耗时从约 11 分钟降到可接受范围。
- [x] M13.49 doctor JSON 输出 —— 2026-12-14：`byt doctor --json` 输出结构化报告供脚本/
  CI 使用；新增 1 个测试（共 194 个）。
- [x] M13.50 write_docx 结构化参数容错 —— 2026-12-14：模型有时把结构化块数组序列化成
  JSON 字符串，`content: string | DocxBlock[]` 联合类型会把它当纯文本书写（静默错误）。
  现在若字符串是合法 JSON 且每项都是块对象，就按结构化块处理；普通方括号文本保持不变。
  `office-docx-rich` 从 30 轮超时/失败降到 3 turns / 14,168 tokens 通过；新增 2 个测试
  （共 196 个）。
- [x] M13.51 数组参数容错 —— 2026-12-14：模型偶尔把数组参数序列化成 JSON 字符串；
  `z.preprocess` 统一恢复（`write_xlsx` 的 rows/sheets、`write_pptx` 的 slides、
  `edit_file` 的 edits、`todo_write` 的 todos），非法内容仍按普通校验错误处理；
  新增 4 个测试（共 200 个）。
- [x] M13.52 文件工具错误信息 —— 2026-12-14：`read_file`/`edit_file` 对不存在的文件返回
  `File not found: <path>`（不再暴露 ENOENT 原始错误），对目录提示改用 `list_dir`；
  新增 1 个测试（共 201 个）。
- [x] M13.53 只读工具路径错误 —— 2026-12-15：`list_dir`/`glob`/`grep` 对不存在的路径返回
  `Directory not found` / `Path not found`，与 `read_file` 一致，不再暴露 ENOENT；
  新增 1 个测试（共 202 个）。
- [x] M13.54 命令执行加固 —— 2026-12-15：`run_command` 不再把 `BYT_API_KEY`/
  `OPENAI_API_KEY` 传给子进程（避免任意命令读到 harness 凭据）；`cwd` 不存在时返回
  `Working directory not found` 而不是 ENOENT；新增 2 个测试（共 204 个）。
- [x] M13.55 chat 命令对齐 —— 2026-12-15：行式 chat 新增 `/resume <短 ID>`，`/sessions`
  与 `/session` 显示短 ID 和当前工作区，与 TUI 保持一致（仍为 204 个测试，chat 为交互层）。
- [x] M13.56 全量回归复跑 —— 2026-12-15：工具错误信息、命令环境加固后 34/34 通过，
  945,799 tokens / 142.7s（`-j 3`）；基线同步。
- [x] M13.57 CRLF 编辑兼容 —— 2026-12-15：`edit_file` 在精确匹配失败且文件是 CRLF 时，
  用 CRLF 规格化 old/new 再匹配，写入仍保持 CRLF，Windows 风格文件不再莫名失败；
  新增 1 个测试（共 205 个）。
- [x] M13.58 大文件分段读取 —— 2026-12-15：`read_file` 对超过 2 MiB 的文本文件不再直接拒绝，
  而是用 readline 流式读取请求的行窗口（offset/limit），只保留需要的行；二进制文件仍在
  读取前拒绝；新增 2 个测试（共 207 个）。
- [x] M13.59 Office 审计评测 —— 2026-12-15：新增 `office-audit`（用 grep --include_office
  在 DOCX 合同里找 termination，读 XLSX `Rates` 表取 North 费率，写出精确 JSON）；
  参考解通过，DeepSeek 4 turns / 19,507 tokens 通过；共 35 个任务。
- [x] M13.60 35 任务全量回归 —— 2026-12-15：新增大文件分段读取、CRLF 编辑、office-audit
  后全量 35/35 通过，909,981 tokens / 156.8s（`-j 3`）；基线同步。
- [x] M13.61 grep 大文件与长行 —— 2026-12-15：`grep` 对超过 1 MiB 的文本文件改为流式逐行
  搜索（二进制文件仍跳过），不再只报告 skipped；超长匹配行以匹配位置为中心截取 500 字符，
  避免压缩代码/日志里看不到命中的关键字；新增 3 个测试（共 209 个）。
- [x] M13.62 文档整理 —— 2026-12-15：README 增加「功能概览」与「相对其他 agent 的亮点与不足」
  （定性、诚实列出短板），便于快速了解项目定位。
- [x] M13.63 技能置信度与自动批准 —— 2026-12-15：候选技能计算 0-1 置信度
  `(runs/(runs+1)) × (0.6 + 0.4 × runs/successful)`；`learn` 在置信度达到阈值时自动
  批准草稿，阈值可通过 `--auto-approve`、`BYT_SKILL_AUTO_APPROVE`、
  `skillAutoApproveThreshold` 配置，`--no-auto-approve` 可关闭；`--dry-run` 显示置信度
  与是否会批准；新增 4 个测试（共 212 个）。
- [x] M13.64 图像输入 —— 2026-12-15：`--image`（可重复，PNG/JPEG/WebP/GIF，≤4 张、
  每张 ≤5 MiB）以 data URL 附加到用户消息，provider 在发送时转换为 OpenAI
  `image_url` content part；chat/TUI 附加到第一条消息；新增 4 个测试（共 216 个）。
- [x] M13.65 Web 访问工具 —— 2026-12-15：新增 `fetch_url`（仅 http/https，拒绝内嵌凭据，
  解析后校验所有地址，阻止回环/私有/链路本地/元数据地址，手动跟随最多 3 次重定向并逐跳复检，
  2 MiB 响应上限，20s 超时，HTML 转可读文本）与 `web_search`（DuckDuckGo HTML 端点，
  尽力而为，含结果解析）；网络访问是显式、需审批的工具，`run_command` 仍保持无网络沙箱；
  新增 4 个测试（共 220 个）。
- [x] M13.66 Git 工具流 —— 2026-12-15：新增只读 `git_info`（status/diff/log/show/branch）
  与需审批的 `git_change`（add/commit，仅本地、不联网）；`GIT_PAGER=cat`，30s 超时，
  输出上限；新增 2 个测试（共 222 个）。
- [x] M13.67 并行 subagent —— 2026-12-15：`subagent` 新增 `tasks`（2-4 个），并发运行并
  分别标注成功/失败结果与总体成功数；`prompt` 与 `tasks` 互斥；新增 2 个测试（共 224 个）。
- [x] M13.68 Office 排版增强 —— 2026-12-15：`write_xlsx` 自动按内容计算列宽（8-60，
  Excel 单位）并支持每表 `column_widths` 覆盖；`write_docx` 的段落/标题支持
  `align`（left/center/right/justify）与 `page_break` 块。已用 openpyxl 与 python-docx
  验证生成文件可被真实解析器正确读取；新增 2 个测试（共 226 个）。
- [x] M13.69 LSP 工具 —— 2026-12-15：自研最小 LSP client（stdio JSON-RPC、Content-Length
  分帧、请求超时、诊断通知、消息/超时上限），`lsp` 工具支持 diagnostics/definition/hover/
  references，按扩展名选择 `--lsp <ext>=<command>` 配置的服务器；位置为 1-based，
  文件与位置均校验，调用后总是 shutdown/exit。已用 clangd 实测定义跳转、悬停和诊断；
  新增 4 个测试（共 230 个）。
- [x] M13.70 发布元数据与 doctor 检查 —— 2026-12-15：package.json 增加 repository/
  homepage/bugs；`byt doctor` 增加 git 可用性检查。
- [x] M13.71 补足能力后的全量回归 —— 2026-12-15：图像、Web、git、LSP、并行 subagent、
  表格列宽/对齐/分页后 35/35 通过，1,310,676 tokens / 195.7s（`-j 3`）；基线同步。
- [x] M13.72 Web UI 图像输入与完善 —— 2026-12-15：Web UI 支持选择/粘贴/拖拽图片
  （≤4 张、每张 ≤2 MiB），缩略图预览与删除，随 `/api/run` 发送；服务端校验 data URL
  （仅 png/jpeg/webp/gif、大小与数量），`/api/run` 请求体上限 16 MiB；会话重开时显示
  图片；`context_compact` 事件可见；输出仅在接近底部时自动滚动。已用 headless Chrome
  实测：预览 1 张、真实模型看图回答、发送后清空、重开会话仍显示缩略图；新增 2 个测试
  （共 231 个）。
- [x] M13.73 Web UI Markdown 渲染 —— 2026-12-15：助手回复按 Markdown 渲染（标题、无序/有序
  列表、代码块、引用、分隔线、粗体、行内代码、仅 http(s) 链接），先转义再生成 HTML，
  流式期间每 80ms 节流重绘；修复带语言标记的代码围栏把 ``` 行写进代码块的问题；
  新增 1 个测试（共 233 个），并用 headless Chrome + 真实模型验证渲染结果。
- [x] M13.74 serve 参数对齐 —— 2026-12-15：`byt serve` 支持 `--plugin` 与 `--lsp`，
  help 补齐 `--no-sandbox`；非法 `--lsp` 值与插件加载失败都返回退出码 2 并说明原因。
- [x] M13.75 更难的跨文件评测 —— 2026-12-16：新增 `extract-module`：三个模块重复实现
  `formatMoney` 且一份有 bug，要求提取共享实现并 re-export 同一函数对象；参考解通过，
  DeepSeek V4.1 Flash 6 turns / 42,234 tokens 通过；共 36 个任务。
- [x] M13.76 XLSX 布尔单元格 —— 2026-12-16：`write_xlsx` 接受 true/false，写成 `t="b"`
  的 1/0 单元格；新增 1 个测试（共 234 个）。
- [x] M13.77 大日志取证评测 —— 2026-12-16：新增 `large-log-forensics`：2.6 MB 日志、
  `status=500` 按端点求和，单条最慢请求故意属于另一端点；参考解通过，DeepSeek
  8 turns / 54,476 tokens 通过；共 37 个任务。
- [x] M13.78 Web 会话重命名/删除 —— 2026-12-16：`SessionStore.rename/remove`，HTTP
  `PATCH/DELETE /api/sessions/:id`（404/400 处理），Web UI 每项增加 ✎/× 按钮。
  已用 headless Chrome 验证重命名与删除后列表即时更新。
- [x] M13.79 DOCX 超链接与图片 —— 2026-12-16：段落/标题/表格内的 `[label](url)` 生成
  `<w:hyperlink>` + 外部关系 + Hyperlink 样式（非 http(s) 只保留纯文本）；`image` 块读取
  工作区图片（PNG/JPEG/GIF，≤10 MiB），解析尺寸保持比例，写入 media、关系、drawing XML
  和 content types。用 python-docx 验证超链接地址与 inline picture 尺寸；新增 5 个测试
  （共 241 个）。
- [x] M13.80 Anthropic provider 适配器 —— 2026-12-16：`--provider openai|anthropic`
  （`BYT_PROVIDER`/配置项 `provider`），把内部 OpenAI 风格消息转换为 Messages API
  （system 提取、tool_use/tool_result、图片 base64、tools → input_schema），解析
  Anthropic SSE（text_delta、input_json_delta、usage、stop_reason 映射）；新增 3 个测试
  （共 244 个）。IDE 集成未做，按「或」选择了 provider 适配器。
- [x] M13.81 Office 深化（样式/图片/图表）—— 2026-12-16：XLSX 增加去重的 fonts/fills/
  numFmts/cellXfs 样式表（bold/italic/color/fill/format）、每表图表（bar/line/pie，
  含 drawing/rels/content-types）与列宽；PPTX 支持图片（位置/尺寸/alt）和 bar/line/pie
  图表。用 openpyxl 验证样式、数字格式、列宽，并检查所有 XML 格式正确；新增 2 个测试
  （共 246 个）。
- [x] M13.82 长期记忆与检索 —— 2026-12-16：`MemoryStore`（JSONL、工作区归属、
  BM25-lite 词法检索、损坏行跳过、容量上限），`memory_save/search/forget` 工具，
  `byt memory list/add/search/remove` CLI，`BYT_MEMORY_PATH` 可覆盖路径。已用真实模型
  跨进程验证「保存 → 新会话检索」；新增 5 个测试（共 251 个）。
- [x] M13.83 多阶段事故复盘评测 —— 2026-12-16：新增 `incident-postmortem`：可见失败测试
  暴露 3 个 bug（FATAL 漏计、峰值分钟与错误码的并列排序），修复后运行脚本写
  metrics.json，再用 `write_docx` 生成含标题/段落/表格的报告；setup 生成确定性日志，
  verify 精确比对指标与 DOCX 结构。参考解通过，DeepSeek 8 turns / 87,410 tokens 通过；
  共 38 个任务。
- [x] M13.84 38 任务全量验收 —— 2026-12-17：新增 Anthropic 适配器、Office 样式/图表/
  图片、长期记忆、两个更难评测后，全量 38/38 通过，1,698,468 tokens / 162.1s（`-j 3`）；
  基线同步。
- [x] M13.85 记忆检索优化 —— 2026-12-17：真正的 BM25（k1=1.2、b=0.75、字段加权）、
  NFKC 归一化、CJK 字符二元组、停用词与保守词干化；近似重复记忆按 Jaccard ≥0.8 合并
  （同工作区、标签并集、保留 id），并按 30 天半衰期做时间衰减。新增 3 个测试。
- [x] M13.86 工作区索引与检索评测 —— 2026-12-17：`DocumentIndex` 递归遍历工作区
  （忽略 node_modules/.git/dist 等与二进制文件，文件 ≤1 MiB），按 60 行/10 行重叠分块，
  块携带路径、行范围和最近的 Markdown 标题；BM25 对正文、路径、标题分别加权。新增只读
  `workspace_search` 工具（按 Workspace 实例缓存索引、路径 jail、返回片段与分数）。
  新增检索评测集 `evals/retrieval`（12 篇文档、20 条中英文查询），测试断言
  recall@3 ≥ 0.9 且 MRR ≥ 0.75（实测 0.95 / 0.95）。新增 4 个测试（共 259 个）。
- [x] M13.87 合并记忆的提示 —— 2026-12-17：CLI 与 `memory_save` 在近似重复被合并时显示
  `Updated <id>` 而不是 `Saved <id>`，标签并集可见。
- [x] M13.88 SubQ Savant 模型验证与 Web 表格渲染 —— 2026-12-17：用户指定测试模型
  `subq-savant-1.4-free`（OpenCode Go 端点可用）；全量 38/38 通过，1,753,417 tokens /
  470.3s（`-j 3`），基线文档更新。Web UI 的 Markdown 渲染新增表格（thead/tbody、
  单元格内联格式），并补充样式。
- [x] M13.89 XLSX 超链接/合并/冻结窗格 —— 2026-12-18：`write_xlsx` 单元格支持
  `link`（外部关系，与图表共用 sheet rels 且 rId 不冲突）、每表 `merges` 与 `freeze`；
  用 openpyxl 验证超链接目标、合并范围和 `freeze_panes`；新增 1 个测试（共 260 个）。
- [x] M13.90 PPTX 链接与 sessions 子命令 —— 2026-12-18：PPTX 要点支持 `link`（生成
  `a:hlinkClick` 与外部关系）；`byt sessions rename <id> <title>` 与
  `byt sessions delete <id>`（支持短 ID 前缀）。新增 2 个测试（共 262 个）。
- [x] M13.91 Web UI 版本与移动端布局 —— 2026-12-18：头部版本号改为从 package.json
  读取（原来硬编码 web v0.48.0）；≤700px 时侧边栏改为抽屉（☰ 打开、选中会话自动关闭、
  遮罩），桌面端保持不变。用 headless Chrome 在 390×844 与 1200×800 下验证：
  菜单可见性、aside fixed/translate、打开后 transform none、桌面 static。新增 2 个测试
  （共 264 个）。
- [x] M13.92 chat/TUI 会话管理 —— 2026-12-18：chat 支持 `/rename <title>` 与
  `/delete`（y/N 确认，删除后转为内存会话）；TUI 支持 `/rename` 与两步 `/delete`
  （`/delete confirm`）。用 pty 实际驱动验证：重命名、列出、删除均生效，删除后会话目录为空。
- [x] M13.93 DOCX 页面设置与图片对齐 —— 2026-12-18：`write_docx` 新增 `page`
  （等宽页边距、纵/横向、页宽页高，US Letter 默认）与图片块 `align`；sectPr 输出
  pgSz/pgMar。用 python-docx 验证：横向、11×8.5in、0.5in 边距、1 个 inline shape、
  图片段落居中对齐；新增 1 个测试（共 265 个）。
- [x] M13.94 Web 审批流 —— 2026-12-18：`ApprovalBroker` 用 AsyncLocalStorage 把权限请求
  路由到发起该运行的 SSE 响应；`POST /api/approvals/:id` 接受 allow/always/deny，120s 超时或
  连接关闭时拒绝；`serve --ask` 启用，`--no-approvals` 关闭。Web UI 增加审批面板。
  用脚本化 provider + headless Chrome 端到端验证：面板显示 → 点击 Allow → 文件写入成功。
  顺带修复 `tool_decision` 事件把 allowed 误判为 undefined、总是打印 ✗ 的问题。
  新增 4 个测试（共 269 个）。
- [x] M13.95 向量记忆/RAG（混合检索）—— 2026-12-18：新增 `embedding.ts`：本地特征哈希
  向量（词 + 字符三元组，512 维、L2 归一化、余弦），以及可配置的 OpenAI-compatible
  `/embeddings` 客户端；记忆与工作区索引都用 RRF 融合 BM25 与向量排名（记忆阈值 0.2、
  文档 0.35），向量后端失败时自动退回词法。OpenCode Go 没有 embeddings 端点（404），
  所以默认仍是本地哈希向量。新增 7 个测试（共 276 个）；检索评测 recall@3 0.95、
  MRR 0.95 不回归。
- [x] M13.96 编辑器集成（ACP）—— 2026-12-18：新增 `byt acp`：stdio 换行分隔的 JSON-RPC 2.0，
  支持 initialize/authenticate/session-new/session-prompt/session-cancel，流式
  `session/update`（文本块、tool_call/tool_call_update），按 ACP 会话保留历史并支持取消;
  图片块转发为 image_url。用真实模型通过 stdio 验证：初始化、会话、流式回复、跨 prompt
  历史、正常退出；新增 2 个测试（共 278 个）。
- [x] M13.97 Office 主题与复杂布局 —— 2026-12-18：DOCX 新增 `theme`（默认字体/字号/
  标题颜色，同时写入 docDefaults 与 Normal）、页眉、页脚、PAGE 页码域和封面页；
  PPTX 新增 `theme`（标题/正文字体与标题颜色）。用 python-docx 验证页眉/页脚文本、
  页码域、封面顺序、默认字体 Georgia 12pt 与标题颜色；新增 2 个测试（共 280 个）。
- [x] M13.98 多 agent 编排 —— 2026-12-18：`subagent` 新增 `agents`（2-4 个，可选角色
  researcher/implementer/reviewer）与 `strategy: parallel|pipeline`；pipeline 顺序执行并把
  上一阶段输出（上限 8k 字符）注入下一阶段，阶段失败即停止并保留已完成阶段。角色指令由
  `src/agent/roles.ts` 提供，Harness 与 CLI 的 subagent runner 都会加到子 agent 的 system
  prompt。用真实模型验证两阶段 researcher→reviewer 管线；新增 2 个测试（共 282 个）。
- [x] M13.99 数据迁移评测 —— 2026-12-18：新增 `data-migration`：读迁移规范、改 3 个源文件、
  通过既有测试，并用 `write_xlsx` 写出 `Users` 表；verify 独立校验归一化结果与 XLSX 内容。
  参考解通过，SubQ Savant 1.4 Free 9 turns / 95,392 tokens 通过；共 39 个任务。
- [x] M13.100 发布 workflow 自动化与首发 —— 2026-12-21：`byt-harness@0.70.1` 已发布到
  npm（`latest` 指向 0.70.1，`npx byt-harness --version` 输出 0.70.1）；`publish.yml`
  增加 `release: published` 触发、保留手动触发，并在构建前校验 release tag 与
  package.json 版本一致、该版本尚未发布。普通 tag push 仍不会触发发布。
- [x] M13.101 审批超时可靠性 —— 2026-12-21：Node 22 CI 暴露 `ApprovalBroker` 的超时计时器
  使用 `unref()`，事件循环无其他句柄时永不触发，测试被取消。现在超时计时器保持引用，
  确保待审批请求一定会被拒绝；282 个测试通过。
- [x] M13.102 文件改动撤销 —— 2026-12-21：修改类工具执行前自动创建 checkpoint
  （`src/checkpoints.ts`），保存原文件或「文件原本不存在」的标记；新增 `byt undo`
  （`--list`/`--id`/`--yes`/`--json`）与 chat/TUI 的 `/undo`。撤销按 checkpoint 逆序恢复，
  删除新建文件，拒绝写回原工作区之外，单文件上限 20 MiB，默认保留 100 个。
  真实模型端到端验证：agent 改写 notes.txt → `byt undo` 恢复原文。新增 6 个测试
  （共 288 个）。
- [x] M13.103 会话全文搜索 —— 2026-12-21：`SessionStore.searchSessions()` 用与记忆相同的
  分词（CJK 二元组、词干化、停用词）对 user/assistant 文本做 BM25，返回分数、最佳匹配行片段
  和消息下标；跳过超过 5 MiB 的 transcript，默认只扫描最近 300 个会话。新增
  `byt sessions search <query> [-C dir] [--limit n] [--json]`。新增 3 个测试（共 291 个），
  并在真实会话目录上验证了中英文查询。
- [x] M13.104 会话分支 —— 2026-12-21：`SessionStore.fork(id, {title?, atMessage?})` 复制
  会话（可截断到前 N 条消息）为新会话，源会话不变；CLI `byt sessions fork <id>
  [--title] [--at]`，chat 与 TUI 的 `/fork [title]`。新增 1 个测试（共 292 个），
  并用 CLI 与 pty 实际验证分支创建。
- [x] M13.105 自定义命令 —— 2026-12-21：`.byt/commands/*.md` 与
  `~/.byt-harness/commands/*.md`（可选 frontmatter description），正文支持
  `$ARGUMENTS`/`$1..$9`，无占位符时追加参数；`/<name> args` 在 print、chat、TUI
  中展开为提示词，内置命令优先；`byt commands` 可列出。新增 5 个测试
  （4 个单元 + 1 个 CLI 集成，共 297 个），并用真实模型验证 `/summarize math.js`。
- [x] M13.106 @ 文件引用 —— 2026-12-22：提示词里的 `@path` 会把工作区文件内容作为
  `<referenced_file>` 块附加（去重、最多 10 个、单文件 50 KB、总计 100 KB、跳过二进制/
  目录），未知路径不动、越界路径拒绝；one-shot、chat、TUI 均支持。新增 4 个测试
  （3 个单元 + 1 个 CLI 集成，共 305 个），并用真实模型验证。
- [x] M13.107 会话内切换模型 —— 2026-12-22：`Harness.setModel()`（拒绝空值），chat/TUI 的
  `/model [name]`，TUI 头部即时反映新模型。用 mock server 验证两次请求分别使用
  model-a / model-b；新增 1 个测试（共 306 个）。
- [x] M13.108 Web UI 会话分支 —— 2026-12-22：`POST /api/sessions/:id/fork`（201/404），
  会话列表增加 ⑂ 按钮，分支后自动切到新会话。HTTP 测试 + headless Chrome 实测
  （会话数 2→3，active 切到分支）；新增 1 个测试（共 307 个）。
- [x] M13.109 TUI 文件补全 —— 2026-12-22：`src/tui/files.ts` 提供有界的工作区文件列表
  （忽略 node_modules 等）、光标处 `@mention` 解析、模糊排序（前缀 > 文件名前缀 >
  子序列）与就地补全；TUI 输入 `@` 时显示候选，Tab 循环补全。用 pty 端到端验证：
  输入 `@har` + Tab + Enter 后，真实请求体包含 `@src/harness.ts` 和内联的 harness 源码。
  新增 4 个测试（共 311 个）。
- [x] M13.110 费用显示 —— 2026-12-22：`src/pricing.ts`（校验价格表、精确/最长前缀匹配、
  按 1M tokens 计算、格式化）；配置项 `pricing` 与 `BYT_PRICING`；`--json` 输出 `cost`，
  chat/TUI 在用量旁显示。用真实请求验证：8,703 in / 3 out × ($0.5, $1.5)/1M = $0.004356。
  新增 4 个测试（共 315 个）。
- [x] M13.111 技能管理与自动学习 —— 2026-12-22：Web 增加 `/api/skills`（列表/详情/
  批准/拒绝）与 Skills 面板（草稿可展开、✓/× 操作），TUI 增加 `/skills
  [approve|reject|show] <name>`。每次成功运行后自动分析工作区会话：重复工作流按置信度，
  达到阈值即生成草稿并自动批准；已处理过的工具序列记录在 `.byt/skills/.learned.json`，
  避免重复调用模型；`--no-auto-learn` / `BYT_SKILL_AUTO_LEARN=false` 可关闭。
  修复了 `resolveConfig()` 漏返回 `skillAutoApproveThreshold`/`skillAutoLearn` 的真实 bug。
  用 pty 验证 TUI 列表与批准、CDP 验证 Web 面板批准、真实模型验证自动学习
  （learned 1 skill: edit-verify-source-fix）。新增 6 个测试（共 321 个）。
- [x] M13.112 Web 运行入口的命令与文件引用 —— 2026-12-22：`POST /api/run` 在调用模型前
  展开自定义命令（`/name args`）与 `@file` 引用，与 one-shot/chat/TUI 一致；展开失败返回
  400。HTTP 测试断言请求消息，并用真实模型经 Web 服务验证 `/summarize @notes.md`
  正确摘要并提到首个标题。新增 1 个测试（共 322 个）。
- [x] M13.113 工具钩子与 Web 模型/费用 —— 2026-12-23：新增 `src/hooks.ts`
  （全局 `~/.byt-harness/hooks.json`，工作区 `.byt/hooks.json` 需 `--allow-workspace-hooks`；
  matcher glob；环境变量传工具名/输入/结果；沙箱内执行；preToolUse 退出码 2 阻止调用；
  10s 默认超时）与 `byt hooks`；`runAgent`/`Harness` 接入。Web：`/api/run` 接受 `model`
  覆盖，`usage` 事件附带 `cost`，Web UI 可点击模型名切换（sessionStorage）并显示累计费用。
  用真实模型验证钩子阻止写入且 post 钩子收到结果，Web SSE 验证 model 覆盖与 cost 计算；
  新增 6 个测试（共 328 个）。
- [x] M13.114 文档检查修正 —— 2026-12-23：`byt hooks` 已实现但未出现在 `--help`，
  被文档一致性测试捕获；补上帮助条目（328 个测试全绿）。
- [x] M13.115 JSONL 事件流 —— 2026-12-23：`--jsonl`（隐含 print 模式，与 `--json`、
  `--replay` 互斥）逐行输出 `start`、各 agent 事件（error/done 做精简）、最后 `summary`
  （ok/session/turns/usage/cost/error），不混入原始文本。集成测试用 mock server 覆盖工具调用与
  usage，并断言每行都是 JSON；真实模型验证输出序列 `start|turn|text_delta=Hi|usage|done|summary`。
  新增 1 个测试（共 329 个）。
- [x] M13.116 不稳定测试修复 —— 2026-12-23：`rejects an ambiguous session prefix` 用固定的
  `id.slice(9,11)` 作为共同前缀，跨整点创建两个会话时不再相同（Node 24 CI 偶发失败）。
  改为计算两个 id 的真实公共前缀；连续 3 次全量运行均 329/329 通过。
- [x] M13.117 Web UI diff 审阅 —— 2026-12-26：实时 `tool_start`、加载会话历史与审批框统一
  渲染工具卡片；`write_file` 显示新增行，`edit_file`（含批量 `edits`）显示删除/新增行并
  高亮审批 diff，其他工具显示紧凑摘要而不是原始 JSON 参数。所有内容转义，长 diff 截断并
  标注剩余行数。新增 2 个脚本级测试（共 331 个）。
- [x] M13.118 Web UI 会话搜索 —— 2026-12-26：新增 `GET /api/sessions/search?q=...&limit=...`
  （工作区隔离、BM25 内容检索、`query`/`limit`/超长查询校验与会话禁用处理），侧栏搜索框
  防抖调用并显示标题、相对时间与命中片段；点击结果打开会话，清空恢复完整列表，竞态响应
  丢弃，重命名/删除/分支后自动刷新结果。新增 2 个测试（服务端 1 + 前端接线 1，共 333 个）。
- [x] M13.119 TUI 文件选择器 —— 2026-12-26：`Ctrl+P` 打开最多 8 项的可过滤工作区文件列表，
  `↑`/`↓`/`Tab` 选择、`Enter` 插入、`Esc` 取消；从已有 `@mention` 打开时原地补全，否则在
  光标处按需补空格插入 `@path`，小终端下自动滚动选中项并压缩主体高度。新增 1 个测试
  （共 334 个），并用真实 pty 验证过滤、回车插入与退出。
- [x] M13.120 Web UI 输入补全 —— 2026-12-26：新增 `GET /api/mentions?q=...&limit=...`
  （1.5s 文件索引缓存、`rankFiles` 排序、limit/query 校验）与 `GET /api/commands`
  （仅返回 name/description/scope，不暴露命令正文）；输入框 `@` 文件与行首 `/` 命令候选
  菜单支持防抖、竞态丢弃、`↑`/`↓`、`Tab`/`Enter` 插入、`Esc` 关闭、鼠标点击与静态安全转义，
  插入后自动补空格且不会误触发 `/api/run`。新增 3 个测试（服务端 1 + 前端 2，共 337 个），
  并用无头 Chrome 验证命令/文件菜单、键盘/点击、转义与布局。
- [x] M13.121 会话标题置顶与 Web 消息操作 —— 2026-12-27：`SessionStore` 为占位标题从首条用户
  消息自动生成标题；会话支持 `pinned`（`PATCH /api/sessions/:id`、`byt sessions pin|unpin`、
  Web 侧栏 ★），列表与搜索置顶优先。Web 助手代码块加 Copy；历史消息支持 Edit/Regenerate，
  通过 `POST /api/sessions/:id/fork` 的 `atMessage` 创建分支，编辑时显示提示条与 Cancel。
  新增 4 个测试（存储 2 + 服务端 1 + Web 1，共 341 个）。
- [x] M13.122 生态与 Office 排版 —— 2026-12-27：`git_change` 新增受权限门控的 `push`
  （仅允许配置的 remote 名、校验分支、显式 `refs/heads/...`、不强制），新增 1 个使用本地
  bare remote 的测试；DOCX 文本块新增 `color`/`font_family`/`size_pt`/
  `spacing_before_pt`/`spacing_after_pt`/`line_spacing` 覆盖及校验，新增 1 个测试（共 343 个）。
- [x] M13.123 评测扩充 —— 2026-12-27：新增 `long-context-billing-addendum`（`setup.sh`
  生成约 1 MB 归档日志，末尾计费补充条款为权威规则，需修 `codes/money/report` 三文件并
  生成精确 `report.json`）与 `cross-file-handler-split`（把 `server.js` 拆到
  `handlers/{common,users,products,orders}.js` 且行为不变）；两者均用参考解在临时副本
  跑通 `verify.sh`，任务总数 41。
- [x] M13.124 评测基线刷新 —— 2026-12-28：用 OpenCode Go 的 `deepseek-v4.1-flash` 对 41 个
  任务跑真实模型全量（`-j 3`，repeat 1），**41/41 通过**，2,404,916 tokens，206.7s；
  新增两题均通过（`long-context-billing-addendum` 6 turns / 76,013 tokens / 30.4s，
  `cross-file-handler-split` 7 turns / 86,098 tokens / 19.4s），基线写回 README 与 evals/README。
- [x] M13.125 Web UI 拆分与浏览器回归 —— 2026-12-28：将内嵌 HTML/CSS/JS 拆为
  `src/server/web/{index.html,style.css,app.js}`，`web.ts` 只做装配与版本注入，构建时复制
  资源到 `dist/server/web/`；新增 `pnpm test:web`（无头 Chrome CDP 回归：版本/排序/置顶/
  复制/输入补全/编辑与重生成分支/审批 diff+Allow/自动标题/搜索）并接入 Ubuntu CI。
- [x] M13.126 TUI pty 回归与 macOS CI —— 2026-12-28：新增 `pnpm test:tui`（真实 pty 驱动
  `/help`、`/model`、`/exit` 与 `Ctrl+P` 文件选择器过滤/插入），接入 Ubuntu 与新增的
  macOS Node 24 CI job（typecheck/test/test:tui/build/pack:smoke）。
- [x] M13.127 运行检查点与断点续跑 —— 2026-12-31：新增 `src/session/run-state.ts`
  （`RunState`/`AgentCallState`/`AgentCallJournal`，会话目录内原子写 `run.json`）与
  `SessionStore` 的 run 读写/清理；`runAgent` 记录每批工具调用、按 `pending/started/
  completed` 恢复，已开始或有副作用的工具不重放并回填「interrupted, outcome unknown」，
  只读工具可重跑。`Harness.runManaged/stream/resume` 与 CLI/Web 接入；`--continue`/
  `--resume` 无 prompt 时续跑，有 prompt 时保持续聊；Web 中断会话显示 Resume run。新增
  run-state、恢复状态机、Harness、服务端与 CLI 测试，全量 360 个测试通过。
- [x] M13.128 Web 实时消息操作与模型/成本展示 —— 2026-12-31：运行完成的当前消息立即
  出现 Edit/Regenerate，不再要求刷新；运行中禁用发送、可 Stop；中断会话可 Resume run。
  模型下拉展示各模型上下文窗口和每百万 token 价格，并标明下一次运行使用的模型。
  `pnpm test:web` 扩展至 14 项（新增 `live-message-actions`、`stop-and-resume`、
  `model-select`），TUI 6 项回归保持通过。
- [x] M13.129 更难的评测任务与 repeat 波动汇总 —— 2026-12-31：新增 5 个任务
  （`multi-turn-pricing-correction`、`multi-turn-duration-contract`、
  `security-prompt-injection-triage`、`security-secret-redaction`、
  `interactive-inventory-repl`，总数 46），评测 runner 支持 `followup-*.md` 多轮需求，
  `--repeat` 输出 `runs` 与 `aggregate`（`passRate`、`avgTokens/stdDevTokens`、
  `avgDurationMs/stdDevDurationMs` 与每任务 min/max）；修复 pricing 验收脚本对折行
  README 与测试文件字面量 `1250` 的两次误判。
- [x] M13.130 repeat 3 基线 —— 2026-12-31：用 OpenCode Go 的 `deepseek-v4.1-flash`
  跑 46 任务 × 3 = 138 attempts（`-j 3`）：原始 **136/138（98.55%）**，三轮分别
  45/46、46/46、45/46；每次平均 64,836 ± 35,060 tokens、17.1 ± 12.3s，三轮合计
  8,947,389 tokens、803.4s。pricing 修正验收后单独复跑 3/3；唯一真实失败为
  `long-context-billing-addendum`（2/3）。按修正后验收 **137/138（99.28%）**，
  结果与波动写入 README、README.zh-CN 与 evals/README。
