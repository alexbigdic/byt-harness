# evals

每个任务是一个目录：`evals/tasks/<name>/`。

- `task.md`：给 agent 的任务说明。
- `workspace/`（可选）：复制到临时工作区的 fixture。
- `setup.sh`（可选）：agent 运行前在临时工作区执行。
- `verify.sh`：agent 结束后执行，退出码 0 表示通过。

运行全部任务：

```bash
export BYT_API_KEY=...
pnpm byt eval
# 或
pnpm eval
```

运行单个任务 / JSON 报告：

```bash
pnpm byt eval --task fix-add
pnpm byt eval --json
```

## 基线

日常回归使用成本更低的 **DeepSeek V4.1 Flash 1017**（`deepseek-v4.1-flash`），
不使用 `kimi-k3`：

```bash
export BYT_API_KEY=...
pnpm eval \
  --base-url https://opencode.ai/inference/go/v1 \
  --model deepseek-v4.1-flash \
  --repeat 3
```

2026-12-11 基线：24/24 通过（单轮）；415,318 tokens，329.6s。包含 7 个 Office 任务
（DOCX/XLSX/PPTX 读取、DOCX/XLSX/PPTX 创建、跨文档对账）；任务仍偏饱和，下一步需要
更长上下文、跨文件重构与更复杂的办公数据 fixture。
