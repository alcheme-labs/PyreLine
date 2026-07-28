# PYRELINE（薪火）桌面 Demo 发布检查单

## 自动门禁

- [ ] `pnpm typecheck`
- [ ] `pnpm test`
- [ ] `pnpm build`
- [ ] `pnpm licenses:generate` 后 `THIRD_PARTY_NOTICES.md` 无差异
- [ ] `pnpm desktop:dist`
- [ ] 服务实际只绑定 `127.0.0.1`
- [ ] 无令牌 HTTP API 与 WebSocket 均被拒绝

## 干净工作区演练

- [ ] 首次启动出现系统工作区选择器，取消不会启动后台服务
- [ ] 选择工作区后只创建一个 canonical 工作区记录
- [ ] 未配置模型时不能发送，并能直接打开端点设置
- [ ] 配置并试连模型后，可创建任务并完成第一轮运行
- [ ] 需要审批的工具调用可批准、拒绝并正确恢复
- [ ] 失败显示可读原因，可重试错误能从原目标重新运行
- [ ] Diff、账本、节点事件与 checkpoint 可读取
- [ ] 退出再启动后，任务、Run、事件和 checkpoint 仍存在
- [ ] 1024×700 下三栏不改为纵向堆叠，主操作区仍可用

## 外部分发前人工门禁

- [ ] 使用正式 App 图标和版本号
- [ ] 配置 Apple Developer ID 签名
- [ ] 完成 Apple notarization 与 stapling
- [ ] 在未安装 Node/pnpm 的干净 Mac 安装并启动
- [ ] 验证 macOS Gatekeeper、目录选择和文件权限提示
- [ ] 使用演示专用目录、模型账号和限额密钥，不放真实资产

未完成「外部分发前人工门禁」时，只能作为本机或受控现场 Demo，不应声明为公开可下载的正式版本。

## 公开源码门禁

- [ ] `LICENSE`、`NOTICE`、`SECURITY.md`、`PRIVACY.md` 与 `THIRD_PARTY_NOTICES.md` 均存在
- [ ] 使用 Gitleaks 扫描完整私有 Git 历史且没有未处理发现
- [ ] 从待发布提交运行 `pnpm public:archive`
- [ ] 确认归档不含 `.git/`、`.xinhuo/`、`docs/notes/`、`docs/plans/` 或 `docs/research/`
- [ ] 用归档内容初始化新的公开仓库，不推送私有开发仓库历史
- [ ] 在新仓库重新运行安装、类型检查、测试与构建
