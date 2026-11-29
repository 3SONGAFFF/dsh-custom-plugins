# GUI 派单 / GUI Session Dispatch

在同一个 DeepSeek Harness（DSH）宿主内把任务交给已获授权的会话。本版默认启用 **A 模式：定向授权 + 每单人工放行**，复用 DSH 原生会话和审批界面，不额外启动服务或监听端口。

## 下载与安装

- [0.2.0 Release](https://github.com/3SONGAFFF/dsh-custom-plugins/releases/tag/dsh-gui-dispatch-v0.2.0)：下载 `dsh-gui-dispatch-0.2.0.tgz` 和同名 `.sha256`，不要使用 GitHub 自动生成的整仓 Source code 压缩包。
- 用 `Get-FileHash .\dsh-gui-dispatch-0.2.0.tgz -Algorithm SHA256`（Windows PowerShell）或 `shasum -a 256 dsh-gui-dispatch-0.2.0.tgz` 校验，再在 DSH 插件管理中选择 `.tgz` 添加。建议先在隔离配置验证，不与另一安装来源同时启用。
- 包清单声明 DSH `>=0.2.1-0 <0.3.0-0` 和 Node.js `^22.19.0 || >=24.0.0`。清单范围不代表各版本均做过实装；见对应 Release 的验证说明。

## 如何派单

1. 在 **设置 → 大总管控制台 → 会话与通讯 → 显式派单授权** 设置单向授权。任命主管不授予派单权，新会话默认无权，反向派单须另授权。
2. 发起会话可用 `gui_workspaces_list` 查询可派目标，再用 `gui_send({ sessionId, text })` 生成工单草稿；生成草稿不发送任务。
3. `gui_request_dispatch_review({ id })` 会在发起会话打开 DSH 原生审批卡。核对目标和正文并一次性放行后，宿主才会异步投递。设置页只能查看工单，不提供放行入口。
4. 已投递不等于已完成。回执按工单请求 ID 匹配；不明确的结果保留为待核对，不自动重发或回注原会话。撤销定向授权将阻止尚未投递的工单，不撤回已交给宿主的任务。

A 模式不会自动导入旧授权；旧 HTTP 直发、主动探活和自动汇报投递暂停，不影响 DSH 原生用户发送消息。工单存储在当前宿主的 `$DSH_HOME/gui-dispatch/approved-board-v1.json`，可能包含任务正文和结果；请按会话数据保护。首版最多保留 500 张工单，达到上限时不会自动清理。一套 `DSH_HOME` 只运行一个 A 模式写入宿主。接单后的执行权限仍由 DSH 决定。

## 源码验证

建议用 Node.js 24 在隔离目录运行 `corepack pnpm install --frozen-lockfile --ignore-scripts`，随后执行 `npm run verify`（类型检查、ESLint 和测试）。公开版本以相应 Release 标签为准，不以 `main` 最新提交作为安装版本。首个公开版尚无上一公开版，可停用插件以退出该功能。

## English

GUI Session Dispatch passes tasks between explicitly authorized sessions on the same DSH host. A dispatch starts as a draft; only a one-time human approval in the originating DSH session lets the host dispatch it. The host accepting a task is not proof it completed. Approval does not grant permission for actions taken by the receiving session. Download the versioned `.tgz` from Releases and verify its SHA-256 before testing it in an isolated DSH profile.
