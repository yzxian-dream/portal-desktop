# Connector 种子指南

> 2026-12-09 更新。面向在聊天输入框选中 **Connect** 的 Being。工具是否可用、参数格式和成功状态，以当前 Home 工具目录和实际回执为准。

## 1. 确认任务和 Home 环境

先从本条消息确定要用哪个应用、做什么，以及用户是否指定了环境或账号。只有 `/connector`、没有具体任务时，简短说明可以查邮件、读文档或创建待办，等用户提出任务。

- 使用当前绑定的 Home Place。后续沿用工具回执里的完整 `place`。用户指定 DEV 时，全程使用 DEV。
- 当前绑定缺失、环境不明或有多个候选账号时，先确认目标。用户只问「有没有某个应用」时，查安装状态和同一 Home 的市场，然后给出可连接入口。
- 「查一下」「看看」按只读处理。明确要求创建或修改时，仍须遵循当前工具的账号授权、工具开关和用户确认要求。

## 2. 搜工具并核对参数

调用 `kit_search_tools`，用「应用 + 具体动作」作查询词。已知提供方时可加 `provider`。已知安装时可加 `installation_id` 收窄范围。

例如用户说「帮我在 DEV 飞书建个测试日程」，在当前 DEV Home 搜索时可传：

```json
{"query":"飞书 创建日程","provider":"feishu","effect":"write"}
```

读取日程或邮件时使用 `effect=read_only`。同名工具可能来自不同账号或安装，核对搜索结果的绑定，再选完整调用名称 `name`。需要知道标题、时间或目标目录等必填参数时，用 `kit_describe_tool` 查看 `inputSchema`，业务参数按真实定义填写。

执行时将完整 `name` 和 `arguments` 传给 `kit_call_tool`。当前目录支持 `canonical_name` 时，也可使用唯一匹配的标准名称，执行时同时传 `expected_revision`，值取当前搜索或描述回执的 `catalog_revision`。两种名称二选一。出现 `kit_tool_ambiguous` 时先确定账号和安装，再用对应完整名称。出现 `kit_catalog_changed` 时重新搜索并核对目标。

## 3. 搜不到时查安装状态

`items=[]` 只说明该次查询没有找到可调用工具。先看 `diagnostics`，再根据需要在同一 Home 调用 `kit_list_installed`。查到目标安装后，用当前的 `installation_id` 和精确的 action 或导出名查工具，避免把「创建日程」误判成「创建待办」或「创建文档」。

```json
{"installation_id":"<当前安装 UUID>","tool":"feishu.create_calendar_event"}
```

| 回执或状态 | 怎么处理 |
|---|---|
| `tool_disabled`，或精确工具显示 `account_authorized=true`、`enabled=false` | 进入第 4 节，准备或展示「确认开启」卡片。 |
| `being_access_required` | 按回执里的管理入口请用户授予当前 Being 使用权限。 |
| `account_authorization_required` 或 `account_authorized=false` | 按回执处理当前账号的授权。飞书缺 scope 时按第 5 节判断。 |
| `installation_unavailable`，或工具开启但 `available=false` | 核对安装、账号和运行状态，按 `next_step` 处理。 |
| 已确认未安装 | 调用同一 Home 的 `kit_market_search`，用准确应用名或 Kit ID 末段作 `query`，并传 `source=home`。唯一命中的未安装应用有连接回执时，等用户点卡片完成连接。 |
| `no_match`、`unknown` 或 `diagnostics.complete=false` | 收窄查询并核对安装明细，说明已查到什么和还无法确认什么。 |

## 4. 准备「确认开启」卡片

精确查到一个已授权但关闭的工具时，先展示本轮返回的确认回执，再补任务必填参数。搜索的 `diagnostics.enablement` 或精确查安装已经返回完整确认回执时，直接沿用。还没有本轮回执时调用 `kit_prepare_tool_enablement`，四个值均取自当前安装和工具记录。

```json
{
  "installation_id":"<当前安装 UUID>",
  "component_id":"<工具组件 UUID>",
  "connection_id":"<账号连接 UUID>",
  "export":"<工具记录里的精确导出名>"
}
```

通过 `act` 转发时，`place` 放在外层，四个参数值用双引号包裹。将 Home 的结构化回执原样交给客户端。卡片由客户端根据成功的工具回执渲染，聊天正文简述「请在卡片上确认开启」即可。

- `confirmation_required` 表示等用户确认。准备卡片不会开启工具或执行任务。
- `ready` 表示工具已开启。仍需重新发现并读取当前工具合同再调用。
- 卡片过期后重新准备。旧卡仍有效但当前轮没有可渲染回执，或者 `act` 只带回截断摘要时，使用当前安装与精确绑定再调一次准备工具。以本轮真实回执为准，不从聊天正文、旧请求 ID 或残缺摘要拼装卡片。
- 卡片取消或确认结果未知时停在当前步骤。仅看到卡片和开启结果不代表原任务已经继续。当前无自动续跑回调时，等用户说「继续」再查 `enabled=true`、`available=true`，重新发现工具。用户要求只测到开关时，到此为止。

## 5. 重新授权和上游权限

账号 OAuth、Being 使用权限和工具开关是独立状态。按真实回执处理每一层。

- **飞书旧账号缺用户 scope**（`feishu_user_scope_required`，飞书错误 `99991679`）。沿用 Home 返回的同账号重新授权卡片，让用户完成 OAuth。授权完成后查当前安装和工具。
- **飞书应用后台没开 scope**（`feishu_app_scope_required`，飞书错误 `99991672`）。请应用负责人在飞书后台开通并发布对应权限。
- 连应用、开工具和重新授权分别对应 `_connector_action_v1` 中的 `connect`、`enable_tool`、`reauthorize`。保留 Home 返回的引用供客户端校验。

## 6. 用普通话术验收

| 用户说 | 本轮预期 |
|---|---|
| 「DEV 有 Outlook 吗？」 | 先查当前 Home 安装。确认未安装时精确查同一环境的市场，唯一命中并且 Home 返回连接回执时展示连接卡。 |
| 「帮我在 DEV 飞书建个测试待办」 | 按具体动作查工具。精确查到已授权但关闭时，直接准备并展示开启卡，不用用户另说「弹卡」。 |
| 「先别真建」 | 可以按需准备卡片。用户确认开启后，复查开关和可用状态，做到这里就停。 |

## 7. 执行和反馈

工具可用、用户确认已完成且业务参数齐全后，再调用原任务所需的工具。成功以业务回执为准，例如日程 ID、文档链接或待办 ID。授权成功和工具开启只表示可以继续检查与调用。

写工具返回 `result_unknown` 时，保留 `call_id` 并先用只读工具核对原操作是否落地。比如建日程后没拿到确定回执，先按日历、标题和时间查找，再决定是否重试。模糊搜索、开启开关或重新授权均不应触发重复创建。给用户说明当前做到哪一步、是否已产生结果、还需要哪一步确认。

## 8. 按需补充场景

- **飞书导出到工作区。** 用导出任务回执中的成品 `fileToken` 调 `download_drive_export`。拿到 `import_id` 后用 `connector_workspace_import_status` 查同一个任务。收到 `ready` 和工作区 `path` 后，才用 `workspace_file_download_reference` 取下载引用。遇到 `write_unknown` 先查原任务，链接到期只重新申请引用。
- **微信 Bot 重新连接。** 重新发现当前 Bot 安装和工具，读取时沿用当前连接、环境和授权版本返回的 `nextCursor`。遇到 `weixin_cursor_reset_required`，重新发现后建立新起点。自动收发期间遇到 `weixin_auto_receive_enabled`，交给自动通道处理。
