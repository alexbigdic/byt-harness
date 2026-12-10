# byt-harness

一个模型无关的 agent harness（运行时）。完整规划见 [PLAN.md](./PLAN.md)。

当前进度：**M0 骨架已完成** —— CLI、配置加载、OpenAI-compatible 流式适配器。

## 开发

```bash
pnpm install
pnpm test        # 19 个测试
pnpm typecheck
pnpm build       # 输出到 dist/
```

## 使用

```bash
export BYT_API_KEY=sk-...
pnpm byt "解释一下这个仓库"
```

任意 OpenAI-compatible 端点：

```bash
pnpm byt --base-url http://127.0.0.1:8080/v1 --model local "hi"
```

从标准输入读取 prompt：

```bash
echo "say hi" | pnpm byt
```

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
