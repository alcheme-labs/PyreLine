# PYRELINE（薪火）

PYRELINE（薪火）是一个本地优先的桌面 Coding Agent 工作台。一个窗口对应一个工作区；Agent、任务、审批、运行事件、检查点与账本共用同一套 Core 和 SQLite 状态。

> PyreLine is a local-first desktop coding-agent workspace. The desktop app, local server, agent runtime, approvals, run events, checkpoints, and ledger share one Core and one SQLite state model.

## 运行桌面 Demo

要求：Node.js 22+、pnpm 10+、macOS。

```bash
pnpm install
pnpm desktop:dev
```

首次启动会打开系统目录选择器。选择后，Agent 只在该工作区内读写；应用会自动创建工作区记录。进入「配置 API Key / 端点」保存并试连模型，然后在左侧创建任务、发送第一条消息。

## 生成安装包

```bash
pnpm desktop:dist
```

输出位于 `packages/desktop/release/`。本地 Demo 可使用未签名构建；面向外部公开分发前仍需配置 Apple Developer ID 签名与 notarization。

## 生成公开源码快照

```bash
pnpm public:archive
```

命令从已提交版本生成不包含 Git 历史的源码压缩包，输出到 `.public-release/`。内部研究、实施计划和项目笔记不会进入压缩包；README、用户手册和发布检查单会保留。

## 仅启动本地服务

```bash
pnpm build
node packages/server/dist/cli.js serve --project /absolute/workspace/path
```

服务只监听 `127.0.0.1`，每次启动生成随机控制令牌。请使用终端打印的完整 URL 打开 UI；API 与 WebSocket 都会校验该令牌。

## 验证

```bash
pnpm typecheck
pnpm test
pnpm build
```

更完整的 Demo 操作与发布边界见 [用户手册](docs/user-guide.md) 和 [Demo 发布检查单](docs/demo-release-checklist.md)。

## 开源与安全

PyreLine 采用 [Apache License 2.0](LICENSE)，版权归杭州星原驱动科技有限公司所有。提交改动前请阅读 [贡献指南](CONTRIBUTING.md)；安全问题请按 [安全策略](SECURITY.md) 私下报告。数据处理边界见 [隐私说明](PRIVACY.md)，生产依赖许可证清单见 [第三方软件声明](THIRD_PARTY_NOTICES.md)。
