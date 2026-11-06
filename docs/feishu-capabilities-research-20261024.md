# YFP 飞书接入、权限与可检测性调研（2026-10-24）

> **结论先行：** 页面可以展示飞书实际返回的应用授权、应用可用范围、通讯录范围及各个只读资源探测结果；但**不能把本地环境变量、已勾选的权限名称、SDK 客户端已构造或一次失败/成功，伪装成“已获飞书后台审批”**。审批、应用可用范围、通讯录数据范围、机器人能力、事件订阅和云文档资源协作权限均由飞书开发者后台、飞书管理后台或资源所有者控制。
>
> 本文只引用飞书开放平台官方资料；没有从官方可访问文本中确认的内容明确标为“未核实”。没有读取任何 `.env` 或密钥。

## 1. 调研范围与判定口径

对照的仓库材料：

- `飞书应用申请与本地配置指南.md`：已有应用创建、登录、发布、机器人、目录、卡片回调及文档 OAuth 指南。
- `packages/backend/src/directory.ts`：以应用身份分页读取通讯录授权范围、部门直属员工、单个授权员工和机器人所在群，并将同步快照写入本地数据库。
- `packages/backend/src/notifications.ts`：以应用机器人发送消息；将本地附件上传为 IM 文件/图片后再发送。
- `packages/backend/src/feishu-document-metadata.ts`：以**当前用户**的 OAuth `user_access_token` 读取 Docx/Wiki/Sheets/Bitable 标题；令牌过期时会刷新并保存轮换后的凭据。
- `packages/backend/src/integrations.ts`：接收并校验 `card.action.trigger` 回调。

### 1.1 三层权限不能混为一谈

1. **API scope（接口权限）**：应用对特定 OpenAPI/事件的资格。飞书 API 文档中的“Required scopes”是 **OR**；“Required field scopes”决定响应里某个敏感字段能否返回，可能形成额外的 **AND**。来源：[申请 API 权限](https://open.feishu.cn/document/server-docs/application-scope/introduction)。
2. **数据/资源范围**：即使 API scope 已生效，`tenant_access_token` 仍只能访问应用的通讯录数据范围，或被实际共享给应用的文档、文件夹、Wiki 节点。来源：[配置应用数据权限](https://open.feishu.cn/document/api-call-guide/calling-process/configure-app-data-permissions)、[云文档资源授权](https://open.feishu.cn/document/faq/trouble-shooting/how-to-add-permissions-to-app)。
3. **应用可用范围**：谁可以使用应用/机器人；它和可读取的数据范围不同。对私聊机器人消息，收件人必须在机器人可用范围内。来源：[应用权限 FAQ](https://open.feishu.cn/document/faq/server-side-generic-questions/app-permission)、[发送消息](https://open.feishu.cn/document/server-docs/im-v1/message/create)。

因此，页面状态至少应分为：**已配置（本地）**、**飞书授予的 API scope**、**飞书数据/资源范围**、**真实只读探测**、**未知/需后台审批**。禁止用其中任一状态替代另一个。

## 2. tenant/user access token 的区别

| 维度 | `tenant_access_token`（应用身份） | `user_access_token`（用户身份） |
| --- | --- | --- |
| 主体 | 应用本身。自建应用的当前 token 获取端点是 `POST https://accounts.feishu.cn/oauth/v3/token`，`grant_type=client_credentials`。 | 已完成 OAuth 授权的具体用户。授权码和刷新也使用 `POST https://accounts.feishu.cn/oauth/v3/token`，分别是 `grant_type=authorization_code` 与 `grant_type=refresh_token`。 |
| 需要用户授权 | 不需要；服务器用 App ID/Secret 换取。 | 需要用户完成授权码流程；用户还必须在应用可用范围内。 |
| 作用范围 | 开放平台将其作为应用身份；受已激活的 **tenant-token scopes**、应用数据范围及具体资源授予共同限制。通讯录尤其受应用数据范围过滤。 | 代表该用户；受该用户自己的通讯录可见范围、用户获授 scopes 和该用户实际文档/群资源权限限制，不使用应用通讯录数据范围替代用户权限。 |
| 本仓库适用处 | `DirectoryService`、`NotificationService` 的机器人和通讯录调用。 | `FeishuDocumentMetadataResolver` 按当前查看者读取外部文档标题。 |
| 可观察 scope | 获取当前 token 时，OAuth v3 响应的 `scope` 为该 token 最终生效 scope；但页面不能据此推断其他 token。应用已向租户申请/获授状态应使用 §3.1 接口。 | OAuth v3 换取/刷新响应同样返回实际 `scope`；服务器可能裁剪请求值，必须以响应 `scope` 为准。没有找到可替代的“枚举任意已存 user token scope”的官方只读端点。 |

来源：[获取访问凭证](https://open.feishu.cn/document/ukTMukTMukTM/uMTNz4yM1MjLzUzM)、[获取自建应用 tenant_access_token（当前 OAuth v3）](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/authentication-management/access-token/tenant_access_token)、[获取 user_access_token v3](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/authentication-management/access-token/get-user-access-token-v3)、[刷新 user_access_token v3](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/authentication-management/access-token/refresh-user-access-token-v3)。

**令牌处理边界：** `tenant_access_token` 和 `user_access_token` 都只能由后端持有；App Secret 不能进入前端、日志或页面。自建应用 OAuth v3 token 可能很长，飞书建议整条存储/传输链预留至少 4 KB。`refresh_token` 只能使用一次，成功刷新后旧 refresh token 立即失效，必须原子地保存替代值。

## 3. 页面可用的治理类只读检测

### 3.1 查询当前应用在租户的 scope 授权状态

| 项目 | 已核实内容 |
| --- | --- |
| 精确端点 | `GET https://open.feishu.cn/open-apis/application/v6/scopes` |
| token | `Authorization: Bearer <tenant_access_token>`；仅 tenant token。 |
| 最低 scope | **无**。 |
| 响应与分页 | 成功业务字段为 `code`、`msg`、`data.scopes[]`；每项为 `scope_name` 和 `grant_status`，其中 `1`=已授权、`2`=未授权。官方文档没有此接口的 `page_token` / `has_more`，不能自行假设分页。 |
| 读检测 | 这是查看“当前应用向当前租户申请的权限授权状态”的首选只读检测。页面应保留原始失败/未安装语义；没有出现的 scope、调用失败、token 失效不是同一种状态。 |
| 副作用 | GET 不修改飞书资源。 |
| 审批/发布 | 它只**读取**状态，不能授予权限。权限需要在开发者后台添加、创建版本、提交发布并按租户规则由管理员审批。 |

来源：[查询租户授权状态](https://open.feishu.cn/document/application-v6/scope/list)、[申请 API 权限](https://open.feishu.cn/document/server-docs/application-scope/introduction)。

> `POST /open-apis/application/v6/scopes/apply` 虽然本身不要求 scope，却会**向租户管理员发起审批申请**，同一租户、同一应用版本最多受其他员工申请 10 次限制。它有外部副作用，不应成为页面的隐式“检测”或被展示为已审批；见[向管理员申请授权](https://open.feishu.cn/document/application-v6/scope/apply)。

### 3.2 查询自建应用可用范围

| 项目 | 已核实内容 |
| --- | --- |
| 精确端点 | `GET https://open.feishu.cn/open-apis/application/v2/app/visibility?app_id={AppID}&user_page_size={≤1000}&user_page_token=…` |
| token / 最低 scope | 仅自建应用、`tenant_access_token`；`admin:app.info:readonly`。 |
| 资源范围 | 返回 `departments`、`users`、`groups`、对应 `invisible_*` 和 `is_visible_to_all`。用户分页使用 `has_more_users` / `user_page_token`；单独配置的用户才列在 `users`，部门/用户组中的成员不会逐一展开。要返回 `users[].user_id` 还需 `contact:user.employee_id:readonly`。 |
| 读检测与副作用 | 只读 GET，可作为“飞书声明的应用可用范围”证据；不能凭它断言机器人已经开启、某文档已授权或目录范围为全员。 |
| 审批/发布 | 可用范围变更随新应用版本发布/审批生效，且企业管理员可在管理后台进一步配置/阻止成员。 |

来源：[获取应用在企业内的可用范围](https://open.feishu.cn/document/server-docs/application-v6/admin/obtain-the-app-availability-in-an-organization)、[应用权限 FAQ](https://open.feishu.cn/document/faq/server-side-generic-questions/app-permission)。

### 3.3 查询通讯录实际数据范围

| 项目 | 已核实内容 |
| --- | --- |
| 精确端点 | `GET https://open.feishu.cn/open-apis/contact/v3/scopes?department_id_type=open_department_id&user_id_type=user_id&page_size={1..100}&page_token=…` |
| token | **仅** `tenant_access_token`。 |
| 接口最低 scope（OR） | `contact:contact.base:readonly` **OR** `contact:contact:access_as_app` **OR** `contact:contact:readonly_as_app`。 |
| 代码所需额外字段 scope | `directory.ts` 要求 `user_id_type=user_id` 且读取 `user_ids`，所以还需 **AND** `contact:user.employee_id:readonly`；否则用户 ID 不返回。 |
| 资源范围 | 返回 `department_ids`、`user_ids`、`group_ids`、`has_more`、`page_token`。配置为“全部员工”时会返回一级部门、根部门直属用户和用户组；非全员范围只返回授权条目，并不会展开部门下所有员工。 |
| 读检测与副作用 | 完整翻页是外部只读，能准确展示应用**当前通讯录数据范围**。本地 `DirectoryService.processDirectorySync` 不适合称“纯探测”：它还会把结果 upsert 到本地人员/目录/同步状态表。页面若仅检测，应调用独立只读探测而不复用会写库的同步任务。 |
| 审批/发布 | 自建应用需在开发者后台配置“tenant token scope 可访问数据范围”，提交版本并由企业管理员审批后生效；默认通讯录范围可能与应用可用范围一致，但两者不是同一概念。 |

来源：[获取通讯录授权范围](https://open.feishu.cn/document/server-docs/contact-v3/scope/list)、[通讯录权限范围](https://open.feishu.cn/document/server-docs/contact-v3/scope/scope_authority)、[配置应用数据权限](https://open.feishu.cn/document/api-call-guide/calling-process/configure-app-data-permissions)。

## 4. 机器人、消息和 IM 上传

### 4.1 机器人所在群 / 群基本信息

| 项目 | 已核实内容 |
| --- | --- |
| 精确端点 | `GET https://open.feishu.cn/open-apis/im/v1/chats?page_size={≤100}&page_token=…`。`directory.ts` 已按 `has_more` / `page_token` 分页。 |
| token | `tenant_access_token` 或 `user_access_token`；现有目录同步采用应用/机器人身份。 |
| 最低 scope（OR） | `im:chat:readonly` **OR** `im:chat` **OR** `im:chat:read` **OR** 历史 `im:chat.group_info:readonly`。应优先申请只读 `im:chat:readonly`。 |
| 资源/可用范围 | 前提是**开启机器人能力**。返回 token 所代表用户或机器人成员身份所在的群，**不包含 p2p 单聊**；群列表不是“企业所有群”。应用身份下可用作“机器人所在群”选择器。 |
| 读检测 | GET 是只读，返回 `items[].chat_id/name/...`、`has_more`、`page_token`。`232025` 表示机器人能力未启用，`232034` 表示应用不可用或已停用；任一错误都不能改写为“没有群”。 |
| 副作用检测 | 无外部副作用。需要逐个更详细群信息时可读群信息接口，但本项目当前仅依赖列表名称和 ID，无需增加调用。 |
| 审批/发布 | 在开发者后台增加机器人能力和上述 scope，创建新版本、提交发布并完成企业审批。机器人入群/发言权限仍在群内设置。 |

来源：[获取用户或机器人所在的群列表](https://open.feishu.cn/document/server-docs/group/chat/list)、[发送消息](https://open.feishu.cn/document/server-docs/im-v1/message/create)。

### 4.2 发送应用机器人消息

| 项目 | 已核实内容 |
| --- | --- |
| 精确端点 | `POST https://open.feishu.cn/open-apis/im/v1/messages?receive_id_type=open_id|chat_id` |
| token | `tenant_access_token` 或 `user_access_token`；`notifications.ts` 以应用身份发送，收件人为 `open_id` 或 `chat_id`。 |
| 应用身份最低 scope（OR） | `im:message:send_as_bot` **OR** `im:message` **OR** 历史 `im:message:send`。最低权限优先选择 `im:message:send_as_bot`。若以用户身份发送则是另一套 **AND**：`im:message` + `im:message.send_as_user`，不是现有方案。 |
| 资源/可用范围 | 必须开启并发布机器人能力；给人发消息时人必须在机器人可用范围内，给群发消息时机器人必须已在群且拥有发言权限。相同用户和相同群均限制 5 QPS。`uuid` 可在一小时内请求去重，但首次调用仍会真实发送。 |
| 可读检测方法 | §3.1 可以确认 API scope，§3.2 可确认应用可用范围，§4.1 可确认机器人已在目标群；三者仍不能保证群未禁言、用户未关闭机器人消息或内容能通过 DLP。官方没有“验证发送权限但不发送消息”的等价只读接口。 |
| 有副作用检测方法 | **不存在无副作用的真实投递探测。** 只能在页面明确显示收件人、固定文本、将要发送的内容和外部副作用后，由管理员显式确认一次真实发送；记录 `message_id` 或失败码。不得在刷新、进入页面或“检查配置”时发送。 |
| 审批/发布 | scope/机器人/可用范围变更均须在飞书后台版本发布并按租户规则审批；页面仅能链接后台和展示读回状态。 |

来源：[发送消息](https://open.feishu.cn/document/server-docs/im-v1/message/create)。

### 4.3 IM 文件和图片上传

| 项目 | 文件 | 图片 |
| --- | --- | --- |
| 精确端点 | `POST https://open.feishu.cn/open-apis/im/v1/files` | `POST https://open.feishu.cn/open-apis/im/v1/images` |
| token | 仅 `tenant_access_token` | 仅 `tenant_access_token` |
| 最低 scope（OR） | `im:resource:upload` **OR** `im:resource` | 同左 |
| 前提和结果 | 机器人能力；multipart 上传，非空且 ≤30 MB，返回 `file_key`。只可由同一应用机器人用该 key 发文件。 | 机器人能力；multipart 上传，非空且 ≤10 MB，发送消息需 `image_type=message`，返回 `image_key`。 |
| 可读检测方法 | §3.1 可确认 scope 是否授予，但不能确认机器人能力、配额、文件大小/格式、存储状态或最终消息发送资格。 | 同左。 |
| 有副作用检测方法 | **没有安全的只读探测。** 上传本身就创建平台资源，且上传后 key 可被后续发送；不能拿用户文件或随机内容做隐式“连通性测试”。页面应显示“权限未实测”，引导使用现有人工确认的附件转发流程。 | 同左。 |
| 审批/发布 | 在后台启用机器人、申请 scope、创建版本并完成审批后才可使用。 | 同左。 |

来源：[上传文件](https://open.feishu.cn/document/server-docs/im-v1/file/create)、[上传图片](https://open.feishu.cn/document/server-docs/im-v1/image/create)。

## 5. 云空间文件元数据和文件列表

### 5.1 文件元数据

| 项目 | 已核实内容 |
| --- | --- |
| 精确端点 | `POST https://open.feishu.cn/open-apis/drive/v1/metas/batch_query`，body 为 `request_docs`（1–200 项，每项 `doc_token` 和 `doc_type`）及可选 `with_url`。 |
| token | `tenant_access_token` 或 `user_access_token`。 |
| 最低 scope（OR） | `drive:drive.metadata:readonly` **OR** `drive:drive`。应选择 `drive:drive.metadata:readonly`。 |
| 资源范围 | 返回标题、所有者、创建/最后修改时间等；逐项失败列表 `failed_list[].code` 可为 `970003`（无元数据权限）或 `970005`（不存在/已删除）。应用身份仍必须已获得实际文件/资源权限；用户身份须为用户自己可访问的资源。 |
| 读检测与副作用 | POST 语义为读取元数据，不写入文件；可作为有指定 token 时的细粒度只读探测。不要由此推断文件内容读取权限或文件夹枚举范围。 |
| 审批/发布 | 新增 scope/应用配置走后台创建版本和审批；资源所有者仍需按文档资源授权应用或用户。 |

来源：[获取文件元数据](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/drive-v1/meta/batch_query)、[云文档资源授权](https://open.feishu.cn/document/faq/trouble-shooting/how-to-add-permissions-to-app)。

### 5.2 列出文件夹内文件

| 项目 | 已核实内容 |
| --- | --- |
| 精确端点 | `GET https://open.feishu.cn/open-apis/drive/v1/files?folder_token={可选}&page_size={≤200}&page_token=…` |
| token | `tenant_access_token` 或 `user_access_token`。 |
| 最低 scope（OR） | `space:document:retrieve` **OR** `drive:drive:readonly` **OR** `drive:drive`；仅列目录时优先 `space:document:retrieve`。 |
| 资源范围 | 仅返回指定文件夹的直接子项，不递归；`folder_token` 为空时是用户云空间列表。应用身份读个人云空间文件夹前仍须已获得该文件夹资源权限。 |
| 读检测与副作用 | GET 是只读；可作为“指定 folder token 当前是否可列出”的可选探测，但空列表不等于没有权限之外的全局文件。分页继续依赖 `has_more` / `next_page_token`。 |
| 审批/发布 | 同 §5.1：scope 后台发布/审批 + 资源所有者授权。 |

来源：[列出文件夹中的文件](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/drive-v1/file/list)。

## 6. Docx、Wiki、Sheets、Bitable 标题探测

现有 `FeishuDocumentMetadataResolver` 不以应用机器人读取标题，而是使用当前访问者加密保存的 `user_access_token`。这与《飞书应用申请与本地配置指南》“标题按当前查看者的源权限读取”一致；不要改成 tenant token 后把应用权限扩大为所有项目成员可见。

| 类型 | 精确只读端点 | 最低 scope（OR，优先只读） | token/资源要求 | 读检测和状态 |
| --- | --- | --- | --- | --- |
| Docx | `GET /open-apis/docx/v1/documents/:document_id` | `docx:document:readonly` OR `docx:document` | tenant 或 user；当前实现用 user。调用主体对该文档还必须有读/编辑等实际文档权限。 | 返回 `data.document.title`。`1770032` / HTTP 403 是资源拒绝，`1770002`/`1770003` 是不存在/删除。 |
| Wiki | `GET /open-apis/wiki/v2/spaces/get_node?token=:token`（若以实际文档 token 查询还须 `obj_type`） | `wiki:node:read` OR `wiki:wiki` OR `wiki:wiki:readonly` | tenant 或 user；当前实现用 user。主体必须有节点阅读权限；文档资源和 Wiki 节点都有权限层。 | 返回 `data.node.title`；另可得到 `obj_token`/`obj_type`。`131006` 是节点/空间权限拒绝，`131005` 是找不到。 |
| Sheets | `GET /open-apis/sheets/v3/spreadsheets/:spreadsheet_token` | `sheets:spreadsheet:readonly` OR `sheets:spreadsheet` OR `drive:drive:readonly` OR `drive:drive` | tenant 或 user；当前实现用 user。主体须有实际表格读/编辑权限。 | 返回 `data.spreadsheet.title`。`1310213` 权限失败，`1310214` 不存在，`1310249` 已删除。 |
| Bitable/Base | `GET /open-apis/bitable/v1/apps/:app_token` | `base:app:read` OR `bitable:app:readonly` OR `bitable:app` | tenant 或 user；当前实现用 user。主体仍须有实际 Base 资源权限。 | 返回 `data.app.name`；`1254040` 为 AppToken 不存在。资源权限拒绝不能降级成“已确认可访问”。 |

来源：[Docx 文档基本信息](https://open.feishu.cn/document/server-docs/docs/docs/docx-v1/document/get)、[Wiki 节点信息](https://open.feishu.cn/document/server-docs/docs/wiki-v2/space-node/get_node)、[Sheets 信息](https://open.feishu.cn/document/server-docs/docs/sheets-v3/spreadsheet/get)、[Bitable App 信息](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/bitable-v1/app/get)。

### 6.1 探测副作用和发布要求

- 以上四个业务端点均是**外部读操作**，适合页面对“当前用户 + 当前 URL”做一次真实可读性确认；必须保留 `restricted`、`not_found`、`reconnect_required`、`unavailable`、`unverified` 的区别，不能用 URL 片段猜标题。
- 但复用现有 resolver 并非严格的零副作用：访问 token 过期时会调用 OAuth v3 刷新端点，并将新 access/refresh token 加密回写本地数据库；旧 refresh token 随成功刷新失效。因此按钮文案应写“读取文档元数据；必要时轮换并保存当前用户令牌”，而不是“零副作用检查”。
- 当前文档授权所需 `offline_access docx:document:readonly wiki:node:read sheets:spreadsheet:readonly base:app:read` 已在 `auth.ts` 的文档专用 OAuth 请求中列出，也已在现有指南 §11.1 记录。`offline_access` 是为了返回 refresh token；安全设置中的“刷新 user_access_token”开关和新增 scope 都要发布生效。
- API scope 不是实际资源授权。以 tenant token 读取目标文件时，资源所有者要把应用加为文档应用/协作者，或按官方云文档授权方法授权；以 user token 读取时，用户本人需具备资源访问权。来源：[云文档资源授权](https://open.feishu.cn/document/faq/trouble-shooting/how-to-add-permissions-to-app)、[刷新 user_access_token v3](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/authentication-management/access-token/refresh-user-access-token-v3)。

## 7. 通讯录授权范围、部门和员工列表的精确最小权限

`directory.ts` 并非只需要“能调用接口”：它拒绝缺少 `user_id`、`open_id` 或姓名的记录，并读取员工状态、职务和部门 ID。下表把 API 调用 scope 与实际读取字段拆开，避免漏掉字段 scope 后出现“接口 200、数据却不完整”。

| 现有调用 | 端点 / token | 接口 scope（OR） | 代码读取字段需要的 scope | 最小权限优先组合 |
| --- | --- | --- | --- | --- |
| 读取通讯录数据范围 | `GET /contact/v3/scopes`；仅 tenant | `contact:contact.base:readonly` OR `contact:contact:access_as_app` OR `contact:contact:readonly_as_app` | 由于现有参数是 `user_id_type=user_id`，`user_ids` 还需 `contact:user.employee_id:readonly`。 | `contact:contact.base:readonly` **AND** `contact:user.employee_id:readonly`。 |
| 列部门直属员工 | `GET /contact/v3/users/find_by_department`；tenant 或 user，现有用 tenant | `contact:contact.base:readonly` OR `contact:department.organize:readonly` OR `contact:contact:access_as_app` OR `contact:contact:readonly` OR `contact:contact:readonly_as_app` | `user_id`：`contact:user.employee_id:readonly`；`name`：`contact:user.base:readonly`；`status`、`job_title`：`contact:user.employee:readonly`；`department_ids`：`contact:user.department:readonly`。每个字段还可由文档列出的更广 contact scope 覆盖。 | `contact:contact.base:readonly` **AND** `contact:user.employee_id:readonly` **AND** `contact:user.base:readonly` **AND** `contact:user.employee:readonly` **AND** `contact:user.department:readonly`。 |
| 读一个已授权员工 | `GET /contact/v3/users/:user_id`；tenant 或 user，现有用 tenant | `contact:contact.base:readonly` OR `contact:contact:access_as_app` OR `contact:contact:readonly` OR `contact:contact:readonly_as_app` | 与上一行相同。 | 与上一行相同。 |

为了减少申请项数而采用 `contact:contact:access_as_app` 或 `contact:contact:readonly_as_app` 加 `contact:user.employee_id:readonly`，可能也能覆盖现有字段；但前者是更宽的通讯录应用身份权限，**不能宣称它是最小权限方案**。按最小权限原则应优先采用表中的细粒度组合，并只把确需同步的部门/员工加入通讯录数据范围。

对 tenant token：部门/员工必须在应用通讯录数据范围内；根部门 `department_id=0` 时要求应用有全员通讯录范围。对 user token：结果按该用户的组织架构可见范围过滤。接口分页和字段语义见[获取部门直属用户列表](https://open.feishu.cn/document/server-docs/contact-v3/user/find_by_department)、[获取单个用户信息](https://open.feishu.cn/document/server-docs/contact-v3/user/get)、[通讯录范围介绍](https://open.feishu.cn/document/server-docs/contact-v3/scope/scope_authority)。

## 8. 事件订阅和卡片回调

### 8.1 当前实现对应的卡片回调

- 现有 `IntegrationService.handleFeishuCallback` 只接受 schema 2.0 的 `card.action.trigger`；会校验 verification token、加密内容、App ID、tenant_key、操作者 open_id 和本地幂等事件。
- 飞书开发者后台路径是“开发配置 → 事件与回调”。当前项目回调地址为 `POST https://{公开域名}/api/v1/integrations/feishu/callback`；本机 `localhost` 不能被飞书服务器访问。
- 开发者后台保存请求网址时，飞书会向该地址 POST `url_verification`；服务器必须在 **1 秒**内原样返回 `challenge`。配置 Encrypt Key 后请求体会变成加密 `encrypt` 字段。卡片动作实际回调则要求业务服务器在 **3 秒**内响应。
- `card.action.trigger` 的事件订阅 Required scopes 是**无**；只有希望收到其中的敏感 `user_id` 字段时才需 `contact:user.employee_id:readonly`。现有代码用 `open_id`，不应仅为此字段额外申请 user ID 权限。

来源：[配置请求网址](https://open.feishu.cn/document/ukTMukTMukTM/uYDNxYjL2QTM24iN0EjN/configure-web-hook-url)、[将事件发送至开发者服务器](https://open.feishu.cn/document/event-subscription-guide/event-subscriptions/event-subscription-configure-/choose-a-subscription-mode/send-notifications-to-developers-server)、[卡片回传交互](https://open.feishu.cn/document/feishu-cards/card-callback-communication)。

### 8.2 可检测性与发布边界

- 未找到一个可替代开发者后台、能**只读查询“当前事件订阅和请求 URL 已实际发布”**的通用官方 Server API。因此页面只能显示本服务的本地配置/最后成功回调等**本地事实**，或显示“飞书后台状态未验证”；不得显示“已订阅”绿勾。
- 修改回调 URL、Encrypt Key/Verification Token、订阅事件、应用能力或权限后，都要在飞书后台创建新版本、提交发布并经企业管理员审批才生效。保存 URL 本身还会触发一次飞书对该 URL 的验证请求，是受控的外部副作用。
- 其他事件的最低 scope 由该**具体事件**文档的“Required scopes”决定，不能从 `card.action.trigger` 的“无”推广到所有事件。

来源：[自建应用开发流程](https://open.feishu.cn/document/home/introduction-to-custom-app-development/self-built-application-development-process)、[申请 API 权限](https://open.feishu.cn/document/server-docs/application-scope/introduction)。

## 9. 应用 scope 的批量导入 JSON

**已确认：** 飞书开发者后台“权限与范围”页提供“批量导入/导出权限”；导入仅作为本次新申请，不影响已申请/已开通权限；后台会按 tenant-token 与 user-token 类型分别展示，去重后添加。文档还说明可按后台“示例格式”输入，或一键将输入内容格式化为 JSON；导出可复制当前应用已申请（待发布、审核中、已开通）的 scopes。来源：[申请 API 权限 > Batch Import and Export API Scopes](https://open.feishu.cn/document/server-docs/application-scope/introduction)。

**格式来源补充：** 初次调研时，官方页面可访问文本没有给出 JSON 的字面示例，因此当时只提供文字申请单。随后用户提供飞书后台示例 `{"scopes":{"tenant":[…],"user":[…]}}`，现按该结构实现可复制 JSON，不再以缺少格式阻止导入入口；格式来源是用户提供的后台示例，不宣称已替用户完成后台导入。

页面按所选能力的实际调用身份分别生成 tenant/user 数组，每组 OR 只取首选最小 scope，去重排序，不把示例中的额外 scope 全部默认申请。保留文字申请单与 JSON 预览；批量导入、数据范围变更和事件/机器人配置仍要走版本发布与企业管理员审批，用户 scope 还需相应 OAuth 授权。

## 10. 与现有仓库的对照：已有能力与缺口

### 已有且与官方一致

1. 指南已正确区分 `tenant_key` 与 `tenant_access_token`，并用 `GET /open-apis/tenant/v2/tenant/query` 取得 `tenant_key`；也明确了应用可用范围、发布/审批及机器人不是登录前置条件。
2. `DirectoryService` 已完整分页 `contact/v3/scopes`、部门直属用户和机器人所在群，并拒绝不完整的关键用户字段；`NotificationService` 已为消息使用 `uuid` 幂等键、将发送前状态记录为未知外部结果，符合“平台接受消息不等于员工确认”的边界。
3. 指南 §11 已列出目录、群绑定、消息、IM 资源上传、卡片回调和文档 OAuth 的业务前提；文档专用 OAuth 请求已经包含 `offline_access docx:document:readonly wiki:node:read sheets:spreadsheet:readonly base:app:read`。
4. `FeishuDocumentMetadataResolver` 用当前用户 token 读取标题，且把重连、无权限、删除/不存在、不可用区分为不同状态；这是正确的资源授权边界。
5. 卡片回调已校验请求而非依赖浏览器 Cookie，并对重复事件做幂等入队，符合后台回调的安全模型。

### 应在接入/权限页面明确补足的事实

1. **应用 scope 授权**：增加 §3.1 `GET /application/v6/scopes` 的真实状态显示；这是无 scope 的只读查询，不应从环境变量推断。
2. **范围分层**：同时呈现应用可用范围、通讯录数据范围和实际资源探测；它们不能合并成一个“已授权”。
3. **目录最小字段权限**：现有指南只概述“通讯录读取”；目录代码实际还需要 `contact:user.employee_id:readonly`、名字、在职/职务、部门字段的 scope。申请单应据 §7 写清楚 AND 关系，并要求配置通讯录数据范围。
4. **机器人/消息/上传的检测边界**：群列表可只读探测；消息发送和 IM 上传没有无副作用的真实验证。消息测试须由管理员显式确认；上传只显示未实测，复用既有附件转发流程。
5. **文档探测副作用说明**：外部文档元数据 GET 是读取，但既有 resolver 可能轮换并落库用户 token；UI 不应误称其为零副作用。
6. **事件订阅状态**：当前本地配置、URL 校验成功或收到历史回调，都不是官方后台“现已发布订阅”的权威证明。页面应链接后台并显示未验证，而非伪造授权。
7. **批量导入**：已按用户提供的 `scopes.tenant` / `scopes.user` 示例实现复制入口及预览，详见 §9；复制成功不代表已导入、审批或发布。

## 11. 推荐的后台发布/审批操作顺序

1. 在开发者后台按实际启用能力申请最小 API scope；目录、机器人、文档 OAuth 应分开列明 tenant/user token 类型。
2. 对 tenant-token 通讯录能力配置**通讯录数据范围**；把目录同步需要的部门/员工纳入范围，勿因应用可用范围而假设已覆盖全员。
3. 启用机器人能力后，配置应用可用范围；需要群通知时把机器人加入具体群并保证发言权。
4. 要读取应用身份云文档/文件夹时，由资源所有者按飞书资源权限把应用/机器人或相应群作为协作者；用户身份读取则让该用户取得资源访问权。
5. 要使用卡片交互时，在后台配置公网请求 URL、Verification Token、Encrypt Key，订阅 `card.action.trigger`；服务端先处理 challenge 和加密校验。
6. 创建应用版本，核对“能力、scope 变更、可用范围、事件订阅、申请理由”，提交发布；由企业管理员在飞书后台完成审批。只有飞书实际批准后，页面的 scope/status 检测才能显示“已授权”。

来源：[自建应用开发流程](https://open.feishu.cn/document/home/introduction-to-custom-app-development/self-built-application-development-process)、[申请 API 权限](https://open.feishu.cn/document/server-docs/application-scope/introduction)、[配置应用数据权限](https://open.feishu.cn/document/api-call-guide/calling-process/configure-app-data-permissions)。

<a id="m08-external-evidence"></a>
## 12. M08 发送与回执主源补充（2026-10-28）

1. [消息创建](https://open.feishu.cn/document/server-docs/im-v1/message/create)的 `uuid` 是一小时内的去重键，不是永久 exactly-once 保证。`230049` 不证明最终受理；M08 对不确定请求保留原键与未知结果，不自动重发。
2. [指定消息查询](https://open.feishu.cn/document/server-docs/im-v1/message/get)必须有 `message_id`，没有按发送 UUID 查询的接口。返回 `data.items[]`，含消息 ID、发送者应用/租户、删除标记和正文；`card_msg_content_type=user_card_content` 可请求原卡片格式。没有 ID 时不能用收件人/相同正文搜索替代操作身份。
3. [真实已读事件](https://open.feishu.cn/document/server-docs/im-v1/message/events/message_read)是 `im.message.message_read_v1`，针对用户阅读机器人私聊消息，需发布对应订阅及 `im:message:readonly` 或 `im:message`。事件提供 header 的应用/租户/event ID，以及 reader 的 open_id/tenant_key/read_time 和 `message_id_list`。它不是任意外部操作回执；[接收消息事件](https://open.feishu.cn/document/server-docs/im-v1/message/events/receive)也不是本应用发送受理的通知。
4. [文件上传](https://open.feishu.cn/document/server-docs/im-v1/file/create)、[图片上传](https://open.feishu.cn/document/server-docs/im-v1/image/create)没有消息 UUID 那样的幂等参数。已知 key 可以使用对应下载接口，但没有查询丢失上传 key 或删除 IM 媒体的通用协议；撤回消息不是删除上传资源。未知上传不能盲重传，孤立上传须保留责任。
5. 已对安装的 `@larksuiteoapi/node-sdk@1.76.0` 源码和声明确认：媒体 `create` 只返回 `res.data`，不保留完整 code envelope；通用 `Client.request` 保留响应。当前[发送实现](../packages/backend/src/notifications.ts)因此用通用请求记录媒体结果，保留 SDK 鉴权与真实 Axios multipart 流；限制重定向/超时，并在 SDK 记录异常前移除请求头、凭据及文件流。
6. 应用凭据与回调验签值目前由部署环境提供，不存在一个“删数据库行即断开应用”的安全动作。本地命名空间匹配不证明 scope、事件订阅或远端资源权限。M08 记录所需处理器/凭据及未解决证据，不实现未经验收的强制卸载或未知结果重发。

本轮受控 HTTP、SDK、签名与多进程证据见[实施记录](archive/插件化实施拆解.md#m08-evidence)；没有将其冒充真实飞书应用发布、消息送达或媒体资源验收。
