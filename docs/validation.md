# 验证范围与已知限制

本文保留可随源码分享的验证结论。机器日志、覆盖率 HTML、终端回放、运行历史和诊断文件生成在本地 `docs/reports/`，该目录不纳入 Git；CI 通过 workflow artifacts 保存运行结果。

## 功能验证

2026-12-01 完成 Phase 1–5 全量优化（Rust Agent 15 分钟时序环形缓冲与 `/processes`/`summary`/`series` 接口、Braille 2×4 高分辨率连续曲线、TUI 交互重构、非交互 `ps`/`watch` 与人类排版升级、SDK `EventLoopDelay` 采集器与 `TimeoutCollector` 热路径优化）的本地联调与回归验证。源码提交前的检查命令：

```bash
pnpm build
pnpm check
pnpm test:e2e
pnpm --filter @mitojs/node-cli exec tsc --noEmit --incremental false --composite false
cargo test --locked --manifest-path agent/Cargo.toml
```

| 检查 | 已通过的用例 |
| --- | ---: |
| TypeScript 包内单测 | 306（shared 19 / SDK 52 / CLI 235） |
| 构建与包装工具测试 | 11 |
| Rust Agent | 79（移除已废弃 UDS/TCP subscribe 死代码与测试后新增时序/摘要/进程列表用例） |
| 构建 CLI E2E | 22（full-flow 7 / terminal-render 7 / cli-contract 8） |

真实 Unix PTY 回归覆盖自动选择 demo PID、CPU / 内存 / 错误 / 定时器 / EventLoop 延迟数据、方向键与 `1–6` 页签直达、`T/Z/G/Space` 曲线交互、P 切换到另一个自建进程后的复用 Inspector 被动采样源、增量重绘和退出清理；120×36 与 80×24 下重建当前终端网格，确认 Braille CPU / RSS 曲线、Nice Ticks 及时间轴同屏可见。UI 单测另覆盖 70×20、120×20 短宽窗口、低 CPU 刻度、内存微小波动、历史双选对比、页内搜索、结果滚动与下一任务。

工作台改为只更新变化的行，且时钟刷新节流至 500ms。2026-10-22 的闪屏修复样本中，相同示例负载下，240×68 终端的 3 秒稳定窗口，输出从 877416 字节降至 17795 字节，整行擦除序列从 2720 次降至 0 次。

趋势图默认采用 Braille 2×4（`U+2800..U+28FF`）Bresenham 连续折线 + 同列极值包络（支持 `G` / `--chart-style` 切换 `box` / `ascii` 兼容模式），按原始采样时间对齐 `1m / 5m / 15m` 时间窗并自动向 Agent 时序缓冲增量回填；纵轴采用网格行对齐 Nice Ticks，并展示均值、P95、峰值与趋势方向（`↗/↘/→`）。各指标独立判断过期；缺失、来源切换或超过 `2.2×` 周期时断线，末样本之后不补线。

README 中保留了[宽屏工作台](assets/tui/workbench-120x36.png)、[紧凑布局](assets/tui/workbench-80x24.png)与[组合诊断](assets/tui/diagnosis-result.png)三张实际会话画面；本轮 Phase 2–5 真实 PTY 自测截图保存在本地 `docs/reports/evidence/plan-2026-12/` 并汇总至评审文档。

## 覆盖率与性能

2026-12-01 在 Darwin ARM64（Apple M5 Pro，18 逻辑核）、Node.js v22.22.2 上执行 5 组配对基准测试（`node scripts/benchmark-sdk.cjs --runs 5 --warmup-ms 1000 --duration-ms 6000`），采用默认 SDK 配置（含默认 `captureStack: true` 与新增 `EventLoopDelay` 采集器）：

| 场景 | 基线 CPU 中位数 | SDK CPU 中位数 | CPU 配对增量中位数（均值） | Node RSS 增量中位数 | GC 后 Heap 增量中位数 | Agent RSS 中位数（另计） |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `compute-memory` | 4.59% | 5.40% | +0.98 pp（+0.61 pp） | +7.38 MiB | +1.65 MiB | 3.25 MiB |
| `timer-churn` | 6.03% | 6.80% | **+0.83 pp**（+0.84 pp） | +9.68 MiB | +1.71 MiB | 3.22 MiB |

对比 2026-10-22 优化前 `timer-churn` CPU 配对增量中位数 **2.11 pp**，经 `TimeoutCollector` 周期裁剪与轻量栈捕获改造后降至 **0.83 pp**（降幅 60.7%），已进入 `< 1 pp` 参考区间；同时注意共享开发机器存在其他负载波动，上述数值仅代表当前机器测量结果，不承诺固定开销上限。

## 平台与发布

实际运行验证覆盖 Darwin ARM64 与 Node.js 22.22.2（另注：Node.js 24.22.2 下 V8 `--no-opt` 场景中 `real-target.spec.ts` 存在 Ignition 归因至 `processImmediate` 的平台差异，推荐在 Node 22 LTS 下执行完整 CPU Profile 回归）。

其余四个平台随仓库保存的 Agent 二进制仍为历史产物。本地运行结果不代表其他平台验收。公开发布前，release workflow 必须重新构建五个平台、核对来源 commit / SHA / manifest，再执行对应平台检查。本轮未运行远端 CI，也未发布 npm；后续 TUI 修复没有重新执行 npm 安装包 smoke。

SDK 的 Windows HTTP 就绪用例曾在并行负载下触发 500ms 超时。该测试验证协议而非启动速度，现使用生产默认的 5000ms 预算；独立用例仍检查 100ms 超时边界。SDK 运行时行为未因此修改，该用例也不等于 Windows 实机验收。

## 文件入库约定

- 保留源码、测试及必要 fixture、demo、构建与发布脚本、锁文件、仓库原有 SDK 平台二进制。
- 保留维护文档与 `docs/assets/` 中经挑选的展示图片。
- 忽略 `.planning/`、`.tmp/`、`docs/reports/`、构建缓存、覆盖率、日志、CPU Profile、Heap Snapshot、终端回放与本地环境配置。
- `.vscode/` 只保留共享的 `launch.json`、`tasks.json` 和 `settings.json`；本机 Agent 配置、缓存、`logs/`、`recordings/` 及 Rust 二进制原子替换临时文件不入库。
- `.gitignore` 不影响 CI 生成和上传 artifacts，也不会删除本地验证数据。
