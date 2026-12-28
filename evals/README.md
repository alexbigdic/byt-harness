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

当前测试模型：**DeepSeek V4.1 Flash**（`deepseek-v4.1-flash`，OpenCode Go）：
2026-12-28 全量 **41/41 通过**；2,404,916 tokens，206.7s（`-j 3` 并行）。
其中 `long-context-billing-addendum` 6 turns / 76,013 tokens / 30.4s，
`cross-file-handler-split` 7 turns / 86,098 tokens / 19.4s。
历史基线（SubQ Savant 1.4 Free，2026-12-17）：38/38 通过；1,753,417 tokens，470.3s。
包含 12 个 Office 任务（DOCX/XLSX/PPTX 读取与富文本创建、XLSX 公式/多工作表、
PPTX 表格/备注、跨文档对账）。

较长的跨文件/多轮反馈任务：

- `debug-from-log`：从约 194KiB 噪声日志中定位失败（含误导性的 stale 行），修复 `src/`
  中两个 bug 并跑 `npm test`；6 turns / 49,705 tokens（单独 1/1）。

- `debug-async-cache`：并发 in-flight 去重、TTL、失败不缓存，修复 JS 测试；6 turns，
  20,681 tokens。
- `large-log-triage`：约 1.2MB 日志中聚合最高频错误码，写出精确答案；6 turns，
  21,379 tokens（落盘机制后）。
- `multi-file-library`：`store.js`/`loans.js`/`index.js` 三个源文件，检查库存、UTC 到期日、
  逾期费、借还状态和快照；7 turns / 37,977 tokens（单独跑 11 turns）。
- `quarterly-close`：多阶段任务——修好只读一个季度、忽略退款的报表脚本，跑出 `report.json`，
  再用 `write_docx` 生成分区域汇总；13 turns / 84,027 tokens。
- `multi-file-orders`：`money.js`/`pricing.js`/`orders.js`/`report.js` 四层管线，修复百分比、
  税、库存扣减、状态和报表；10 turns / 56,443 tokens。
- `extract-module`：三个模块各自复制了一份 `formatMoney` 且其中一份是错的，需要提取到
  `src/shared/money.js` 并让三者 re-export 同一个函数对象；6 turns / 42,234 tokens。
- `large-log-forensics`：约 2.6 MB 访问日志里按 `status=500` 聚合，找出总耗时最高的端点并写出
  精确 JSON；单条最慢请求属于另一个端点，必须真正求和；8 turns / 54,476 tokens。
- `data-migration`：按 `docs/migration.md` 规范迁移用户数据（重命名字段、清洗邮箱、丢弃非法记录、
  去重、排序），保持 2 个测试通过，再用 `write_xlsx` 生成 `Users` 工作表报告；9 turns / 95,392 tokens。
- `incident-postmortem`：修复有 3 个失败测试的分析脚本（漏计 FATAL、并列时的排序），再运行脚本
  写出 metrics.json，并用 `write_docx` 生成带标题/段落/表格的事故报告；8 turns / 87,410 tokens。
- `long-context-billing-addendum`：`setup.sh` 生成约 1 MB 的归档记录，末尾「Billing addendum」
  为权威计费规则（旧归档条目是干扰项）；修 `src/codes.js`、`src/money.js`、`src/report.js`
  后跑测试并通过 `scripts/build-report.js` 生成精确 `report.json`。
- `cross-file-handler-split`：把 `src/server.js` 里的用户/商品/订单处理器拆到
  `src/handlers/common.js`、`users.js`、`products.js`、`orders.js`，`server.js` 只保留路由，
  现有 `node --test` 保持通过，验收脚本还会直接导入新模块验证导出与行为。

任务仍有饱和迹象（33/33）；下一步应引入更长的多阶段任务，并把真实失败轨迹（测试日志）
作为上下文，而不是只给绿色测试。

当前共 **41** 个任务，最近一次全量模型基线为 2026-12-28 的 41/41。
