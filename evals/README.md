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

2026-12-11 基线：**26/26 通过（单轮）**；496,281 tokens，344.6s（大输出落盘后复跑）。包含 7 个 Office 任务
（DOCX/XLSX/PPTX 读取、DOCX/XLSX/PPTX 创建、跨文档对账）。

新增的 2 个任务：

- `debug-async-cache`：并发 in-flight 去重、TTL、失败不缓存，修复 JS 测试；6 turns，
  20,681 tokens。
- `large-log-triage`：约 1.2MB 日志中聚合最高频错误码，写出精确答案；6 turns，
  21,379 tokens（落盘机制后）。

任务仍偏饱和（26/26）；下一步应引入更长的跨文件改动、需要多轮测试反馈的任务，
以及更接近真实办公数据规模的多文档 fixture。
