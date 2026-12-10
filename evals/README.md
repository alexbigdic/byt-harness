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
