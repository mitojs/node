# MitoJS Node

Node.js 性能监控与本地诊断工具集。SDK 采集 CPU、内存、EventLoop 延迟、JS 错误与活跃定时器；通过交互式 TUI 工作台与结构化 CLI（支持 `--json`），方便开发者和 AI Agent 快速定位进程性能问题。

![MitoJS Node 诊断工作台](docs/assets/tui/workbench-120x36.png)

## 特性

- **交互式 TUI 工作台**：实时展示 CPU、内存、EventLoop 延迟、错误与定时器趋势曲线，支持命令面板、一键诊断与历史对比。
- **结构化 CLI（适配脚本与 AI Agent）**：提供 `ps`、`watch`、CPU Profile、Heap Snapshot、组合诊断及单行 `--json` 输出与明确退出码。
- **轻量级 SDK**：按需接入目标 Node.js 应用，采集指标并通过本地共享 Rust Agent 汇总缓存。
- **无侵入回退**：未接入 SDK 的 Node.js 进程也可通过 Inspector 协议按需采集 CPU、内存、Profile 与堆快照。

> 环境要求：Node.js `^20.19.0 || >=22.12.0`

## 安装与使用 CLI

全局安装 `@mitojs/node-cli`：

```bash
npm install -g @mitojs/node-cli
```

常用命令：

```bash
# 打开交互式 TUI 诊断工作台（按 P 选择进程，按 ? 查看快捷键）
mito-node --interactive

# 列出本机 Node.js 进程
mito-node ps

# 持续流式监控指定进程
mito-node watch --pid 12345

# 结构化 JSON 输出（适合脚本与 AI Agent）
mito-node memory --pid 12345 --json
mito-node diagnose --pid 12345 --duration 6000 --json
```

完整命令、TUI 快捷键、退出码与全局参数见 [`@mitojs/node-cli` 文档](packages/node-cli/README.md)。

## 接入 SDK

在目标 Node.js 应用中安装 `@mitojs/node`：

```bash
npm install @mitojs/node
```

在应用启动时初始化，并在关闭流程中销毁：

```ts
import { MitoNode } from '@mitojs/node'

const monitor = new MitoNode()
await monitor.start()

// 在应用关闭流程中清理：
// await monitor.destroy()
```

默认开启 CPU、内存、EventLoop 延迟、JS 错误与活跃定时器采集，自动连接本地共享 Rust Agent（默认 `127.0.0.1:16666`）。如需自定义采样间隔、关闭单项指标或单独订阅数据流，见 [`@mitojs/node` 文档](packages/node/README.md)。

## 文档与贡献

- CLI / TUI 详细文档：[`packages/node-cli/README.md`](packages/node-cli/README.md)
- SDK 详细文档：[`packages/node/README.md`](packages/node/README.md)
- 源码构建、架构说明、开发测试与贡献指南：[CONTRIBUTING.md](.github/CONTRIBUTING.md)
- 验证范围与性能基准：[docs/validation.md](docs/validation.md)

## 许可证

MIT License，参见 [LICENSE](LICENSE)。
