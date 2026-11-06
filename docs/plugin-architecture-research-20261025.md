# YFP 多行业插件化架构调研记录（2026-10-25）

> **结论先行：** YFP 可以借鉴四个项目的**边界设计**，不能复用其源码、把其运行时当作 YFP 已有能力，或把“插件已加载 / 菜单消失 / Tool 已注册”当作授权、停用或外部副作用的完成证明。首期应继续采用**受审的一方静态装配 + 平台统一发布版本**：代码制品、租户启用、单次执行是三个平面；业务 Module 拥有事实与规则，宿主拥有身份、租户、资源授权、运行和执行治理。
>
> 本文是主设计 [《插件化与多行业扩展架构设计》](archive/插件化与多行业扩展架构设计.md) 的可追溯调研输入，不取代该设计，也不构成部署、迁移、外部平台或生产验收记录。未读取 `.env`、未操作业务数据，未修改应用代码、依赖或数据库。
>
> **快照说明：** 本文记录 M01 实施前的仓库状态；本地源码会继续演进，旧事实不应当作现状。M01 已完成的会话/Work 上下文解耦与实际证据见[实施记录](archive/插件化实施拆解.md#11-m01-实施与验证记录2026-10-26)；外部固定提交的研究结论不变。

## 1. 范围、证据口径与非目标

### 1.1 要回答的问题

1. 停用是否真的阻断请求、权限、调度/后台任务，还是仅隐藏入口？在途工作、外部请求和回滚由谁保证？
2. 启用、禁用、重载、移除各自修改什么；代码包、元数据、schema 和业务事实是否被删除？
3. 基础模块可否以模块/插件方式组织但不能被租户关闭或移除？
4. 角色、资源范围、业务数据和 Agent 的 Tool/Skill 分别由谁拥有；哪些层不能互相替代？
5. 现有 YFP 与这些机制的真实距离是什么？

**口径：**“已证实”仅指下列固定源码快照或本仓库当前源码可直接读出；“可借鉴”是本项目设计判断；“未证实”不得在主设计中提升为产品承诺。外部源码只作为行为证据，不复制实现、类型定义或框架结构。

### 1.2 固定来源快照

| 项目 | 固定快照与用途 | 版本边界 |
| --- | --- | --- |
| Frappe | [`frappe@6f01c085a2ca83ffe3fa5a8e1ba6fe598ca19a51`](https://github.com/frappe/frappe/commit/6f01c085a2ca83ffe3fa5a8e1ba6fe598ca19a51)：App disable/remove、请求、权限、调度与通用后台执行 | 该提交在调研时是 `develop` 的一次快照，**不是稳定版、兼容性或生产行为承诺**。 |
| ERPNext（Frappe 对照） | [`erpnext@3093887b00cd389509a527af9516db5368297f98`](https://github.com/frappe/erpnext/commit/3093887b00cd389509a527af9516db5368297f98)：`modules.txt` | 同为 `develop` 在 2026-10-25 的独立固定快照；不与 Frappe SHA 混写，也不是发布版承诺。 |
| NocoBase | [`nocobase@9d752bb60d8eca5883e4357eefbff46d56c941d1`](https://github.com/nocobase/nocobase/tree/9d752bb60d8eca5883e4357eefbff46d56c941d1)：插件生命周期、AI loader、ACL scope | `main` 的固定提交，只描述该提交。 |
| Backstage | [`backstage@36c6cbac91157b2a430e531a50abf09bacd8af91`](https://github.com/backstage/backstage/tree/36c6cbac91157b2a430e531a50abf09bacd8af91)：后端装配、扩展点、权限责任 | `master` 的固定提交，只描述该提交。 |
| Pi | [`earendil-works/pi@d5b3de22d0e24a3e9c38a9410d3329b099717283`](https://github.com/earendil-works/pi/tree/d5b3de22d0e24a3e9c38a9410d3329b099717283)：package、extension、Skill/Tool 分层 | `main` 的固定提交，只描述该提交。 |

除 GitHub 固定提交外，Backstage 权限的可读概览也由同一提交的 [Markdown 源](https://github.com/backstage/backstage/blob/36c6cbac91157b2a430e531a50abf09bacd8af91/docs/permissions/overview.md) 提供；本文不引用会漂移的分支链接来支撑关键结论。

## 2. 本仓库现状：事实，而非目标架构的既成实现

| 现有事实 | 证据 | 对本次设计的含义 |
| --- | --- | --- |
| API 进程在 `AppModule.register` 中显式构建 `WorkService`、`CollaborationService`、`ReportService`、`AgentService` 等，并手工连接调用关系。 | [`apps/api/src/app.module.ts:37-78`](../apps/api/src/app.module.ts#L37-L78) | 这是受审静态装配，不是动态插件发现器。可向模块化单体演进，但不应假装已有租户任意安装 npm 代码的宿主。 |
| Worker 同样显式实例化服务，注册 `agent-run`、通知、报告、目录、回调及附件清理作业。 | [`apps/worker/src/main.ts:18-105`](../apps/worker/src/main.ts#L18-L105) | API 与 Worker 都必须迁移同一模块状态/授权规则；只改 HTTP 菜单或 API 注入不是停用。 |
| Agent 的会话 scope 仅有 `personal`、`reports`、`project`；创建和历史读取会复核当前项目/团队资格。 | [`packages/backend/src/agent.ts:1415-1504`](../packages/backend/src/agent.ts#L1415-L1504) | 已有“内容快照不等于持续执行权”的可复用基础，但尚无 Module 启停状态。 |
| 当前协作 Thread 的对象类型仅为 `issue`，服务端也按 Issue + Project 复核对象。 | [`packages/contracts/src/collaboration.ts:13-14`](../packages/contracts/src/collaboration.ts#L13-L14)、[`packages/backend/src/collaboration.ts:654-664`](../packages/backend/src/collaboration.ts#L654-L664) | 公共评论/附件不能因添加新行业模块就继续把一切伪装成 Issue；需引入受控 `ResourceRef` 及 owner 解析。 |
| 项目成员资格是资源范围的一部分：租户、有效期、父级继承及 `includeDescendants` 都在 `WorkService.requireProject` 中检查。 | [`packages/backend/src/work.ts:178-235`](../packages/backend/src/work.ts#L178-L235) | `manager/member` 不是全局业务通行证；可作为未来 role grant 必含 resource scope 的事实基线。 |
| 当前 Work 的安排批准在一个事务内锁定提案、项目、任务、容量与旧分配，重验权限、版本、容量后才写入承诺/通知意图。 | [`packages/backend/src/work.ts:1087-1151`](../packages/backend/src/work.ts#L1087-L1151) | 不应为“插件化”机械拆开这类强一致命令，更不能以事件/Tool 调用代替其事务不变量。 |
| 当前 Agent 只使用 `@earendil-works/pi-agent-core` 与 `pi-ai` 建受限工具循环；没有导入 Pi Coding Agent 的 package/extension/resource loader。 | [`packages/backend/src/agent-context.ts:1-115`](../packages/backend/src/agent-context.ts#L1-L115)、[`packages/backend/src/agent.ts:626-705`](../packages/backend/src/agent.ts#L626-L705) | 不能从 Pi Coding Agent 的 package、Skill 或 extension 能力推导 YFP 已支持自动发现、信任确认或热重载。 |
| 现有持久表已经用 `tenant_id`、项目外键、成员关系、Agent session owner/scope 等表达多类所有权。 | [`packages/database/src/schema.ts:23-83`](../packages/database/src/schema.ts#L23-L83)、[`packages/database/src/collaboration-schema.ts:6-116`](../packages/database/src/collaboration-schema.ts#L6-L116)、[`packages/database/src/assistant-schema.ts:99-158`](../packages/database/src/assistant-schema.ts#L99-L158) | 多 Module 共用一个 PostgreSQL 是可行的；但直接跨表写入不等于公共 Interface，也尚未出现 `module owner` 元数据。 |

> 因而本次的“插件”是**受平台审核、共同发布的一方 Module 制品**，而非把陌生第三方代码放进生产进程。租户启用状态和一次 Run 的权限也不是同一个布尔值。

## 3. Frappe：停用保留数据，但不是完整的执行隔离协议

### 3.1 已证实：disabled 的状态、依赖和数据语义

- Frappe 把 site 的已安装 App 与 `disabled_apps` 分开保存；`get_active_apps()` 从已安装 App 中排除 disabled App。见 [`frappe/apps.py`](https://github.com/frappe/frappe/blob/6f01c085a2ca83ffe3fa5a8e1ba6fe598ca19a51/frappe/apps.py)。
- [`disable_app`](https://github.com/frappe/frappe/blob/6f01c085a2ca83ffe3fa5a8e1ba6fe598ca19a51/frappe/installer.py) 的注释明确是“保留 schema 和 data，但使该 App 在该 site 不再生效”。它拒绝禁用框架 `frappe` 自身；在 `APP_STATE_LOCK` 内阻止禁用仍被其他 active App 依赖的 App，运行 before/after hook，写 disabled 状态并提交，异常时回滚数据库事务、最终清缓存。
- `enable_app` 同样检查已安装与依赖先后，恢复状态而不是重新同步 schema。这是“**停用优先、保留事实**”的直接证据，不是删除语义。
- 对照的 [`ERPNext modules.txt`](https://github.com/frappe/erpnext/blob/3093887b00cd389509a527af9516db5368297f98/erpnext/modules.txt) 在**同一个 ERPNext App**内列出 Accounts、CRM、Manufacturing、Stock 等模块。这证明成熟的行业域可以在一个 App 内分模块；**不能**将这些行解释为可独立安装、独立版本或独立租户启停的 App。

**可借鉴：**基础能力可以以 Module 形式组织，但需要有宿主层不可停用/不可移除的保护；停用应先检查依赖，默认保留业务事实。YFP 应把基础身份、租户、授权、审计、作业协调和资源资格视为受保护的 host 能力，而不是某租户可卸载的行业 Module。

**拒绝照搬：**Frappe 的 App/site 模型、Hook 执行和 DocType 模型都不是 YFP 的运行模型；不能把“Frappe 拒绝禁用 `frappe`”直接等同于 YFP 已经实现 protected Module。

### 3.2 请求、菜单与权限：三件不同的事

1. **菜单、Hook 与网站发现会避开 disabled App。**`get_active_apps()` 被 Apps 页面/默认路由使用；网站路由枚举默认也是 active apps；`before_request`、`after_request` 等标准 Hook 通过 `get_hooks()` 取得。来源：[Apps 注册表](https://github.com/frappe/frappe/blob/6f01c085a2ca83ffe3fa5a8e1ba6fe598ca19a51/frappe/apps.py)、[网站路由](https://github.com/frappe/frappe/blob/6f01c085a2ca83ffe3fa5a8e1ba6fe598ca19a51/frappe/website/router.py)、[请求流水线](https://github.com/frappe/frappe/blob/6f01c085a2ca83ffe3fa5a8e1ba6fe598ca19a51/frappe/app.py)。这解释了界面/常规发现为何消失，**不等于授权已经撤销**。
2. **标准 DocType 权限有 disabled-module 硬拒绝。**`get_disabled_modules()` 从 disabled App 的非 custom Module Def 推导模块；`has_permission()` 在角色、owner 与 user permission 之前检查 `is_module_disabled(meta.module)`，为真即拒绝。来源：[App 状态](https://github.com/frappe/frappe/blob/6f01c085a2ca83ffe3fa5a8e1ba6fe598ca19a51/frappe/app_state.py)、[权限检查](https://github.com/frappe/frappe/blob/6f01c085a2ca83ffe3fa5a8e1ba6fe598ca19a51/frappe/permissions.py)。这说明“模块状态参与服务端权限判断”的设计价值。
3. **但 disabled 不是通用 RPC 执行栅栏。**请求 dispatcher 解析 whitelisted method 后调用 `frappe.get_attr`；该 resolver 仅拒绝“未安装”的 App，随后直接 import module，并没有 `disabled_apps` 判断。来源：[请求 handler](https://github.com/frappe/frappe/blob/6f01c085a2ca83ffe3fa5a8e1ba6fe598ca19a51/frappe/handler.py)、[`get_attr`](https://github.com/frappe/frappe/blob/6f01c085a2ca83ffe3fa5a8e1ba6fe598ca19a51/frappe/utils/__init__.py)。所以不能把 disabled App 当作所有自定义 whitelisted method 的全局拒绝器；其安全性仍取决于目标方法是否走到 DocType/业务权限检查。

**对 YFP 的结论：**Module 状态必须在每条业务 command、Agent Tool 以及 worker handler 的服务端入口重验；隐藏导航、前端 capability、类型注册、Tool 是否列出均不能替代该检查。

### 3.3 调度与后台：已阻止的只是一类，不是全部

- Frappe scheduler 在取 job 时排除 disabled App 的 scheduler hook；`ScheduledJobType.enqueue()` 与 `execute()` 也各检查 `is_app_disabled`。disabled 时保留 Scheduled Job Type 行而跳过入队/执行。来源：[scheduler](https://github.com/frappe/frappe/blob/6f01c085a2ca83ffe3fa5a8e1ba6fe598ca19a51/frappe/utils/scheduler.py)、[Scheduled Job Type](https://github.com/frappe/frappe/blob/6f01c085a2ca83ffe3fa5a8e1ba6fe598ca19a51/frappe/core/doctype/scheduled_job_type/scheduled_job_type.py)。
- 通用 background job 执行器则按方法字符串调用 `frappe.get_attr`；该路径如上只检查 App 是否已安装。因此，源码不能支持“停用后任何已排队的自定义 job 都不会运行”的说法。来源：[background jobs](https://github.com/frappe/frappe/blob/6f01c085a2ca83ffe3fa5a8e1ba6fe598ca19a51/frappe/utils/background_jobs.py)。
- scheduler job 的 `execute()` 会在**该 job 的本地数据库事务**失败时 rollback；这不能反向证明 disable 会取消正在跑的 job，更不能撤销一个已经发出的网络请求或外部写入。

**对 YFP 的结论：**不能只在 scheduler 过滤 Module；入队、认领前、每个可产生业务写入/外部动作的边界均须确认当前 tenant Module epoch/status 与 actor/resource 资格。网络调用不持有长数据库事务；未知外部结果必须保存为待核对事实，不可盲目重发。

### 3.4 remove/uninstall：与 disable 有意不同

[`remove_app`](https://github.com/frappe/frappe/blob/6f01c085a2ca83ffe3fa5a8e1ba6fe598ca19a51/frappe/installer.py) 会：检查依赖、支持 dry-run、默认在非 dry-run 时先备份，随后删除 App owned modules、关联文档、DocTypes 和其表、Module Def，最后从 installed apps 删除。故它是**明确的破坏性卸载路径**，不是 disabled 的同义词。

这也有硬边界：源码没有展示针对在途 HTTP 请求、通用队列作业、外部回执的 drain/cancel 协议；Frappe 事务 rollback 仅覆盖其数据库事务，不承诺 hook 或外部副作用回滚。YFP 不应把“有 dry-run/backup”写成任意恢复保证。

## 4. NocoBase：插件状态 + reload/restart，不等于在途工作收敛

### 4.1 启动、启用、禁用的精确语义

固定快照中的 [`PluginManager.load`](https://github.com/nocobase/nocobase/blob/9d752bb60d8eca5883e4357eefbff46d56c941d1/packages/core/server/src/plugin-manager/plugin-manager.ts) 在加载前和加载时跳过 `plugin.enabled === false` 的插件；被跳过的插件不会在**下一次 load/reload**执行 `beforeLoad`、collection/AI/load 流程。

同文件中的 `enable` 会加载 plugin、collection、AI、插件逻辑，执行 enable hook、`db.sync()`、首次 install，更新 `applicationPlugins` 的 `enabled/installed/version/packageName`，然后调用 `app.tryReloadOrRestart()`；`disable` 则执行 disable hook、内存置 `enabled=false`、持久化 `applicationPlugins.enabled=false`，随后同样调用 `app.tryReloadOrRestart()`。异常路径也会请求 `tryReloadOrRestart({ recover: true })`。

[`Application.tryReloadOrRestart`](https://github.com/nocobase/nocobase/blob/9d752bb60d8eca5883e4357eefbff46d56c941d1/packages/core/server/src/application.ts) 的代码明确：已经 started 时调用 `restart`；restart 依次触发 `beforeStop`、`reload`、`start`，否则调用 `reload`。所以“启停后生效”不是纯前端开关，而是应用级 reload/restart 协调。

**不能外推：**这些调用没有证明下列任一保证：正在执行的 HTTP 请求被取消、worker/scheduler 工作被 drain、所有 Tool/Skill/MCP 被运行时注销、已提交数据库工作被统一回滚，或外部副作用被补偿。YFP 不应称其为可直接复用的停机协议。

### 4.2 remove 的语义比 Frappe 更窄

[`PluginManager.remove`](https://github.com/nocobase/nocobase/blob/9d752bb60d8eca5883e4357eefbff46d56c941d1/packages/core/server/src/plugin-manager/plugin-manager.ts) 删除 `applicationPlugins` 元数据；仅在没有 `applications` collection 的条件下尝试删除相应 `node_modules` 包目录。它没有通用业务 collection/schema/data 删除循环，也没有调用 Plugin 基类虽声明但该方法未使用的 `beforeRemove`/`afterRemove`。插件元数据 collection 是 system data，字段包括 name、packageName、version、enabled、installed、builtIn、options，见 [collection 定义](https://github.com/nocobase/nocobase/blob/9d752bb60d8eca5883e4357eefbff46d56c941d1/packages/core/server/src/plugin-manager/options/collection.ts)。

因此：**NocoBase remove 不能等同 Frappe remove-app，也不能等同 YFP 的业务数据销毁。**对 YFP 而言，代码制品移除、tenant Module disabled、业务数据保留/归档、销毁申请、历史渲染与授权保留必须是不同状态机和审批动作。

### 4.3 `loadAI()` 已包含 Tool、Skill、MCP（以及 AI Employee）

在这个固定快照，Plugin 的 [`loadAI`](https://github.com/nocobase/nocobase/blob/9d752bb60d8eca5883e4357eefbff46d56c941d1/packages/core/server/src/plugin.ts) 已从插件 `<root>/ai` 扫描并加载：

| 资源 | 证实的扫描类别 | 结论 |
| --- | --- | --- |
| Tools | `tools` 下 TS/JS 及描述文件 | Tool 是插件可加载的执行能力。 |
| MCP | `mcp/*.ts`、`mcp/*.js` | MCP 配置/实现也在插件 AI 资源面。 |
| Skills | `skills/**/SKILLS.md` | Skill 可与代码制品一起发现。 |
| AI Employees | `ai-employees` 入口与 prompt | 另有 Agent/employee 资源层。 |

这只证明**启动/enable 的发现与加载**。disabled 插件在后续 `load()` 会被跳过；源码没有证明 disable 当场撤销已经注册的 AI 资源，或中止已在运行的模型/Tool 调用。YFP 可以采用“Module 贡献声明 + 受控注册表”的设计，但 Tool 的可见/注册状态绝不能取代运行时授权。

### 4.4 ACL scope 值得借鉴的部分与不足

[`RoleResourceActionModel.writeToACL`](https://github.com/nocobase/nocobase/blob/9d752bb60d8eca5883e4357eefbff46d56c941d1/packages/plugins/@nocobase/plugin-acl/src/server/model/RoleResourceActionModel.ts) 将 resource action 的 fields 与 scope 映射给 ACL：scope key 为 `own` 时写 `own=true`，并写入 `filter`。这是“**action 授予必须带资源过滤/所有者条件**”的明确例子。

但它不证明：所有业务 collection 自动拥有 owner、所有 API 都执行相同过滤、插件元数据 owner 自动传递给业务数据，或 tenant disabled 自动收回已获授权。故 YFP 只借鉴“grant 必带 scope”的方向；每个 Module 仍必须定义自己的 ResourceRef 解析、集合过滤、单对象读取和写入复核。

## 5. Backstage：启动时装配，资源 owner 在插件侧执行

### 5.1 装配不是运行时热插拔

[`BackendInitializer`](https://github.com/backstage/backstage/blob/36c6cbac91157b2a430e531a50abf09bacd8af91/packages/backend-app-api/src/wiring/BackendInitializer.ts) 在 `start()` 之后拒绝 `add(feature)`；启动时验证 feature/registration，初始化 root service，按依赖图先初始化 modules 再初始化所属 plugin，并由生命周期服务通知 startup。示例 backend 也在同一进程内连续 `backend.add(...)` 后一次 `backend.start()`，见 [`packages/backend/src/index.ts`](https://github.com/backstage/backstage/blob/36c6cbac91157b2a430e531a50abf09bacd8af91/packages/backend/src/index.ts)。

这支持 YFP 的首期选择：**发布期静态装配、进程重启/发布后生效**，而非允许某个租户在共享进程中即时加载任意 npm 代码。它不提供 YFP 的租户 Module 启停、数据保留或外部副作用回滚协议。

### 5.2 extension point、module 与 service 的边界

固定文档 [New Backend System](https://github.com/backstage/backstage/blob/36c6cbac91157b2a430e531a50abf09bacd8af91/docs/plugins/new-backend-system.md) 与 initializer 共同表明：

- backend 是部署/装配单元；service 提供宿主共享能力；plugin 提供功能；extension point 是 plugin 明示暴露的扩展点；
- module 仅扩展一个目标 plugin，并经该 plugin 的 extension point 通信，且初始化早于该 plugin；
- initializer 实际禁止 module 依赖其他 plugin 的 extension point。

**可借鉴：**YFP 的跨 Module 关系应是小而显式的业务 Interface/受控 capability，不是任意 import 对方表或任意取得 service。**拒绝照搬：**YFP 不需要先演化成 Backstage 微服务/包命名体系，也不把业务不变量分散成 extension point 回调。

### 5.3 授权：集中决策不替代资源 owner 执行

[Backstage 权限概览的固定源码](https://github.com/backstage/backstage/blob/36c6cbac91157b2a430e531a50abf09bacd8af91/docs/permissions/overview.md) 明确分开：插件作者声明可受保护的资源及动作；集成者配置 policy；插件 backend 将请求交给 permission framework 获得 decision，**仍由插件负责响应/执行该 decision**。文档也明确默认 endpoint 并不自动受保护。

这与 YFP 的目标高度一致：

- Host 可管理身份、tenant、role grant 和通用 policy；
- Module 必须拥有资源语义、对象解析、数据过滤与 command 最终验证；
- UI 菜单、Agent system prompt、Tool schema、角色名或一个“capability=true”均不能替代 Module owner 的授权检查。

## 6. Pi：Package 是分发容器；Skill、Tool 和执行权限不能混为一谈

### 6.1 三层精确分工

| 层 | 固定主源证实的职责 | YFP 可借鉴 | 绝不能据此推导 |
| --- | --- | --- | --- |
| Package | [packages.md](https://github.com/earendil-works/pi/blob/d5b3de22d0e24a3e9c38a9410d3329b099717283/packages/coding-agent/docs/packages.md) 说明一个 package 可分发 extensions、skills、prompts、themes，并有 npm/git/local 来源、manifest 选择与 trust 后的 project load。 | 用一个已审核 Module 制品同时声明 Tool、Skill、迁移和 UI/资源贡献，且固定版本/来源。 | YFP 已具备 Pi package installer、project trust 或可以加载第三方 package。 |
| Extension / Tool | [extensions.md](https://github.com/earendil-works/pi/blob/d5b3de22d0e24a3e9c38a9410d3329b099717283/packages/coding-agent/docs/extensions.md) 定义 extension 为同进程可执行 TS 模块，可注册 Tool、command、handler、provider 等；[loader](https://github.com/earendil-works/pi/blob/d5b3de22d0e24a3e9c38a9410d3329b099717283/packages/coding-agent/src/core/extensions/loader.ts) 对 Tool/MCP 注册、加载失败 discard、reload 后旧 runtime stale 有实现。 | Tool 是可执行操作入口，必须有显式参数、实现及生命周期。 | Tool 名称、schema 校验或“已注册”本身就是资源授权。 |
| Skill | [skills.md](https://github.com/earendil-works/pi/blob/d5b3de22d0e24a3e9c38a9410d3329b099717283/packages/coding-agent/docs/skills.md) 定义 Skill 为按名称/描述发现、任务匹配才加载全文的指引与附属文件；它不创建新的 executable integration point。 | Skill 只表达行业流程、术语、限制和何时调用工具，且内容可按需加载。 | Skill 文本拥有业务实现、服务端权限、资源访问权，或可以批准/写入业务事实。 |

Pi 文档同时警告 extension 与项目 package 具有同进程操作系统权限，能看到 prompt、Tool call、文件、凭据和 session history；需信任来源。故即使未来 YFP 采用类似资源声明，也必须保留平台审核、最小权限、服务端 capability wrapper 和审计，不能在业务服务器中执行未审核行业脚本。

### 6.2 YFP 与 Pi 当前距离

YFP 当前的 `PiAgent` 工具集合由 `AgentService` 在每次 Run 构造，Tool 内执行前后 `assertLive` 并调用 Work/Report 等服务；模型运行中还周期性检查 Run 仍有效。见 [`packages/backend/src/agent.ts:564-718`](../packages/backend/src/agent.ts#L564-L718)。这比“按照 Skill 文本做事”可靠，但它尚未有 package loader。

因此主设计应保持：

1. **Skill**：版本化的行业指引/上下文，不直接写库、不授予权限；
2. **Tool**：由受审 Module 静态提供的后端 action wrapper，入参 schema 仅校验形状；
3. **业务命令**：Module owner 在服务端重新核验 tenant Module 状态、当前 actor/service identity、resource scope、版本与批准；
4. **Package/制品**：发布期审核和锁定，不开放给 tenant 自行把第三方代码装进共享 API/Worker 进程。

## 7. 横向比较与对 YFP 的取舍

| 关注点 | Frappe | NocoBase | Backstage | Pi | YFP 应采纳/拒绝 |
| --- | --- | --- | --- | --- | --- |
| 基础能力保护 | 禁止 disable `frappe`；依赖 App 必须先处理。 | preset 是加载分类；本次源码未见 `disable` 对 preset 的等价硬保护。 | root service/部署装配与 feature 有明确边界。 | 没有企业业务 host 概念。 | **采纳：**基础 host Module 可模块化组织但由平台保护，不暴露为 tenant 可关/可删；依赖图先校验。**拒绝：**照搬任一框架的保护字段。 |
| 新加载/启动 | active app 影响常规 Hook/页面发现。 | enabled plugin 加载 collection、AI、逻辑后 restart/reload。 | `add` 只在 start 前；启动按图装配。 | package/extension 从配置发现，受信任与 reload 影响。 | **采纳：**首期静态装配，平台统一制品版本；tenant enable 只激活已审能力。 |
| 停用 | 保留 schema/data；标准 DocType 权限和 scheduler 有专门 gate，但通用 RPC/job 非全局禁用。 | 状态更新 + app reload/restart；没有已证实的 in-flight drain。 | 无此类 tenant lifecycle。 | reload 使旧 extension runtime stale，不是业务补偿。 | **采纳：**停用是服务端执行协议而不是菜单隐藏。**拒绝：**宣称任一框架自动取消/回滚所有在途工作。 |
| 移除/数据 | remove-app 可删除 App owned schema/data，另有 dry-run/backup。 | remove 删除 metadata，条件性删包，未见通用业务数据删除。 | 部署装配不是业务数据生命周期。 | `remove` 管理资源包，不是业务数据生命周期。 | **采纳：**代码、启用、数据保留、销毁和历史可读分开；数据销毁必须显式审批。 |
| 权限范围 | disabled module 拒绝 + role/owner/user permission；直接 method 仍须业务防护。 | ACL action 能带 `own`/`filter`。 | 中央 decision + plugin owner enforcement。 | Tool/extension 可执行但无 YFP 业务授权模型。 | **采纳：**grant = action + resource scope，Module owner 最终执行；组织管理员不自动读业务正文。 |
| Agent 资源 | 非中心主题。 | `loadAI` 可发现 Tools、Skills、MCP、Employee。 | 不以 Agent 资源为重点。 | 清晰区分 package、extension/Tool、Skill。 | **采纳：**Module manifest 逐项声明；Skill ≠ Tool ≠授权。 |

## 8. 面向主设计的可落盘约束

以下是调研后的设计输入，不是当前已经实现的功能。

### 8.1 三个平面和受保护基础模块

1. **代码/部署平面：**Module 制品由平台审核、锁定版本、随 API/Worker 发布；不会由单个 tenant 在共享进程内安装任意 npm/TS 代码。Backstage 的启动装配与 Pi 的 package provenance 都支持“制品来源/版本可追溯”，不支持开放执行。
2. **tenant 启用平面：**一个 tenant 的 `ModuleActivation` 仅允许启用已装配的 Module；它不等于菜单可见、role grant、飞书 capability 或模型可用。基础 host Module 标记 protected：不可经普通 tenant disable/remove，且任何行业 Module 的依赖都不得使 host 反向可移除。
3. **单次执行平面：**Run/job/command 带 module id、activation/epoch、actor/service identity、资源引用和必要版本；业务写入前重新检查当前 activation 与 scope。冻结 prompt、模型或输入引用**不能冻结执行权**。

### 8.2 角色 scope 与持久数据 owner

- **Role grant 归 host：**它至少表达 `subject + role/capability + resource scope + effective period`；角色名不自动拥有全租户/全行业正文。当前 `memberships` 的 tenant、project、validUntil 与后代范围已证明项目范围应是授权数据而不是 UI 状态。
- **资源资格归 Module owner：**每个业务 Module 定义自己的 `ResourceRef { namespace/module, type, id }` 解析、集合过滤、单对象检查及写命令前置条件。公共 Collaboration 对一个引用先找到 owner，再由 owner 判断当前 actor 是否仍可读/写；不得把 URL、标题、Thread ID、Tool 选择或模型提示词当作资格。
- **持久业务数据归业务 Module：**业务事实、规则、迁移与数据保留/导出/销毁策略由 owner Module 负责；同一物理数据库不改变这一点。host 只拥有 tenant、identity、grant、activation、audit/operation coordination 等平台事实；公共 Module 只拥有其公共事实（如 Thread/附件/通知），不直接解释行业业务字段。
- **跨 Module 写入走 Interface：**不允许“同库所以直接 update 另一 Module 表”。但当前 Work + 容量的单事务不应为了形式上的插件事件而拆散；Interface 可以在同一事务中由明确 owner 协调。

### 8.3 停用/移除的最低行为约束

停用的第一个原子动作必须是关闭**新的业务准入**：拒绝新业务 command、新队列认领和新嵌套命令；每次执行临界写入前重验 Module activation/epoch。已开始的内部事务按其定义的锁与提交顺序完成或回滚；不跨网络持有长事务。

对外部系统：不假定能取消已发请求，不因撤权丢失已存在回执，也不得把核对回执变成新付款/新外部副作用；保存原 operation、幂等键、外部 ID、状态和可读核对结果。未知结果只能核对，不能换 key 盲目重发。

移除代码前须同时满足：无在途/未核对 operation、无启用 Module 的硬依赖、历史数据仍有可执行授权/渲染路径；否则只能 disabled。数据销毁是独立的、显式批准的破坏性操作，不能声称任意回滚。

## 9. 未被来源证明的保证（不得写入对外承诺）

| 不能承诺的说法 | 原因/证据边界 |
| --- | --- |
| “Frappe disable 会阻止所有 API 与所有后台 job。” | 其标准 DocType 权限和 scheduled jobs 有禁用检查，但 `get_attr` 只要求 App 已安装，通用 RPC/background job 没有同一全局 disabled gate。 |
| “NocoBase disable/restart 会 drain、取消或回滚全部在途工作。” | 源码证明状态更新与 `tryReloadOrRestart` 调用；未证明请求/worker drain、AI runtime 卸载、外部补偿或统一 rollback。 |
| “NocoBase remove 会删除该插件的一切业务数据。” | 直接可见的是 metadata 删除和条件性包目录删除，未见通用业务 schema/data 删除。 |
| “Frappe remove-app 的 backup/dry-run 可保证回滚外部副作用或任意恢复。” | 数据库删除路径、dry-run/backup 可见；在途与外部 side effect 的补偿协议不可见。 |
| “Backstage 的 central permission decision 自动保护所有 endpoint。” | 固定文档明确默认 endpoint 不自动受保护，plugin backend 仍负责执行 decision。 |
| “Pi 的 Tool/Skill/package 已经是 YFP 能力，或 Skill 可以授予权限。” | YFP 当前只使用 Pi Agent Core/Pi AI；Pi Coding Agent 的 loader、trust 和资源系统没有被导入。Skill 是指引层，extension 才是可执行层。 |
| “停用后已下载/已发送到外部的内容会被收回。” | 任何所查来源都没有此类端到端外部收回保证；YFP 也不应承诺。 |

## 10. 主设计需要明确回应的决策

1. **protected 清单和治理者：**哪些 host Module 永不可由 tenant 停用/删除；谁能升级其制品；行业 Module 怎样声明硬依赖。不能只在前端禁用按钮。
2. **Activation 的一致性模型：**需要定义 status/epoch、关闭新准入与 worker 认领的原子边界、已开始内部事务的提交规则，以及每种 operation 的回执/未知结果状态。
3. **ResourceRef 与 owner resolver：**namespace/type/id 的稳定性、历史渲染兼容、跨 Module 引用、集合与详情授权如何避免标题/引用泄露；公共 Collaboration 如何向 owner 复核资格。
4. **role scope 的最小契约：**组织管理员、Module 管理者、项目/行业业务角色和服务身份如何分开；是否存在 `own`、项目/团队/对象集合等 scope，而不是只加入 `module:enabled` 布尔值。
5. **删除与保留：**disabled、卸载制品、业务数据归档/导出、法定保留、销毁审批和历史只读的独立状态；未满足在途核对条件时必须拒绝代码移除。
6. **Agent contribution 边界：**Module 能声明哪些 Skill、Tool、MCP adapter；Tool 如何映射到受控业务 command；未审核的 package/Skill/脚本为何永不进入共享生产进程。

## 11. 来源索引

### Frappe / ERPNext

- [Frappe 固定提交](https://github.com/frappe/frappe/commit/6f01c085a2ca83ffe3fa5a8e1ba6fe598ca19a51)
- [`frappe/installer.py` — enable/disable/remove](https://github.com/frappe/frappe/blob/6f01c085a2ca83ffe3fa5a8e1ba6fe598ca19a51/frappe/installer.py)
- [`frappe/apps.py` — installed/disabled/active](https://github.com/frappe/frappe/blob/6f01c085a2ca83ffe3fa5a8e1ba6fe598ca19a51/frappe/apps.py)
- [`frappe/app_state.py` — disabled module/doctype](https://github.com/frappe/frappe/blob/6f01c085a2ca83ffe3fa5a8e1ba6fe598ca19a51/frappe/app_state.py)
- [`frappe/permissions.py` — disabled module permission denial](https://github.com/frappe/frappe/blob/6f01c085a2ca83ffe3fa5a8e1ba6fe598ca19a51/frappe/permissions.py)
- [`frappe/handler.py` + `frappe/utils/__init__.py` — RPC 与 `get_attr`](https://github.com/frappe/frappe/blob/6f01c085a2ca83ffe3fa5a8e1ba6fe598ca19a51/frappe/handler.py)
- [`frappe/utils/scheduler.py` + Scheduled Job Type](https://github.com/frappe/frappe/blob/6f01c085a2ca83ffe3fa5a8e1ba6fe598ca19a51/frappe/core/doctype/scheduled_job_type/scheduled_job_type.py)
- [`frappe/utils/background_jobs.py`](https://github.com/frappe/frappe/blob/6f01c085a2ca83ffe3fa5a8e1ba6fe598ca19a51/frappe/utils/background_jobs.py)
- [ERPNext 固定提交](https://github.com/frappe/erpnext/commit/3093887b00cd389509a527af9516db5368297f98) 与 [`modules.txt`](https://github.com/frappe/erpnext/blob/3093887b00cd389509a527af9516db5368297f98/erpnext/modules.txt)

### NocoBase

- [固定提交](https://github.com/nocobase/nocobase/tree/9d752bb60d8eca5883e4357eefbff46d56c941d1)
- [`plugin-manager.ts` — load/enable/disable/remove](https://github.com/nocobase/nocobase/blob/9d752bb60d8eca5883e4357eefbff46d56c941d1/packages/core/server/src/plugin-manager/plugin-manager.ts)
- [`plugin.ts` — `loadCollections` / `loadAI`](https://github.com/nocobase/nocobase/blob/9d752bb60d8eca5883e4357eefbff46d56c941d1/packages/core/server/src/plugin.ts)
- [`application.ts` — reload/restart](https://github.com/nocobase/nocobase/blob/9d752bb60d8eca5883e4357eefbff46d56c941d1/packages/core/server/src/application.ts)
- [`applicationPlugins` collection](https://github.com/nocobase/nocobase/blob/9d752bb60d8eca5883e4357eefbff46d56c941d1/packages/core/server/src/plugin-manager/options/collection.ts)
- [`RoleResourceActionModel` — `own`/`filter`](https://github.com/nocobase/nocobase/blob/9d752bb60d8eca5883e4357eefbff46d56c941d1/packages/plugins/@nocobase/plugin-acl/src/server/model/RoleResourceActionModel.ts)

### Backstage / Pi

- [`BackendInitializer`](https://github.com/backstage/backstage/blob/36c6cbac91157b2a430e531a50abf09bacd8af91/packages/backend-app-api/src/wiring/BackendInitializer.ts)
- [Backstage backend system/documentation](https://github.com/backstage/backstage/blob/36c6cbac91157b2a430e531a50abf09bacd8af91/docs/plugins/new-backend-system.md) 与 [permission overview](https://github.com/backstage/backstage/blob/36c6cbac91157b2a430e531a50abf09bacd8af91/docs/permissions/overview.md)
- [Pi packages](https://github.com/earendil-works/pi/blob/d5b3de22d0e24a3e9c38a9410d3329b099717283/packages/coding-agent/docs/packages.md)
- [Pi extensions](https://github.com/earendil-works/pi/blob/d5b3de22d0e24a3e9c38a9410d3329b099717283/packages/coding-agent/docs/extensions.md)、[extension loader](https://github.com/earendil-works/pi/blob/d5b3de22d0e24a3e9c38a9410d3329b099717283/packages/coding-agent/src/core/extensions/loader.ts)
- [Pi skills](https://github.com/earendil-works/pi/blob/d5b3de22d0e24a3e9c38a9410d3329b099717283/packages/coding-agent/docs/skills.md)
