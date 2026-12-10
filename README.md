# byt-harness

一个模型无关的 agent harness（运行时）。完整规划见 [PLAN.md](./PLAN.md)。

当前进度：**M1 工具循环已完成** —— 流式主循环、8 个内置工具、权限门、交互审批、JSONL trace。

## 开发

```bash
pnpm install
pnpm test        # 55 个测试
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
`--trace run.jsonl` 可记录完整事件流，便于回放与调试。

> 这不是安全沙箱：`run_command` 以当前用户权限执行。工作区 jail 只约束工具路径。

## 配置

优先级：命令行参数 > 环境变量 > `~/.byt-harness/config.json` > 默认值。

```json
{
  "apiKey": "sk-...",
  "baseUrl": "https://api.openai.com/v1",
  "model": "gpt-4o-mini",
  "systemPrompt": "You are byt..."
}
```

环境变量：`BYT_API_KEY`、`BYT_BASE_URL`、`BYT_MODEL`、`BYT_SYSTEM_PROMPT`、
`BYT_MAX_TOKENS`、`BYT_TEMPERATURE`、`BYT_CONFIG_PATH`。
