# DSH Auto Review Default

> **维护状态：已被 DSH 原生功能取代。** 从 DSH `0.4.1-alpha.1` 起，「设置 → 会话默认权限」已原生提供「自动」选项及确认流程，不再需要安装或运行本 Skill。仓库仅保留给仍在使用旧 DSH 的用户作为临时适配；在原生版本上运行会只读识别并清理自己的旧偏好，不会改写安装文件。

为 DeepSeek Harness（DSH）的 **设置 → 会话默认权限** 增加「自动审查」可选项的临时适配 Skill。

输入框里原本就有唯一的「自动审查」入口，本 Skill **不会**再添加一个；它只补上“把自动审查选作新会话默认权限”时的选项、风险说明和确认流程。已有会话和当前权限不会被自动改动。

设计目标是 **升级即失效、重跑才恢复**：

- Skill 不向 profile 写入任何自动审查预设或默认值。
- 所有 DSH 行为改动只存在于安装目录的临时补丁中；DSH 升级覆盖安装文件后，新宿主自然回到原生行为。
- 自动审查的默认选择只在补丁完整且自动审查集成存活时生效，记录在 Skill 自有状态文件中。
- DSH 升级后若未重跑 Skill：设置页和输入框都不会出现「自动审查（未生效…）」之类的残留选项，新会话使用你原本的原生默认权限。
- 重跑 Skill 只恢复选项，**不会恢复上次选择**；需要你重新在设置中选择「自动审查」并确认实验性风险。

## 工作原理

当前 DSH 的「自动审查」是会话级 live 预设，不是原生可保存的默认预设。本 Skill 在安装目录内做三处临时适配：

1. `@deepseek-ai/dsh-permission-presets`：自动审查集成存活时，把 `auto` 加入设置页的默认可选列表，并在已选择自动审查时让新会话真正进入 `auto`。集成不可用时安全退回原生默认。
2. `@deepseek-ai/dsh-client-ui-permission-presets`：显示中文名称，并在把「自动审查」设为默认时展示与当前会话相同的实验性风险说明和确认。
3. `@deepseek-ai/dsh-settings`：拦截从设置页保存默认权限为 `auto` 的操作，不写入 profile，只更新 Skill 目录下 `.state.json`；改回普通预设时删除偏好并照常保存原生默认值。

因此 profile 始终只保留用户原本的权限配置：

- 补丁存在：偏好文件被读取，新会话自动审查；选择普通默认时会立即恢复原生行为并清除偏好。
- 升级覆盖补丁后：DSH 不再读取偏好文件，也不会显示任何 Skill 选项；偏好文件只是 Skill 目录内不被 DSH 读取的惰性数据，重跑 Skill 或撤销时清除。
- 旧版 Skill 曾在 profile 中写入 `auto-review-default` 临时预设；新版首次运行会清除该残留，移除被覆盖的默认值后自然继承原生默认。

## 环境要求

- 从 DSH 会话中运行 Skill，可使用可写的 **npm / CLI 安装**。
- 旧版补丁针对 DSH `0.4.0-alpha.2` 验证；按唯一代码锚点适配。DSH `0.4.1-alpha.1` 已验证为原生支持，脚本会识别并退场。
- Desktop `app.asar` 打包安装、只读安装目录、源码 checkout 不在原地修改；当前返回明确错误且不写入。
- 运行脚本只需要 DSH 自带的 Node 与 `yaml` 依赖，不额外安装 npm 包。

## 安装

Windows PowerShell，将仓库放到用户级 skill 目录，目录名保持 `dsh-auto-review-default`：

```powershell
git clone https://github.com/mathangler/dsh-auto-review-default.git "$HOME\.dsh\skills\dsh-auto-review-default"
```

macOS / Linux：

```sh
git clone https://github.com/mathangler/dsh-auto-review-default.git ~/.dsh/skills/dsh-auto-review-default
```

若自定义过 `DSH_HOME`，放到 `$DSH_HOME/skills/dsh-auto-review-default`。DSH 会从独立 skill 目录发现 `SKILL.md`。

旧版安装目录和调用名为 `auto-review-default`。升级到本版时请使用新目录名并改用 `/dsh-auto-review-default`，不要同时保留两个同名 Skill；旧版 profile 残留和旧状态会在新版运行时清理。

## 使用

**DSH `0.4.1-alpha.1` 及以上不需要运行。** 直接到「设置 → 会话默认权限」选择原生「自动」即可。如果旧版曾留下 `.state.json`，运行一次当前 Skill 会识别原生支持并清理它，不改安装目录。

在 DSH 中执行 `/dsh-auto-review-default`（或让助手运行该 Skill）。脚本做完全部工作，日常不需要额外检查或页面操作。

首次应用成功后**重启 DSH Web 宿主一次**，然后打开：

**设置 → 会话默认权限 → 选择「自动审查」→ 确认实验性风险**

- 后端补丁必须重启宿主后才加载，仅刷新页面不够。
- 设置页前端通常约 1 秒内自动热更新；刷新页面也可兜底。
- 重启后输入框仍只有原来的一个「自动审查」。
- 选择结果是 Skill 自有偏好，不改变 profile 中原生默认值；同一个安装内重启 DSH 后仍然有效。

### 升级后

DSH 升级覆盖安装文件后，无需做任何清理：重启并刷新后的新宿主不包含该 Skill 的任何选项或行为。**不要**在未重跑前期待自动审查仍生效；新会话使用原生默认权限。

需要时再次执行 `/dsh-auto-review-default`：

- 三个补丁都被覆盖：重新写入安装目录补丁，清除上次偏好；重启后在设置中重新选择。
- 补丁仍完整但之前选过自动审查：只清除偏好，立即回到原生默认；代码不重写，无需重启。
- 已原生支持：清除 Skill 补丁、旧版 profile 残留和偏好；不会自动启用原生自动审查，由你自己选择并确认。
- 结构无法唯一匹配：退出并报告未适配，不写入任何部分改动，也不删除偏好。

### 撤销

让助手调用 Skill 执行撤销，或在本 Skill 目录运行：

```powershell
node scripts/auto-review-default.mjs --undo
```

脚本只恢复自己维护的三个安装目录文件，并删除旧版 profile 残留与 Skill 偏好。撤销后需要重启 DSH Web 宿主一次。若只清理了偏好或旧配置，不需要重启。

## 改动范围与状态

只维护：

- `@deepseek-ai/dsh-permission-presets/lib/index.js`
- `@deepseek-ai/dsh-client-ui-permission-presets/lib/client.js`
- `@deepseek-ai/dsh-settings/lib/index.js`
- Skill 目录（`$DSH_HOME/skills/dsh-auto-review-default`）的 `.state.json`，仅含 `{"version":1,"selection":"auto"}`；已加入 `.gitignore`
- 仅在发现旧版残留时清理 profile `cordis.patch.yml` 的 `auto-review-default` 临时预设

所有修改先精确匹配唯一锚点、在内存中生成候选并做 JS 语法检查，再原子写入；中途失败会回滚已写文件。不重启进程、不操控 GUI、不创建测试会话、不发起任何外部请求。偏好文件不包含对话内容、密钥或其他个人数据。

升级后若尚未重启或页面仍加载旧模块，旧进程可能继续显示旧代码；以重启宿主并刷新页面后的状态为准。

## 开发与测试

测试只在临时副本中操作，不改当前 DSH 安装或 profile。请在 DSH 会话环境（有 `DSH_INSTALL_DIR`、`DSH_PROFILE_DIR`）中运行：

```powershell
node --test tests/run.mjs
# 或 npm test
```

旧版补丁测试使用 `tests/fixtures/legacy-0.4.0-alpha.2` 中固定的上游 MIT 文件，不随当前 DSH 升级漂移。测试覆盖：全新应用保持 profile 字节不变、v2 补丁迁移到新状态路径、dry-run、幂等重跑、撤销、清除旧版 profile 残留并保留自定义权限配置、升级覆盖后不读取偏好、重跑丢弃上次选择、仅重新修补缺失文件、结构失配零写入、原生支持清理、DSH `0.4.1-alpha.1` 原生退场，以及设置保存拦截、设置视图覆盖和权限后端实际默认/回退行为。共 15 项。

## 目录

```text
SKILL.md                     # Skill 指令
scripts/auto-review-default.mjs
tests/run.mjs                # 隔离行为测试
README.md
package.json
```
