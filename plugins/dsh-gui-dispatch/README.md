# GUI 派单 / GUI Session Dispatch

在同一个 DeepSeek Harness（DSH）宿主中，通过会话关系画布设置定向派单权限。没有连线不能派单，主管任命不授予派单权。

## 下载与安装

- [0.3.0 Release](https://github.com/3SONGAFFF/dsh-custom-plugins/releases/tag/dsh-gui-dispatch-v0.3.0)：下载 `dsh-gui-dispatch-0.3.0.tgz` 及同名 `.sha256`，不要使用整仓 Source code 压缩包。[上一版 0.2.0](https://github.com/3SONGAFFF/dsh-custom-plugins/releases/tag/dsh-gui-dispatch-v0.2.0)仍可下载。
- 用 `Get-FileHash .\dsh-gui-dispatch-0.3.0.tgz -Algorithm SHA256`（Windows PowerShell）或 `shasum -a 256 dsh-gui-dispatch-0.3.0.tgz` 校验。再在 DSH 插件管理中选择 `.tgz` 添加，建议先在隔离配置验证。同一个配置不要同时启用两份。
- 包声明 DSH `>=0.2.2-rc.5 <0.3.0-0`、Node.js `^22.19.0 || >=24.0.0`。声明范围不代表各版本均实装验证。
- **升级或回退前备份** `$DSH_HOME/gui-dispatch/approved-board-v1.json`。该台账可能含任务正文和结果，请按会话数据保护；回退不要默认复用新版写入的台账。

## 会话关系画布

1. 打开 **设置 → 会话关系画布**，选择 DSH 原生工作区中的现有会话。会话右栏的「派单关系」只读显示直接收发关系，不显示工单正文。移出画布会撤销关联方向，不会删除真实会话。
2. 从发出方连到接收方；右键可调整方向，双向边的两个方向分别设置审批。**新建方向默认直发；从上一版升级保留的原有审批边仍逐单放行。** 需要逐单审批时请在对应方向启用。
3. `gui_workspaces_list` 查询可派目标。`gui_send({ sessionId, text })` 在直发边直接提交；在审批边只生成草稿，须用 `gui_request_dispatch_review({ id })` 唤起发起会话的原生审批卡。宿主已接收不代表任务完成；接收结果不明时先核对，不要重复调用。
4. 回执匹配请求 ID、任务正文及目标回合；对不上时保留为待核对，不自动重发。自动回执不附结果正文。已交给宿主的任务不因撤销授权而被撤回；接单后的执行权限仍由 DSH 决定。

## 从源码验证

使用 Node.js 24，在独立目录运行 `corepack pnpm install --frozen-lockfile --ignore-scripts` 和 `npm run verify`。验证会构建浏览器入口及第三方许可清单，随后执行类型检查、ESLint 和测试。本地 `link:` 安装前需要先构建；Release 的 `.tgz` 已包含构建产物。

## English

GUI Session Dispatch lets you manage directional dispatch permissions on a session relationship canvas within a single DSH host. Newly authorized directions default to direct dispatch; migrated approval-required edges keep that requirement. Configure one-time human approval per direction if needed. Download the versioned `.tgz` from Releases and verify its SHA-256. Back up the dispatch ledger before upgrading or rolling back.
