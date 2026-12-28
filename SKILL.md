---
name: dsh-auto-review-default
description: 为 DSH「设置 → 会话默认权限」加入自动审查选项。升级覆盖安装目录后自动失效且不读取隐藏偏好；重跑即可适配并清除上次选择，DSH 原生支持后清理并提示。
disable-model-invocation: true
---

# 自动审查默认权限

只运行下面的确定性脚本，不要自行探索 DSH 代码、改写补丁或做额外验证。脚本负责定位 DSH、检查补丁结构、原子写入并输出结论。

## 应用或升级后重跑

在本 skill 目录运行：

```powershell
node scripts/auto-review-default.mjs
```

直接把脚本输出告诉用户。退出码为 0 表示成功；若非 0，只转述错误并停止，不要手工修改或换一种方式重试。

脚本只修改安装目录内的三处运行文件，不向 profile 写入自动审查选项。偏好保存在本 skill 目录的 `.state.json` 中，只有安装目录补丁完整且自动审查集成存活时才会读取：

- DSH 升级覆盖安装目录后，旧补丁消失，DSH 不读取该偏好；重启并刷新后没有任何可见或生效的残留。
- 重跑 skill 会清除上次选择，只恢复可选项；不会替你重新启用自动审查，需要你再次在设置中选择并确认风险。
- 后端权限服务改变后需要重启 DSH Web 宿主一次；仅刷新页面不够。设置页前端通常会自动热更新。
- 不自动重启、不操控页面、不创建测试会话。

脚本幂等处理：已应用且未选自动审查时不重复写入；已应用但选过自动审查时只清除选择；DSH 原生支持时清理自己的补丁、旧版 profile 残留和偏好，不自动启用原生选项；代码结构无法唯一匹配时不写入。

## 撤销

用户明确要求撤销时，在本 skill 目录运行：

```powershell
node scripts/auto-review-default.mjs --undo
```

同样只转述输出。脚本恢复安装目录文件、清理旧版 profile 残留和 skill 偏好；后端恢复后需要重启 DSH Web 宿主一次。

## 改动范围

脚本只维护：

- 已安装的 `@deepseek-ai/dsh-permission-presets` 后端权限服务补丁；
- 已安装的 `@deepseek-ai/dsh-client-ui-permission-presets` 设置页显示与风险确认补丁；
- 已安装的 `@deepseek-ai/dsh-settings` 默认权限保存拦截补丁；
- 本 skill 目录的 `.state.json`（仅记录是否选中自动审查）；
- 若发现旧版 skill 写进 profile 的 `auto-review-default` 临时预设，会将其清除，不会写入新的 profile 配置。

不改变已有会话，不替用户切换当前默认值，不增加自动运行任务，不在输入框增加第二个「自动审查」选项。升级后若尚未重启旧宿主，旧进程可能继续运行旧代码；以重启并刷新后的状态为准。
