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

2026-12-11 基线：23/23 通过（单轮）；362,850 tokens，360.3s。包含 5 个 Office 任务
（DOCX 文本还原、XLSX 汇总、PPTX 大纲、DOCX 创建、XLSX 创建）；任务仍偏饱和，下一步需要
更长上下文、跨文件重构与更复杂的办公数据 fixture。
