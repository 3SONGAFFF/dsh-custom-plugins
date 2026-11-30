# DSH 自建插件

这里发布自建的 DeepSeek Harness（DSH）插件。每个插件独立存放、独立版本化；更新一个插件不会更新其他插件。请下载对应 Release 的 `.tgz` 附件，不要使用 GitHub 自动生成的整仓源码压缩包安装。

| 插件 | 用途 | 已验证基线 | 下载 |
| --- | --- | --- | --- |
| [专注模式 · 只看壁纸](plugins/dsh-wallpaper-focus/) | 收起 DSH 界面，在浮窗查看会话状态和进行有限的会话操作；不依赖壁纸引擎。 | DSH Desktop `0.2.2-rc.5`；其他版本未验证。 | [0.2.3 的 Release](https://github.com/3SONGAFFF/dsh-custom-plugins/releases/tag/dsh-wallpaper-focus-v0.2.3) |
| [GUI 派单](plugins/dsh-gui-dispatch/) | 用会话关系画布管理定向派单权限和逐方向审批。 | 包声明 DSH `>=0.2.2-rc.5 <0.3.0-0`；未做本次隔离实装。 | [0.3.0](https://github.com/3SONGAFFF/dsh-custom-plugins/releases/tag/dsh-gui-dispatch-v0.3.0) · [上一版 0.2.0](https://github.com/3SONGAFFF/dsh-custom-plugins/releases/tag/dsh-gui-dispatch-v0.2.0) |

## 下载、核验和安装

1. 打开指定版本的 Release，下载同一版本的 `.tgz` 与 `.sha256` 附件。
2. 计算 `.tgz` 的 SHA-256 并与校验文件比对。Windows PowerShell 可用 `Get-FileHash .\dsh-wallpaper-focus-0.2.3.tgz -Algorithm SHA256`；其他系统可用 `shasum -a 256 dsh-wallpaper-focus-0.2.3.tgz`。
3. 在 DSH 的插件管理页面使用添加插件的入口，选择下载的 `.tgz`，再核对插件名称和版本。发行包的自动测试不代替实际 DSH 安装验证；建议先在隔离配置中试用。请勿在同一配置中同时启用两个来源的同一插件。

以后升级或回退时，从对应的 Release 下载指定版本，不跟随 `main` 分支。没有上一公开版时，可停用本插件以退出该功能。
