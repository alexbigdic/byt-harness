# byt-harness

一个模型无关的 agent harness（运行时）。完整规划见 [PLAN.md](./PLAN.md)。

当前进度：**M2 上下文与会话已完成** —— 在 M1 之上增加了 token 预算、规则化自动压缩、会话持久化/resume 与 trace replay。

## 开发

```bash
pnpm install
pnpm test        # 76 个测试
pnpm typecheck
pnpm build       # 输出到 dist/
```

## 使用

```bash
export BYT_API_KEY=sk-...
pnpm byt "把 add 的 bug 修掉并跑测试"
```

任意 OpenAI-compatible 端点：

```bash
pnpm byt --base-url http://127.0.0.1:8080/v1 --model local "hi"
```

从标准输入读取 prompt：

```bash
echo "say hi" | pnpm byt
```

## 工具与权限

内置工具：`read_file`、`write_file`、`edit_file`、`list_dir`、`glob`、`grep`、
`run_command`、`todo_write`。所有路径都被限制在工作区内（含 symlink 解析）。

默认权限为 `ask`：只读工具直接执行，写文件/跑命令会在终端询问
`[y]es / [a]lways / [N]o`。`a` 只记住当前会话中的同一个操作。

```bash
pnpm byt --read-only "分析这个仓库"           # 禁止写文件/跑命令
pnpm byt --yolo "修好测试"                    # 全部放行（谨慎）
pnpm byt --allow "run_command:pnpm test" "跑测试"  # 精确放行
pnpm byt -p "总结 README"                     # 非交互：危险操作会被拒绝
```

`--print`（`-p`）下不会弹出审批；未在 `--allow` 中的写操作会被拒绝并作为工具错误返回给模型。
`--trace run.jsonl` 可记录完整事件流；无显式路径时，trace 写入当前会话目录。

> 这不是安全沙箱：`run_command` 以当前用户权限执行。工作区 jail 只约束工具路径。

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
pnpm byt --resume <id> "继续"               # 恢复指定会话
pnpm byt --no-session "一次性任务"          # 不落盘
pnpm byt --context-window 32000 "..."       # 调整上下文预算（默认 128000）
pnpm byt --replay ~/.byt-harness/sessions/<id>/trace.jsonl
```

上下文超阈值时，主循环把较早历史压成结构化摘要（用户请求、助手结论、工具调用与结果），
保留最近消息原文；完整 transcript 仍保留在会话目录。进程被 kill 后，加载时会补齐缺失的
tool 结果并跳过截断的 JSONL 行，因此可以继续运行。
