# AGENTS.md

## 项目概述

**@mitojs/node** 是一个 Node.js 性能监控与调试工具集。提供对 Node.js 进程的 CPU 使用率、内存指标、JS 错误和超时异常的实时采集能力，并配备交互式 CLI 工具通过 Inspector 协议进行诊断。

### 架构

系统由三层组成：

- **SDK (`@mitojs/node`)** — 集成到目标 Node.js 应用中。定时运行采集器（CPU、内存、JS 错误、活跃定时器、EventLoop 延迟），按需拉起共享 Rust Agent 二进制，直接通过本地 HTTP（默认端口 16666）通信。
- **CLI (`@mitojs/node-cli`)** — 优先读取 Rust Agent 聚合与时序接口，必要时通过 Inspector 协议（WebSocket）连接目标 Node.js 进程。提供 `ps`、`watch`、CPU Profiling、Heap Snapshot、内存信息、进程报告、组合诊断与远程代码执行功能。有两种使用方式：
  - **AI Agent / 脚本模式**：通过 `--json` 或 `--format text|table|json` 获取结构化结果或持续流式 NDJSON。
  - **交互式 TUI 模式**：供人使用，基于 Ink/React 构建终端诊断工作台，提供 Braille 2×4 高分辨率曲线、1–6 页签直达与交互式历史对比。
- **共享协议 (`@mitojs/node-shared`)** — SDK 与 CLI 共用的指标类型、主题常量与诊断代码片段。
- **Rust Agent (`agent/`)** — 高性能二进制程序，负责进程注册、心跳存活清理、指标聚合与 15 分钟有界时序环形缓冲（`/processes`、`/metrics/:pid?summary=true`、`/metrics/:pid/series`）。使用 axum/tokio 构建 HTTP 服务，跨平台编译支持 darwin-arm64、darwin-x64、linux-x64-musl、linux-arm64-musl、win-x64。

### Monorepo 结构

使用 pnpm workspaces 管理。

| 包名                   | 路径                 | 描述                                                            |
| ---------------------- | -------------------- | --------------------------------------------------------------- |
| `@mitojs/node`         | `packages/node/`     | 核心 SDK — 采集器、共享 Rust Agent 管理、直接 HTTP 上报         |
| `@mitojs/node-cli`     | `packages/node-cli/` | CLI 工具 — Inspector 协议、TUI（Ink/React）、Commander.js       |
| `@mitojs/node-shared`  | `packages/shared/`   | 共享协议常量、指标类型定义与诊断 Recipe                         |
| `@mono/tsconfig`       | `utils/tsconfig/`    | 共享 TypeScript 基础配置                                        |
| Rust Agent             | `agent/`             | Rust 二进制程序（axum、tokio、serde、有界时序缓冲）             |

### 核心架构模式

- **Collector/Subject 模式**：`BaseCollector<T>` → 具体采集器（CPU/Memory/JSError/Timeout/EventLoopDelay）；`BaseMonitoringSubject<T>` 继承自研轻量 `ReactiveSubject`，实现响应式数据流。
- **跨平台二进制管理**：`binary.ts` 中进行平台检测，预编译二进制存放于 `packages/node/binaries/`。
- **直接 HTTP 上报与共享 Agent**：SDK 通过本地 `127.0.0.1:16666` HTTP 直接向 Rust Agent 上报指标并维持心跳；Agent 维护 900 点 / 15 分钟环形缓冲供 TUI / `watch` 秒级回填。
- **Inspector 协议**：CLI 使用原生 WebSocket 对接 Chrome DevTools Protocol，仅对无 SDK 进程维护可复用的被动采样会话，并在诊断前释放所有权。
- **Shimmer 模式**：`shared/shimmer.ts` 中的 `wrap`/`unwrap` 用于 monkey-patch 全局对象（`setTimeout`/`setInterval`），采用周期裁剪与轻量栈捕获降低热路径开销。

---

## 构建与命令

**前置要求：** Node.js `^20.19.0 || >=22.12.0`，pnpm >= 10，Rust 工具链（构建 Agent 时需要）

| 命令                     | 描述                                                   |
| ------------------------ | ------------------------------------------------------ |
| `pnpm install`           | 安装依赖（`preinstall` 钩子强制使用 pnpm）             |
| `pnpm build:ts`          | 按序构建 `@mitojs/node-shared` → `@mitojs/node` → CLI  |
| `pnpm build:rust`        | 仅构建当前平台 Rust Agent（`cd agent && bash ./build.sh`） |
| `pnpm build`             | 完整构建（TypeScript / Vite CLI + Rust Agent）         |
| `pnpm test`              | 运行包装工具测试与所有包的 Vitest 单测                 |
| `pnpm test:e2e`          | 完整构建并运行真实 SDK → Agent → CLI / PTY E2E 测试    |
| `pnpm lint`              | Biome 代码检查                                         |
| `pnpm check`             | `lint` + `test` + `build:ts` + `cargo check --locked`  |
| `pnpm clean`             | 清理构建产物（`dist/`、`esm/`、`.tsbuildinfo`）        |
| `pnpm commit`            | 暂存所有文件 + 交互式规范化提交（czg）                 |

**包级别构建：**
- `@mitojs/node-shared` / `@mitojs/node`：`scripts/build-tsc.mjs` → `dist/`（CommonJS + 类型声明）
- `@mitojs/node-cli`：Vite 8 构建 → `dist/`（`index.esm.js`、`index.cjs`、`cli.mjs`、`interactive-cli.mjs`）

---

## 代码风格

**格式化/Lint 工具：** Biome（v2.0.6）— 不使用 ESLint。

| 规则         | 设置                                       |
| ------------ | ------------------------------------------ |
| 缩进         | Tab，宽度 2                                |
| 行宽         | 120                                        |
| 分号         | `asNeeded`（仅在必要时使用）               |
| 引号         | 单引号                                     |
| 尾逗号       | ES5                                        |
| 箭头函数括号 | 始终使用                                   |
| 换行符       | LF                                         |
| Lint 规则    | recommended 规则集；`noExplicitAny` = info |

**TypeScript：**
- 严格模式（`strict: true`，`strictNullChecks: true`）
- 基础 target：`es2015`，module：`esnext`
- `@mitojs/node` 覆盖：target `ES2020`，module `CommonJS`
- `@mitojs/node-cli` 覆盖：module `Node16`，moduleResolution `node16`
- 使用 composite 构建与项目引用

**提交规范：** Conventional Commits，通过 commitlint + czg 执行。scope 来源于 workspace 包名 + `architecture` + `agent`。提交信息中常使用 emoji。

**Git 钩子：** Husky + lint-staged（pre-commit 执行 `npx lint-staged`）。

---

## 注释

生成代码时，以下 6 类关键位置**必须**添加注释说明：

| 类别         | 说明                                | 示例                                                       |
| ------------ | ----------------------------------- | ---------------------------------------------------------- |
| 设计决策     | 解释为什么选择当前方案而非其他方案  | `// 使用 Worker Thread 而非 child_process，避免序列化开销` |
| 平台兼容性   | 标注平台差异或条件分支的原因        | `// Windows 不支持 SIGUSR1，改用 named pipe 激活调试器`    |
| 性能关键路径 | 说明对性能有显著影响的实现细节      | `// 批量合并 IPC 消息，减少系统调用次数`                   |
| 协议约束     | 记录外部协议/规范的限制条件         | `// CDP 协议要求 id 单调递增，不可复用`                    |
| Workaround   | 说明临时方案的背景与移除条件        | `// Node.js < 20.6 不支持 --env-file，手动解析 .env`       |
| 接口契约     | 描述公开 API 的入参、返回值与副作用 | `// 返回的 Observable 在 unsubscribe 后自动停止采集`       |

**原则：**
- 注释解释 **Why**（为什么这样做），而非 **What**（做了什么）——代码本身应能表达 What。
- 如果删除注释后，未来的读者会对代码意图产生疑惑，则该注释是必要的。
- 禁止写无意义的重复注释（如 `// 设置端口` 对应 `setPort(8080)`）。
- 单行注释优先；仅在需要多条信息时使用多行注释块。

---

## 测试

### TypeScript 测试

**框架：** Vitest（v4.x）

**配置：**
- 各包独立 `vitest.config.ts`：`globals: true`，`environment: 'node'`
- 测试文件匹配模式：`**/*.spec.ts`
- 显式导入 `describe/it/expect/vi/beforeEach` 自 `vitest`

**测试位置：**
- `packages/node/src/__test__/` — 采集器测试（CPU、JS Error、Timeout）、二进制测试

**运行测试：**
```bash
pnpm test                            # 并行运行所有包的 vitest
pnpm --filter @mitojs/node test      # 运行单个包的测试
pnpm --filter @mitojs/node-cli test  # 运行 CLI 包的测试
```

### Rust Agent 测试

**框架：** cargo test（内置）+ serial_test + tower（端点测试）

**测试约定：**
- **公开 API 测试** → 独立 `tests.rs` 文件，通过对应模块 `mod.rs` 中 `#[cfg(test)] mod tests;` 引入
- **私有函数测试** → 源文件末尾行内 `#[cfg(test)] mod tests` 模块（Rust 要求同文件才能访问私有函数）
- 涉及全局状态（`PROCESS_DATA`）的测试使用 `#[serial]` 宏串行执行，测试前调用 `PROCESS_DATA.lock().unwrap().clear()` 清理状态
- HTTP 端点测试使用 `tower::ServiceExt::oneshot` 构造虚拟请求，无需启动真实 HTTP 服务器

**测试位置：**
- `agent/src/helper/tests.rs` — helper 模块公开 API（error、config、constants、path）
- `agent/src/data_processor/tests.rs` — Store CRUD、指标分发、15 分钟时序环形缓冲与淘汰
- `agent/src/ipc/process.rs`（行内）— `IpcMessage` 序列化、继承 fd 通信
- `agent/src/ipc/http/http.rs`（行内）— `classify_server_error()` 私有函数
- `agent/src/ipc/http/endpoints/tests.rs` — HTTP 端点集成测试（info、heartbeat、processes、metrics summary/series、update_process）

**运行测试：**
```bash
cd agent && cargo test               # 运行所有 Rust Agent 测试
cargo test -- --nocapture             # 运行并显示 println 输出
cargo test <test_name>                # 运行单个测试
```

**新增功能时必须补充单测：**
- 新增或修改 `helper/`、`data_processor/`、`ipc/` 下的逻辑时，必须在对应的 `tests.rs` 或行内测试模块中补充测试用例。
- 新增 HTTP 端点时，在 `agent/src/ipc/http/endpoints/tests.rs` 中添加路由测试。
- 新增公开结构体或枚举时，补充序列化/反序列化往返测试。
- 提交前执行 `cd agent && cargo test` 确保全部通过。

---

## TDD 测试驱动开发

开发新功能或修复缺陷时，必须遵循 TDD 范式：**先写失败测试 → 实现代码使其通过 → 重构**。

### 流程

```
Red → Green → Refactor
```

1. **Red**：编写一个描述预期行为的测试，运行确认失败。
2. **Green**：编写最少量实现代码使测试通过。
3. **Refactor**：在测试保护下优化代码结构。

### 要求

- 不允许在没有对应测试的情况下提交新的业务逻辑。
- 测试覆盖正常路径（happy path）和异常路径（error/edge case）。
- Mock 仅用于隔离外部依赖，不 mock 被测模块本身的内部逻辑。
- 提交前确保所有测试通过：`pnpm test` + `cd agent && cargo test`。

---

## 安全

- Rust Agent 二进制以子进程方式启动，通过继承 fd 3 进行就绪 IPC 通信，HTTP 服务仅监听 `127.0.0.1` 回环地址（默认端口 16666）。确保 `packages/node/binaries/` 中的二进制文件可信且未被篡改。
- Inspector 协议连接（`@mitojs/node-cli`）在 POSIX 上使用 SIGUSR1 按需激活目标进程调试器并校验 PID。仅对自己拥有的进程使用。
- CLI 的远程代码执行功能应仅限于开发/调试环境使用。

---

## 配置

**包管理器：** pnpm（通过 `preinstall` 脚本中的 `only-allow pnpm` 强制）

**工作空间定义**（`pnpm-workspace.yaml`）：
```yaml
packages:
  - 'packages/*'
```

**关键配置文件：**
- `biome.json` — 格式化与 Lint 规则
- `nx.json` — 任务运行器（6 个并行 worker）
- `commitlint.config.js` — 提交信息校验
- `utils/tsconfig/tsconfig.json` — 共享 TypeScript 基础配置
- `agent/Cargo.toml` — Rust Agent 依赖

**SDK 配置（`@mitojs/node`）：**
`MitoNode` 客户端接收通过 `deepmerge` 合并的选项。采集器按可配置的时间间隔运行，通过 RxJS Subject 发射数据。

**CLI 配置（`@mitojs/node-cli`）：**
CLI 二进制名称为 `mito-node`。使用 Commander.js 解析参数。通过 `--port` / `--host` 选项连接目标进程 Inspector。
