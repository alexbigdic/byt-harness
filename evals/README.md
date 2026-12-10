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
（DOCX/XLSX/PPTX 读取、DOCX/XLSX/PPTX 创建、跨文档对账）。

新增 2 个任务后共 26 个：

- `debug-async-cache`：并发 in-flight 去重、TTL、失败不缓存，修复 JS 测试。
- `large-log-triage`：约 1.2MB 日志中聚合最高频错误码，写出精确答案。

这两个任务尚未跑模型基线；下一次完整运行应报告 26 个任务的通过率、tokens 和耗时。
