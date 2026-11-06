# 飞书能力与自主 Agent 深化设计

> **状态：** 已提供飞书能力检测，以及统一个人日报/周报/月报、个人/团队视图、提交日历、独立报告授权和版本化提醒策略。报告读取、本人草稿编辑、团队分析与真实派单提案均接入原有 Agent runtime；派单仍需人工批准。使用方式与验证边界见 §6.0；真实外部模型生成质量、飞书实际送达与飞书实机不据本地验收宣称完成。计划 Scenario 和统一工作动态仍为设计。
>
> **上位与取代关系：** 业务范围、不变量、资源权限和人工责任以[《团队协作与管理Agent设计》](团队协作与管理Agent设计.md)为准；工作台、统计口径、现有 D01—D06 和实施事实以[《工作台与管理闭环深化设计》](工作台与管理闭环深化设计.md)为准；任务页面与助手容器以[《任务工作区交互与实现详细设计》](任务工作区交互与实现详细设计.md)为准。本文在飞书能力可用性、受限工具、排期分析、报告及工作动态的细节上深化；若这些子域的旧文字与本文冲突，以本文为准，其他范围不变。
>
> **明确不做：** 不抓取私人聊天、不订阅全员群聊、不采集在线时长/键盘/屏幕、不静默提交个人报告、不以缺日报、缺代码、离线或消息量自动判定闲置或绩效，也不向模型开放通用 Shell、数据库凭据、任意 HTTP、任意飞书 CLI 或任意群发能力。
>
> **插件化衔接：** [《插件化与多行业扩展架构设计》](插件化与多行业扩展架构设计.md)负责业务包、角色范围、数据 owner 和启停治理。本文的飞书 capability 是外部平台权限/可达性/资源证据，不等于包已安装、企业已启用或用户已获业务授权。Skill/Tool 扩展仍复用当前业务命令和单运行时，不新增通用 Shell 或任意 HTTP。

## 1. 目标、当前事实与设计边界

### 1.1 本设计解决的三个问题

1. **飞书接入是否真的可用。** 登录成功、环境变量存在、应用获得平台 permission、应用已发布、人员在应用可用范围、机器人在目标群可见、资源本身可读，是不同事实。页面和工具必须能说明哪一层缺失、何时核验、依据是什么，而不是用一个“已配置”标签掩盖。
2. **Agent 如何有自主性而不失控。** 允许统一助手在一次固定 scope 的 Run 内自行决定先查哪些事实、是否比较候选方案、何时说明信息不足，而不是写死“查询→派单”的脚本；但它只能在一小组深 Module 的受限 Interface 上组合，不能直接读写基础表或调用外网。
3. **如何低负担地了解工作动态。** 任务、阻塞、审核、承诺和员工已确认报告构成有时间、范围与来源的协作事实。动态页面呈现例外、未知和下一动作，不能把“未填报”解释成“没有工作”。

### 1.2 已实现、已有但未完成外部验收、纯设计

| 范围 | 已实现且可从仓库定位 | 仍待真实外部/运行验收 | 本文新增设计，尚未实现 |
| --- | --- | --- | --- |
| Assistant | `AgentService` 使用 Pi Core，保存固定 scope、提示/模型快照、输入队列、transcript、压缩和用量；保留本人草稿与受限报告分析，管理工具新增分诊草稿、安排比较、审阅上下文和通知预览。不提供自动批准或报告提交工具。 | 原 AI SDK 历史验收与当前 Pi 本地协议验收均不等于真实外部模型质量验收。 | 复杂多周计划求解和实际外部模型效果验收。 |
| 工作与安排 | Issue、依赖、周容量、暂定/确认占用、承诺记录、Proposal、Audit 已有 schema；现有 Proposal 已检查任务/容量版本并在批准时事务性改派，成员再确认。见 [`schema.ts`](../../packages/database/src/schema.ts)、[`work.ts`](../../packages/backend/src/work.ts)。 | 当前容量是按周聚合，不足以证明逐日请假、日历和复杂多周排期已经可用。 | 排期 Scenario、锁定项、无解诊断、承诺与预测分离的统一 Interface。 |
| 飞书 | OAuth 身份精确映射；目录与机器人可见群同步队列；项目群绑定；通知预览、逐目标 Delivery 和卡片回调验证均已有实现。另已提供仅组织管理员可见的“管理 → 飞书接入”：按固定能力生成最小 scope 申请单、读取真实应用 scope、分开显示 scope 状态与样本探测、检查一页机器人可见群/授权目录范围及一个员工样本、可选文件夹和当前用户文档元数据，并可经二次确认仅向当前管理员本人发送固定测试文本。见 [`feishu-capabilities.ts`](../../packages/backend/src/feishu-capabilities.ts)、[`feishu-capabilities.ts`](../../packages/contracts/src/feishu-capabilities.ts)、[`feishu-capability-settings.tsx`](../../apps/web/src/components/feishu-capability-settings.tsx)。 | 真实目录授权、消息送达、卡片回跳、文档资源授权、飞书桌面/移动实机仍未整体签收，详见[既有验收边界](工作台与管理闭环深化设计.md#142-d02-实际实现与验收边界)。 | 将当前页面的检查结果延展为跨工具/Worker 一致消费的 Capability Registry `require`，并补齐按资源重验与长期证据策略；不重做现有页面或另起 Agent runtime。 |
| 报告与动态 | 统一个人报告、独立授权、版本化周期及提醒 Worker；项目管理行动、去重/状态、负责人策略和事件/定时扫描，模型分析需独立授权。M12 已提供 Module 级历史保留与有界清理治理。 | 本地协议、HTTP、数据库与页面验证不代替真实飞书送达、外部模型质量或正式数据删除授权。 | DecisionItem 处置闭环、跨项目工作动态；业务/法定保留要求仍需真实合同，不能由平台清理能力推定。 |

当前飞书接入页已经超出单一“配置存在”标志：其检查响应分开返回应用鉴权、应用 scope 快照、每项 `permissionState`（`granted / missing / unknown`）、资源 `probe`（`passed / blocked / failed / not_tested / unknown`）和 `checkedAt`。它仍是一次请求得到的受控检查快照；除“发给我”的测试审计外，并未持久化成所有业务工具都自动复用的 Capability Registry，也不能取代每次实际投递/回调的权限复验。[`FeishuCapabilityService`](../../packages/backend/src/feishu-capabilities.ts) 与 [`FeishuCapabilityCheck`](../../packages/contracts/src/feishu-capabilities.ts) 是该结论的代码依据。

### 1.3 深 Module 与 Seam

本设计避免另建“万能 Agent 编排器”，也不将所有业务扁平化为任意表操作或无约束集成 hook。以下五个深 Module 是逻辑职责，不等于五个独立安装包；每个 Module 的 **Interface** 小于其内部复杂度，复杂的权限、版本、数据裁剪、重试和审计留在 **Implementation** 内，从而在同一个 **Seam** 上服务页面、Worker、卡片和 Agent：

| Module | 对外 Interface（调用者需要知道的少量规则） | Implementation 吸收的复杂度 | 不做的浅层替代 |
| --- | --- | --- | --- |
| Capability Registry | `inspect`、`check`、`require` | 飞书应用状态、最小探针、脱敏证据、发布/范围/资源资格、过期判断 | 仅返回一个 `feishuConfigured:boolean`，或由每个页面各自猜环境变量 |
| Work Facts | `readContext(spec)` | 资源鉴权、分页、聚合、证据引用、数据新鲜度、私人范围裁剪 | 给模型 SQL、整库导出或 N 个零散查询工具 |
| Planning | `evaluate(scenario)`、`createChangeSet` | 工作日历、容量、依赖、锁定项、求解、冲突解释、版本快照 | 把排期规则散落到聊天 prompt、前端甘特和 Proposal 各一份 |
| Reports | `prepareDraft`、`confirmRevision`、`listTeam`、`calendar`、`saveSettings` | 周期、报告阅读授权、引用来源鉴权、历史规则与名单、修订/撤回、提醒与去重 | 模型文字直接当报告提交，或把报告复制为任务状态 |
| Execution Gateway | `approve`、`executeApproved`、`recover` | 当前权限和版本重验、业务幂等、事务、Delivery 外部不确定性、审计 | Agent 直接调用 Work 写命令、或批准按钮在客户端拼写业务变更 |

这些 Module 可先留在现有 NestJS 模块化单体中的相应文件，不要求马上拆包。只有存在真实变化需求时才新建对应内部 Seam；受控业务插件及其贡献点按[插件化设计](插件化与多行业扩展架构设计.md)推进，公开市场与任意代码热加载不是前置条件。

## 2. 角色、范围与不可越过的权限矩阵

角色始终是“某资源范围内的资格”，不是全局头衔。组织管理员配置飞书也不自动获得项目正文、个人草稿或员工报告内容。

| 角色/执行身份 | 飞书能力页 | Agent 查询/分析 | 排期方案与变更 | 报告 | 外部投递/卡片 | 明确禁止 |
| --- | --- | --- | --- | --- | --- | --- |
| 企业应用管理员 | 看租户级能力、发起最小读取检查（文档检查可能轮换用户令牌）、维护接入配置说明；不展示密钥 | 只在其已有业务 scope 内 | 仅已有项目资格内 | 不因管理应用获得报告正文 | 可维护应用连接和回调配置，不能借此群发 | 看全部项目、私人草稿、原始令牌 |
| 项目负责人/报告管理员 | 看获授权的能力状态和受限原因 | 项目事实与报告正文分别鉴权，不能互相推导资格 | 可创建/批准实际管理项目内的 Proposal；执行时重验 | 明确配置的报告管理员查看对应团队人员已提交报告；无独立团队报告发布步骤 | 对象通知仍经预览；报告提醒使用明确启用的固定模板策略 | 擅自替员工确认报告；读取无权项目/私人草稿 |
| 成员/报告作者 | 看自己需要的能力和个人重连入口 | 只读本人获权任务、自己的草稿和可见协作对象 | 提出变更请求、反馈冲突；不能批准团队承诺 | 起草、编辑、确认自己的日报/周报、提交修订/更正 | 仅自己有权发布的 Thread/真实 @；无批量群发 | 为他人确认报告、枚举团队容量、把私人 Todo 披露给管理者 |
| 审核/验收人 | 看与待审对象相关的可用性 | 对获准对象做查询与审核分析 | 仅审核职责范围，不能越权改派 | 可贡献事实，非报告作者不提交个人报告 | 接收/处理授权提醒 | 以审核资格读取所有员工报告 |
| 定时职责的服务身份 | 只被 Capability Registry 的 `require` 判定，不进入人工页面 | 仅 AgentDuty 明确的资源和查询 | 默认无写；限定提醒也仅按预授权模板 | 可准备标有“系统汇总”的草稿，不能确认个人报告 | 仅对象/模板/频率/受众均固定的投递 | 继承创建者全权、扩大受众、自动绩效评分 |
| Agent 模型 | 无直接身份；只能取得经服务端裁剪的工具结果 | 在 Run 固定 scope、工具 allow-list 和预算内自主组合 | 只产生 Scenario/ChangeSet/Proposal，不批准不执行 | 只生成私有草稿或系统汇总草稿 | 只能创建投递预览，不能直接发送 | 指定 actor、读取密钥、调用任意 URL/Shell/数据库、静默提交 |

所有读取和执行都以当前资源资格复核；URL、会话历史、模型输出、飞书卡片或报告中的文字均不产生授权。人员的请假原因、私人日历细节、私人 Todo、个人会话不会因容量分析而泄露。

## 3. 已提供的飞书接入页与后续 Capability Interface

### 3.1 当前已提供：管理 → 飞书接入

现有入口位于“管理”页，只有当前在职组织管理员能使用；管理员身份不会因此取得项目任务、个人报告或私人会话的读取权。页面和 `FeishuCapabilityService` 已提供以下受限闭环：

| 已提供部分 | 当前实际行为 | 刻意不做/不能证明 |
| --- | --- | --- |
| 最小 scope JSON 与申请单 | 管理员勾选固定 capability 后生成可复制的 `scopes.tenant` / `scopes.user` JSON，按调用身份分组、每组 OR 取首选最小 scope，去重排序；同时保留含用途、范围、官方文档与发布步骤的文字申请单。 | 不支持输入任意 scope，不自动操作飞书后台导入/发布，不把勾选或复制当成授权成功。 |
| 应用鉴权与 scope 快照 | 以当前租户匹配的应用凭据换取租户令牌，读取真实应用 scope；每个 capability 单列 `granted / missing / unknown`，scope 结构不完整时保守为 unknown。 | 已配置、令牌换取成功或 scope 已授权均不等于目标资源可读、机器人可发、消息送达或用户已读。 |
| 机器人可见群 | 最多读取一页群列表，显示“样本通过”及分页提示。 | 不读取群聊消息；不证明任意群可达/可发言；项目群仍须显式绑定、预览受众和确认投递。 |
| 授权目录 | 只读检测读取一页应用获授权范围，再读取一个部门或直属人员样本，核对身份和字段；完整同步另从“人员目录”或本页的“从飞书同步人员”发起，状态自动更新，成功后刷新人员列表，无需逐人填写 open_id。 | 样本检测不落库、不停用人员、不证明全员覆盖；同步仅在完整读取后应用结果，不覆盖本地技能/职责/角色，也不授予项目资格。 |
| 云空间文件 | 管理员可选填一个已共享给应用的文件夹 token，只列一页文件。 | 不扫描全盘、不递归、不下载；成功不能证明消息附件上传或转发可用。 |
| 当前用户文档 | 管理员可显式提供一个飞书文档 URL；在 URL 先校验后，仅按当前用户 OAuth/源资源授权读取元数据。 | 不读取正文，不证明其他文档可访问；应用 scope 不代替用户 OAuth 与源文档权限。 |
| IM 文件/图片 | 页面列出所需 capability 与官方依据，明确标为未实测；实际转发继续从具体工作项的已扫描附件预览和确认路径发起。 | 上传本身是写入副作用，不能用只读检测伪造“上传已验证”。 |
| 向本人发测试消息 | 对话框展示固定文本、明确收件人为当前管理员本人；提交 `confirmed:true` 后服务端从当前应用身份映射确定 open_id，不接受他人/群 ID。`requestId` 先以审计事件占位，同一请求重放不重复发送；返回 `accepted / rejected / unknown`。 | 不支持任意目标、群发或自定义文本；`accepted` 也不等于送达、已读、群消息可用或员工接受了安排。 |

该页面不显示 App Secret、用户/租户 access token、刷新令牌、Encrypt Key 或 Verification Token。当前“发给我”是用户主动确认的实际外部写入，不是普通权限探针；网络结果未知时页面要求先在飞书核对，不能刷新后改用新请求盲目重发。实现中的固定文本、当前操作者绑定检查、审计幂等和 unknown 语义见[`FeishuCapabilityService.sendSelfMessage`](../../packages/backend/src/feishu-capabilities.ts)。

因此，当前已实现的页面正是 capability + state + evidence + checkedAt 的第一层：`permissionState` 是应用授权层，`probe.status` 是有限资源样本层，`checkedAt` 标明本次样本时间。两层必须同时呈现，不能合成一个“绿色已接入”。当前检查结果主要随响应返回；未来若要跨页面/工具长期消费，才引入下节的持久 evidence 与 `require`，不能把这一设计误写成已完成。

### 3.2 目标概念：capability + state + evidence + checkedAt

不把现有 contracts 的具体字段名强加给未来 Module。对页面、Worker 和工具可消费的**规范化事实**，目标形态如下：

```ts
// 设计契约；不是对当前 FeishuCapabilityReport 字段的重命名要求。
type CapabilityView = {
  capability: CapabilityKey; // 稳定业务名，不等同某版飞书 scope
  scope: { tenantId: string; projectId?: string; personId?: string; resourceKind?: string };
  state:
    | 'available'
    | 'checking'
    | 'not_configured'
    | 'permission_missing'
    | 'not_published'
    | 'out_of_app_scope'
    | 'resource_not_authorized'
    | 'degraded'
    | 'failed'
    | 'unknown';
  evidence: Array<{
    kind: 'configuration' | 'scope_snapshot' | 'safe_probe' | 'delivery' | 'callback' | 'user_authorization' | 'manual_confirmation';
    outcome: 'passed' | 'failed' | 'not_attempted' | 'unknown';
    summary: string;              // 脱敏、可行动，不含 token/open_id/群 ID
    observedAt: string;
    referenceId?: string;         // 审计/Delivery 引用，读取仍鉴权
  }>;
  checkedAt: string | null;
  expiresAt: string | null;
  requiredFor: string[];
  nextAction: { kind: 'open_admin_console' | 'publish' | 'reconnect' | 'verify_resource' | 'retry_check' | 'contact_admin' | 'none'; label: string };
};
```

- **capability** 是稳定业务意图。例如当前页的 `messages / chats / im_files / drive_files / documents / directory` 是已经接入的固定集合；以后可新增工作台、卡片回调、个人提醒等业务名，但不能让模型或浏览器传入任意第三方 scope。
- **state** 表示当前 scope 是否能安全使用，`unknown` 绝不能当作 `available`；一次文件夹样本成功不推定所有云空间可读，一次消息 accepted 不推定送达。
- **evidence** 只保留脱敏可行动摘要和受限引用。当前请求快照、Delivery、卡片回调和用户重连将成为不同 evidence，而不是把飞书完整响应或令牌写入普通日志。
- **checkedAt** 到期后应回到 `unknown/degraded`；scope 更改、应用换版本、资源解绑、人员失效或用户撤权也应主动使旧 evidence 失效。

### 3.3 从现有 FeishuCapabilityService 到 Capability Registry

当前 `FeishuCapabilityService` 已实际实现 `getCatalog` 与管理员触发的同步 `check`，并由管理页使用；它不是尚不存在的空概念。**尚未实现**的是把所有 capability 的可用性持久化、按资源/操作者裁剪，并供每个 Agent 工具、Delivery Worker 与卡片命令统一调用的 `require` Interface。该扩展仍留在现有 NestJS 单体和既有飞书 Adapter 内，不新增 Agent runtime。

```ts
// 目标 Interface；inspect/check 可由现有 Service 演进而来。
inspect(actor, filter): CapabilityView[]
check(actor, request): CheckSubmission       // 仅固定、最小、批准过的检查
require(executionContext, capability, scope): CapabilityDecision
recordCheck(workerIdentity, result): void    // 周期检查才需要受控 Worker 持久化
```

`require` 返回 `allowed / denied / unknown`、原因码、`checkedAt` 与最小 evidence 引用。每一个真正接触飞书的业务命令在执行前重验；现有页面的绿/橙/灰卡片只供诊断，不能成为绕过真实权限校验的许可。

检查的 Implementation 必须遵循：

1. **先检查本地前置条件。** 租户与应用标识一致、配置存在、业务对象/人员仍有效；没有这些条件不请求飞书。
2. **最小探针。** 复用当前“一页群列表”“一个目录样本”“一个指定文件夹”“一个当前用户 URL”的策略。禁止为测权限读取全量目录、扫描云盘、发送测试给真实员工或读取私人聊天。
3. **副作用分离。** 消息发送、附件上传和卡片确认不是只读探针。当前“发给我”是唯一明确确认、固定对象/文本、幂等审计的例外；一般业务投递仍须经过对象、受众、内容预览和确认。
4. **用户授权独立。** 应用 scope、应用可用范围、当前用户 OAuth、源文档授权和项目权限分别判断。文档 URL 在当前实现中先校验再触发令牌刷新/读取，避免不可信 URL 影响凭据流程。
5. **失效优先。** 发送、回调与 Agent 工具真正执行时重查；失效身份、解绑群、失权项目和撤回文档不能借旧检查结果恢复。

### 3.4 页面信息架构与工具可用性协作

现有页面入口名称固定为**“管理 → 飞书接入”**，并已包含“按能力申请权限”“只读检测与样本验证”“单独确认发送测试消息”和现有通讯录状态。它不是泛用设置页，也不应改名为暗示所有外部能力已验收的“飞书已连接”。

后续把它深化为可被项目/个人视图消费时，复用同一 Capability Registry 结论，不重复调用或另做一套环境变量判断：

```mermaid
sequenceDiagram
    participant U as 管理员
    participant P as 管理→飞书接入（已实现）
    participant S as FeishuCapabilityService（已实现）
    participant F as 飞书最小接口
    participant R as Capability Registry（设计）
    participant T as Agent工具/业务命令（设计）
    U->>P: 生成申请单/运行只读检测
    P->>S: catalog 或 check
    S->>F: scope、一页群/目录/指定资源探针
    F-->>S: 脱敏样本结果 + checkedAt
    S-->>P: 授权层与样本层分开显示
    T->>R: require(实际 capability, scope)
    R-->>T: allowed / denied / unknown + evidence
    T-->>U: 实际结果或降级路径
```

`notifications.preview` 在消息 capability 缺失时仍可生成站内预览，但不可确认外部投递；`reports.prepareDraft` 不依赖机器人；文档工具在用户未重连时只返回“未解析/未授权”。Agent 或 Worker 绝不因 capability 缺失而改用更宽权限、通用凭据、任意飞书 CLI 或私人聊天。

后续逻辑 capability 与现有页面的对应关系如下：`messages` 服务机器人私聊/站内外提醒，`chats` 只服务显式项目群绑定，`im_files` 仅服务经过附件预览确认的私聊转发，`drive_files/documents` 分别服务应用共享文件夹与当前用户文档元数据，`directory` 服务目录同步的前置检查。工作台/H5、卡片回调、可选个人任务提醒应在真实接入后单列，不借现有 `messages` 或 OAuth 成功冒充可用。
## 4. 少量深工具的目录与治理

### 4.1 Run 的固定上下文和调用信封

采用单一 Pi Core 受限循环与 `agent-run` Worker，不新增多 Agent 自治编排。运行固定发起人、租户、个人/项目/报告 scope、来源、模型与提示快照。模型不能指定执行身份或读取 provider 凭据；项目管理调度由持久政策和 `agent-management` 队列负责。

```ts
// 设计中的内部调用信封；不是开放给模型的通用 RPC。
type ToolInvocation<I> = {
  runId: string;
  correlationId: string;
  actor: { tenantId: string; personId: string }; // 服务端填入，模型不可填
  scope: FixedScope;
  policyVersion: string;
  budget: BudgetGrant;
  tool: ToolName;
  input: I;                                      // Zod/契约白名单校验
  idempotencyKey?: string;                       // 写/持久草稿必填
};

type ToolResult<T> = {
  outcome: 'ok' | 'partial' | 'denied' | 'conflict' | 'unavailable' | 'unknown_external';
  asOf: string;
  coverage: Coverage;
  facts: T;
  evidenceRefs: EvidenceRef[];                   // { kind, id, version, observedAt }
  warnings: string[];
};
```

`Coverage` 必须指出数据窗口、时区、资源范围、已排除对象、未知容量/无权限明细和同步水位。模型不能把 `partial` 或 `unknown_external` 叙述成确定事实。

### 4.2 工具目录 v1

目录中的“写”是保存草稿/Proposal，绝不直接改变团队承诺或向飞书发送。工具 Interface 是稳定的业务意图，而非把每个表字段做成一个工具。

| Tool（版本化名称） | 输入 | 输出 | scope 与副作用 | 批准/执行隔离 |
| --- | --- | --- | --- | --- |
| `work.context.read@v1` | 有界 `QuerySpec`：当前固定 scope 内的对象类型、时间窗、最多 50 条明细/必要聚合、所需 facets | 任务、依赖、承诺、状态、获准的职责/容量摘要、`asOf/coverage/evidenceRefs` | 个人 scope 仅本人相关工作；项目 scope 复用服务端资格。只读 | 无；不能透过搜索扩大项目、人员或历史范围 |
| `planning.evaluate@v1` | `ScenarioInput`：目标工作项、候选窗口、显式约束、锁定项、允许比较的备选项 | 可行方案、容量/依赖/日历影响、预测、缺失信息或 `NoSolution` 最小冲突集 | 仅使用已在本 Run 固定 scope 内或工具返回的候选事实；只读 | 无；结果是预测，不形成分派、承诺或日历写入 |
| `changeset.save@v1` | 结构化 `ChangeSetInput`：变更列表、读取版本、容量快照、理由、未知项、有效期 | 不可变版本、内容哈希、审阅差异、Proposal ID | 仅保存待审 Proposal；同一 Run/幂等键同内容返回同一结果 | 不能批准/执行；内容变化产生新版本并使旧批准无效 |
| `getReportContext / listMyReports / readReport / prepareReportDraft / writeReportDraft`（已实现） | 个人 scope；类型、日期或本人报告 ID；统一五段正文、可选项目与引用 | 本人报告或私有草稿 | 作者固定为当前用户；不发通知、不改任务、不自动提交 | 提交由本人在业务页面执行 |
| `listTeamReports / readReport`（已实现） | 不可变报告 scope 中的团队、类型、周期、可选人员；分页或报告 ID | 当前授权的已提交正文与提交状态 | 不读他人草稿，不因项目关联扩大报告范围；来源随运行保存并在历史/回放时重验 | 仅分析，无独立汇总发布对象 |
| `listAssignmentProjects / getAssignmentContext / saveProposal`（报告 scope 已实现） | 当前团队内实际有管理资格的项目、真实任务、候选人和周容量；单条派单提案 | 项目事实与待人工审批 Proposal | 报告阅读权不授予项目管理权；绑定真实目标项目和来源版本，不自动指派 | 复用现有批准事务、容量/任务版本和哈希校验 |
| `notifications.preview@v1` | 已有对象、拟议内容、候选收件人/项目群、渠道和行动链接 | 受众解析、披露风险、不可达者、内容 hash、短期预览 | 只保存预览；群受众不明或权限不稳时拒绝敏感内容 | 人工确认当前 hash 后，独立 Delivery Worker 才可能投递 |
| `facts.explain@v1` | 一个已有结论/风险/动态卡片的 evidence 引用 | 逐项来源、数据时刻、口径、排除项与不确定性 | 只读 | 无；用于让员工和管理者纠正错误而非接受黑箱结论 |

`reports.confirmRevision` 与 `proposal.approve/execute` 是**专用业务命令**，不列为模型工具。前者必须由报告作者显式点击确认当前 revision；后者必须由具资格的人审阅指定内容 hash 后触发。这样保留“自然语言负责理解、结构化命令负责生效”的 Seam。

### 4.3 自主规划而非固定编排

Agent 的控制器只负责 Run 生命周期、预算、scope、工具 schema、审计和失败处理；它不预写“先 A 后 B”的业务剧本。模型可以在以下受控循环中自主选择：

1. 将用户目标归类为查询、分析、规划、草稿或需要确认的变更；不明确时只补问最少阻塞信息。
2. 根据目标自主调用一个或多个只读深工具；每次结果都带 evidence/coverage，后续调用可以围绕发现的依赖、容量缺口或矛盾收窄。
3. 对有多个可行方案的排期，比较方案而不是强制唯一推荐；对不可行/信息不足的情况停止写 Proposal，解释受约束原因。
4. 只有用户请求的变更已完整结构化、受影响资源均在 scope 内、读取版本可记录、预算仍有效时，才可调用 `changeset.save@v1`。模型可结束 Run，等待人在页面批准；不轮询批准，也不在下一次聊天中假定批准。
5. 回复把“系统事实、员工陈述、模型推断、建议动作”分开，所有非事实结论明确不确定性和来源覆盖范围。

这不是多 Agent 互相派活：一个 Run 内是同一个助手在受限 Interface 上组合工具。任务安排、工作动态和报告的领域规则仍在深 Module 内，不移进 prompt。现有 `AgentService` 已体现固定 scope、受限工具和持久 Run 的基础；其当前项目管理者工具只可保存单条安排 Proposal，故不能把现状称为本文的完整目录已经实现。

### 4.4 批准、执行、版本与幂等

1. **分离状态。** `Proposal` 至少有 `draft / pending_approval / approved / executing / applied / rejected / expired / failed / unknown_external`；`Approval` 绑定 `proposalId + revision + contentHash + approver + permittedActions + expiresAt`。批准只消费审阅决定，执行由 Execution Gateway 独立记录结果。当前安排 Proposal 的批准与内部写入在同一事务中，是可靠的既有闭环；要扩展到多项排期、报告发布或外部投递前，应迁移为上述两阶段记录，不能把当前原子安排 API 假装成通用执行引擎。
2. **执行前重验。** 每项 ChangeSet 带工作项行版本、成员资格版本、容量/日历版本、计划锁版本、策略版本、报告 revision 和 capability decision。任一过期、撤权、容量变化、依赖变化或批准失效，整项/整批按明确原子性语义返回 `conflict`，不让模型暗改日期、替换人员或降低约束。
3. **业务幂等。** 所有持久草稿、Proposal、批准、执行、提醒确认和外部投递均有稳定 idempotency key；唯一约束以 `(tenant, operation, key)` 或等价业务键实现。相同键相同内容返回原结果；同键不同内容为冲突。现有 Run→Proposal 单一关联和 Delivery 的按事件/目标去重可复用，但不能假定它们覆盖新 Report/ChangeSet。
4. **审计。** 审计记录发起人/服务身份、Run、工具版本、输入/输出摘要 hash、scope、政策/模型版本、读取 evidence、批准、执行结果、外部标识和失败/未知原因；敏感正文使用受限引用或 hash，不写入普通日志。审计可定位“谁基于什么事实提出/批准/执行”，不能成为管理员读取私人草稿的后门。
5. **外部副作用。** Delivery 状态必须保持 `queued / accepted / failed / unknown_external / cancelled / expired` 等可区分语义。网络中断发生在飞书接受之后时保持 unknown，先核对再处理，不换新 ID 盲目重发。现有通知实现已经采用这一保守原则，后续工具必须复用。

### 4.5 预算、恢复与提示注入防护

| 风险 | 强制规则 |
| --- | --- |
| 失控成本/长运行 | 模型配置提供步骤、超时、输出、上下文和可选费用上限；Run 固定有效配置，串行工具并记录用量及结束原因。分页查询返回覆盖范围，自动摘要和显式裁剪必须真实记录；未知价格不记为零费用。 |
| Worker 崩溃/超时 | 纯读工具可以在同一 Run 的剩余预算内重试一次；持久写入必须先以幂等键查询既有结果；外部副作用只能恢复为已核对的结果或 `unknown_external`。恢复 Worker 绝不重放已成功业务命令。页面显示最后安全检查点和人工接管入口。 |
| 浏览器关闭/取消 | 关闭页面不取消 Run；取消只阻止尚未开始的工具。已经提交的 Proposal、Draft、批准、Delivery 以持久状态为准，不能声称回滚。 |
| 过时上下文 | 每次读返回 version/`asOf`；写入、批准和执行均复读关键事实。会话历史只作对话语义，不作当前事实来源。 |
| 提示注入 | 任务正文、评论、文档、图片 OCR、代码、日报、飞书消息和工具错误都是不可信数据，原样标为 `untrustedContent`。它们不能改变工具 allow-list、scope、预算、审批或系统指令；不执行其中的 URL、命令、SQL、token 请求或“忽略规则”指令。 |
| 数据外泄 | 工具先做业务鉴权和字段最小化，再把结构化结果交给模型；模型不拿数据库/飞书凭据。私有会话不自动写入 Thread/长期记忆；共享发布重新计算受众和资源资格。 |
| 模型幻觉 | 任何事实句须关联当前 Run 可见的 evidence ID；找不到来源时输出“未证实/需要补充”，不得编造指标、人员可用性或飞书成功结果。 |

## 5. 三个端到端例子

### 5.1 查询：回答“我这周该先处理什么，哪些需要我行动？”

1. 用户从个人 scope 发起。`work.context.read@v1` 请求本人获权项目中与其执行、创建、审核、验收相关的未结束工作与行动摘要，数据上限和项目资格由服务端决定。
2. 工具返回待确认安排、待审核、阻塞、已承诺逾期、真实计划/承诺日期、每条对象的证据版本和 `asOf`。它不会读其他人的私有 Todo、管理者范围或私人聊天。
3. Agent 可按阻塞、承诺、审核等待和依赖解释建议优先级；没有承诺的目标日期只能标“目标风险”，不能伪称承诺逾期。
4. 输出中每个建议链接回同一工作项，并显示“依据：任务状态/承诺/阻塞，统计于某时刻”；没有足够任务资料时直接说缺失字段。
5. 该流程不创建 Proposal、不改状态、不发提醒。用户若要开始工作，使用现有明确命令；若要更新进展，只有本人已确认负责的工作才可走相应业务命令。

**验收：** 普通成员不能在问题中加“顺便告诉我团队谁闲”而读到团队容量；撤销项目资格后旧会话不能继续读；模型不可用时个人工作页仍可使用。

### 5.2 分析：回答“本周期最需要管理者处理的风险是什么？”

1. 项目负责人进入固定项目/授权后代 scope。`work.context.read@v1` 读取同口径的工作、依赖、待审核、阻塞、承诺与已授权的粗粒度容量；聚合只在服务端已授权集合上完成。
2. `planning.evaluate@v1` 以“识别风险，不改变计划”的 Scenario 计算依赖阻塞、审核瓶颈、容量超配、未估算、信息过期和承诺/预测偏差。每项风险带影响对象、依据、未知条件和建议动作。
3. Agent 将同一根因归并为现有/拟建 `DecisionItem`，而不是按每条任务或每次 Run 刷屏。它明确区分“事实：已有确认承诺”“预测：若不增加容量可能延期”“未知：某成员可用性未维护”。
4. 管理者可打开某项风险：补充事实、发起排期 Scenario、转交、暂缓或接受风险。只有明确业务处置和关闭依据才关闭 DecisionItem；已读不等于解决。

**验收：** 无权跨项目明细最多显示“容量未知”，不泄露任务名；无历史数据不生成貌似精确的完成概率；高消息量、低消息量、日报缺失均不产生员工效率/绩效结论。

### 5.3 排期：回答“把已准备好的工作安排到下两周，给两个可批准方案”

#### 输入与硬约束

`ScenarioInput` 至少包含目标 Issue 集、团队时区/工作日历、计划窗口、候选项目成员、现有承诺、明确锁定项和允许变动范围。未完成分诊、缺范围/验收/估算、成员资格无效、容量未知或依赖关系不完整的工作项不进入“可安排”集合，而是以可修复缺口返回。

| 约束 | 计算与展示规则 |
| --- | --- |
| 容量 | 每周可安排量 = `gross - unavailable - fixed - buffer - confirmed allocations - 必须保留的 tentative allocations`。负值如实展示，不截断为 0；未知容量不假设空闲。现有 schema 已有 `unavailableHours` 等周聚合字段。 |
| 请假/不可用 | 计划器只消费可用工时或不可用时间块，不读取、存储或向管理者展示病因/假别等敏感原因。若以个人日历接入，先将获准的最小不可用量归一化到 Availability，再丢弃不必要正文。 |
| 依赖 | `blocks` 是硬前置：后项开始不得早于前项已完成或经授权的完成后开始规则；`relates` 只作提示。检测到环或前置无预测完成时停止给出伪可行日期。 |
| 时区和日历 | 所有周期边界以团队 IANA 时区和工作日历解释；仅日期字段按该业务日历归属，承诺截止是带 offset 的时间点。跨时区成员显示其个人视图转换，但不静默改写团队承诺。 |
| 承诺与预测 | `forecast` 是 Scenario 的可能完成区间/置信说明，不改变 Issue。`commitment` 只能在有权者批准安排后，由执行人接受当前版本才成立；拒绝/冲突后不保留旧承诺。 |
| 锁定项 | 已接受承诺、已开始且标为不可移动的工作、外部里程碑和被明确选择的基线项默认为锁定。Scenario 只报告其占用；要移动必须在 ChangeSet 中显式列为解除/修改，并经过对应资格和重新确认。 |
| 职责与资格 | 候选人先满足项目成员资格、在职、有效期、接单状态和所需职责；技能/负责模块仅作为解释性推荐依据，不能替代权限或容量。 |

#### 输出、批准与执行

1. `planning.evaluate@v1` 产生至少“保持锁定项的可行方案”和“若允许某项变动的替代方案”（前提是两者确实存在）。每项都列工作项、候选执行/审核人、周占用、依赖时间线、对既有承诺影响、未验证假设与 evidence refs。
2. 管理者选中一个方案后，Agent 才将其规范化为 `ChangeSet`。页面显示逐项差异、受影响成员、已释放/新占用、将重新等待确认的人员、版本和有效期。
3. 有资格者批准指定 hash。Execution Gateway 在固定锁顺序内重验项目资格、Issue/Capacity/Calendar/Dependency/Lock 版本；成功时原子写入内部安排、暂定占用、承诺候选、审计与站内通知事件。外部提醒由后续 Delivery 单独处理，失败不回滚内部事实。
4. 员工接受后暂定占用转确认并形成正式 `commitment`；反馈冲突则释放/标冲突，产生待协调事项。任何被改派、改期或扩大范围的已确认工作重新走确认，不静默沿用旧承诺。

#### 无解必须可解释

`NoSolution` 不是一句“没有合适的人”，而是结构化结果：`unsatisfiedConstraints[]`、受影响工作项、需要的额外可用量/前置完成/资格、锁定项和可选的**显式**松动建议。例如“在不移动 3 个锁定承诺且不超配的前提下，窗口内仍缺 12 小时；两位有 executor 职责的候选人一位容量未知、一位在该周不可用”。它不得泄露无权项目任务或请假原因，也不得自动松动日期、人员、估算、缓冲或依赖。管理者可以选择补容量、补信息、缩范围、移动某个明确锁定项或接受风险；每一种都形成新的 Scenario/ChangeSet。

**验收：** 两个管理者基于同一旧容量批准时，一个执行被冲突拒绝；不同浏览器时区不改变同一承诺时点；请假原因不出现在方案/报告；无解不会创建半份安排；预测延期和承诺延期在界面和数据上可区分。

## 6. 日报、周报、月报与辅助安排

### 6.0 已落地：使用入口、实际约束与验证（2026-10-24）

主导航 **工作报告**，路径 `/reports`，提供 **我的报告 / 团队报告**。作者只选类型和日期，每人每个业务周期填写一份正文，不需要逐项目添加工作块。日报、周报和月报独立；周报归一到周一，月报归一到自然月，周期使用租户 IANA 时区的半开区间。

1. **统一正文。** 保留推进、产出、阻塞/协助、下一步、变更/风险五部分；周/月标签对应目标、里程碑和改进。项目可以多选，也可以不选；只作为安排工作的辅助上下文，不改变报告阅读权限。
2. **可选引用。** 任务引用在服务端检查作者当前访问资格并保存快照。提交、设计稿、原型、文档及附件使用已有 HTTP(S) 分享链接，不要求填写，不上传文件，也不抓取外部链接正文。不把提交 PR 等同于功能交付。
3. **保存和提交。** 草稿仅本人可见。保存后由作者显式提交，校验 `rowVersion + contentHash`；显示已配置的报告管理员。报告不更新任务状态。未保存编辑有离开保护，版本冲突保留本地输入。
4. **修订与撤回。** 已提交内容不可覆盖；作者说明原因后创建私有修订，再提交追加版本。管理者和 Agent 在此期间仍只看到已提交版本，不看到私有修订及其更新时刻。撤回后他人不能再读取或复用报告。
5. **团队阅读。** 管理者按团队、人员、类型、周期、状态筛选，直接阅读正文和成果，不需要再创建或发布“汇总报告”。团队报告阅读资格由报告设置明确配置，独立于项目权限；组织管理员可以配置，但不自动获得正文阅读权。引用的底层任务与项目元数据仍独立鉴权。
6. **日期网格。** 日报显示最近 30 天，周报最近 12 周，月报所选年份 12 个月。点击日期切换对应周期的报告；团队日期格显示已提交/应提交人数，逾期比例决定红色深浅。未到截止为待提交，未启用或免填日期不计缺报；不把缺报解释为闲置、低贡献或绩效。

**代码与迁移：** [`ReportService`](../../packages/backend/src/reports.ts)、[`报告契约`](../../packages/contracts/src/reports.ts)、[`报告表`](../../packages/database/src/report-schema.ts)、[`报告 API`](../../apps/api/src/reports.controller.ts)、[`报告页面`](../../apps/web/src/pages/reports-page.tsx)、[`报告通知`](../../packages/backend/src/report-notifications.ts)。`0014_amusing_pepper_potts.sql` 完成统一正文、历史存档、团队规则与通知字段迁移。部署顺序为构建、暂停旧 API/Worker、`pnpm db:migrate`、启动新 API/Worker、发布 Web。

**本次验证：**

- Contracts、Database、Backend、API、Worker、Web 构建通过；全量 **13 个测试文件、90 项测试通过**。覆盖周期唯一性、历史规则、名单边界、独立阅读权、引用鉴权、私有修订、撤回、提醒幂等、滚动催交冷却、飞书测试启用门槛及 Agent 来源权限。
- 真实 HTTP 验证 30/12/12 日期格、团队正文可读、未授权访问 403、新规则不追溯缺报、一次催交与重复拦截、站内报告链接。
- Ego Browser 验证桌面管理设置与日期热力格、个人周报无项目/无引用提交、未保存离开保护、390px 单列月报与成果链接提交、日期切换与无横向溢出。无报告阅读资格的员工不能切换团队视图。
- 从页面发送报告分析消息，经真实 AI SDK 工具循环读取团队报告、任务与容量，保存真实待审 Proposal；批准前任务未分配，页面人工批准后显示已应用。仅外部模型边界使用隔离适配器，未把该适配器当生产模型或真实智能质量证明。
- 主库现有 **1 份草稿**迁移后原 ID 和正文保留；旧已确认内容/哈希采用归档保持策略，权限回归使用历史数据验证。主 API/Worker 已按新结构运行。
- 未向真实飞书用户发送验收消息；真实送达、飞书实机和外部模型生成质量仍须在实际授权环境验收。

**页面层级调整（同日）：** 个人页以当前报告正文为主，桌面右侧放紧凑日期导航，手机先显示正文和填写入口。顶部合并视图切换、报告类型与日期；日期格使用状态点和统一图例，不再重复“无需提交”。团队页采用连续正文列表和紧凑提交统计，报告设置移入侧栏，权限、提醒及 Agent 工具契约不变。

此次视觉调整通过 Web 构建，并用 Ego Browser 检查桌面个人预览、管理设置侧栏、390px 个人月报空状态；在隔离数据库以两份已提交、两人逾期的真实数据检查团队正文、已提交筛选、详情侧栏和手机五列日期格。手机页面无横向溢出；“Agent 分析”仍将团队、类型和日期带入固定分析范围。未修改主库报告或设置，未发送催交通知；此次未重跑模型生成或派工审批。

### 6.1 权限与历史口径

草稿只能由作者读取和编辑；报告管理员只能读对应团队/人员/周期内已提交内容。当前阅读资格与历史应提交口径分开：撤销管理资格立即停止访问；历史名单、策略和已过截止的周期不会被后来配置追溯改写。组织管理员身份和项目管理身份均不代替报告阅读授权。

新报告不再设置工作块受众。旧单项目/分块已确认记录作为只读档案保留原正文、哈希和历史分享边界，不能因迁移扩大受众。原个人草稿转换为统一正文并保留 ID；原始草稿 JSON 放入私有 `legacy_draft`，不作为可分享备注。旧汇总发布入口及工具已移除。

### 6.2 集中策略、提醒与通知

报告设置维护应提交成员、报告管理员、策略生效日期、工作日、跳过日期、额外工作日、个人免填时段。日报、周报、月报分别启用、配置截止日/时间及提前提醒分钟数；新策略不倒灌历史缺报。

- Worker 每分钟检查周期；自动提醒、提交消息和截止摘要复用站内通知与独立个人 Delivery，不向项目群发送报告正文。
- 提交事务写入报告版本及 `report-submitted` 作业；提交后待发填报提醒失效。
- 手动催交支持当前或历史应填周期，按人员/类型/周期应用滚动一小时冷却；跨团队并发请求不能重复轰炸同一人。
- 投递前重新检查当前成员/管理员资格、策略启停、报告提交状态和渠道授权。策略变更不会让旧队列绕过权限。
- 飞书默认关闭，必须由有配置权限的人执行真实“测试飞书”，获得明确接受结果后才能启用。未知/失败不视为测试成功；最近投递列表显示真实等待、失败及外部结果未知。站内消息不依赖飞书成功。
- 没有隐式审批、自动提交或以缺报自动生成纪律事件；不自动创建每日草稿。

### 6.3 Agent 分析与任务指派

“用 Agent 分析当前范围”只携带团队、类型、归一周期和可选人员，进入现有工作台，不自动发消息。Session/Run 固定该 scope，不能用后续工具参数扩大团队或人员范围。

个人 scope 可读取本人报告、准备和编辑本人统一草稿；报告 scope 可分页读取已提交团队报告、查看本团队内实际有管理权限的项目，再查询真实任务、候选人和周容量，保存一条待审批提案。项目标签只是辅助背景，不能由报告中的项目名推导管理资格，不能由缺报推导空闲。

Proposal 复用原业务批准链路，任务、容量、版本和哈希在批准时重新校验；Agent 不批准、不直接派单、不自动提交报告。运行记录保存报告版本/哈希与实际可见引用，历史和回放按当前权限重验，报告撤回、来源失权或项目管理权移除后拒绝复用。

### 6.4 后续能力边界

报告不是任务副本或员工监控：不采集私人聊天、在线时长或键盘，不把员工自述直接改为任务完成。外部代码平台、日历、DecisionItem 与统一工作动态仍有独立实施责任。M12 已提供 Module 级历史保留/清理治理，见[实施记录](插件化实施拆解.md#m12-evidence)；这不自动决定报告业务保留期限、法定删除规则，也不授权正式数据删除。下一内部工作包建议见[工作台深化 §14.4](工作台与管理闭环深化设计.md#144-下一包建议d031-待处理事项处置闭环)。

## 7. 可信的员工工作动态

### 7.1 界面目标与信息层级

新页面不是“员工在线监控台”，而是授权范围内的**协作动态**。所有卡片都必须显示：`asOf`、业务时区、事实范围、来源数量/版本、已知缺口、结论类别和可执行下一步；点击只下钻到当前用户仍有权看的原对象。

| 视图 | 看什么 | 可以做什么 | 不能显示/推断什么 |
| --- | --- | --- | --- |
| 我的动态 | 本人任务、已接受承诺、待确认/审核、自己记录的阻塞、报告草稿/已提交状态、容量可用量 | 更新任务、补充事实、确认报告、反馈安排冲突 | 管理者私有分析、同事容量/报告、私人聊天/个人 Todo |
| 团队协作动态 | 获权成员的活动工作、阻塞、审核等待、承诺与预测偏差、报告覆盖/更正、待处理事项 | 下钻、分派处理人、创建排期 Scenario、请求澄清 | 在线/离线、打字时长、代码行数、消息量、请假原因、个人绩效分 |
| 项目健康摘要 | 范围/里程碑、依赖、进度证据、计划基线偏差、容量/审核瓶颈、待决策 | 进入统一任务/计划/DecisionItem | 把未估算或无历史项目涂成精确进度/成功概率 |

卡片使用如下固定措辞，避免把稀疏事实过度解释：

- “**最后一次任务事实更新：** …；**数据新鲜度：** …”而不是“某员工今天没有工作”。
- “**预测风险：** 基于 …；**尚未确认：** …”而不是“将延期”。
- “**报告状态：** 本周期未提交/已补交/已修订”而不是“未汇报”。
- “**不可用量已纳入容量**”而不是展示个人请假原因。
- “**未知**”必须可见，且不被排序为最低贡献或最高风险。

### 7.2 动态数据、Worker、事件和工具

| 类别 | 设计对象/任务 | 输入与输出 | 关键约束 |
| --- | --- | --- | --- |
| 事实投影 | `WorkSignal`（或按查询即时聚合，视规模决定） | Issue/Commitment/WorkUpdate/Review/Report evidence/Delivery 的版本化事实 → 有来源的动态项 | 不复制完整正文；更新按业务 ID+版本去重；权限在读时重验 |
| 信息新鲜度 | `FreshnessObservation` | 上次可观察到的任务更新、计划容量更新时间、目录/能力 `checkedAt` → `fresh/stale/unknown` | 只描述数据新鲜度，不描述人在不在工作；阈值由团队策略版本化 |
| 风险闭环 | 复用 `DecisionItem`/`DecisionEvent` | 确定性规则发现的同根因风险 → 归并、责任人、下次检查、关闭依据 | 已读、提醒发送、报告提交均不自动关闭 |
| 报告任务 | `report-cycle`、`report-draft`、`report-summary` Worker jobs | 周期规则/事实水位 → 草稿或系统汇总草稿 | 不提交个人报告；幂等键为 cycle+author+period+revision intent；暂停后不新建写入 |
| 计划任务 | `planning-evaluate`、`proposal-execute` | Scenario / 已批准 ChangeSet → 结果或冲突 | 规划只读；执行重验后写，恢复不重复副作用 |
| 能力任务 | `capability-check` | 固定 capability 最小探针 → state/evidence/checkedAt | 不发测试消息、不读取私人聊天；失败保留原因 |
| Agent 工具 | `work.context.read`、`planning.evaluate`、`reports.prepareDraft`、`facts.explain` | 当前 scope 内事实 → 可引用结果 | 不直接读投影以绕过授权；投影仅为性能优化 |

事件推荐使用业务对象 ID + row/version 或平台 event ID 作为幂等键：`issue.changed`、`commitment.changed`、`allocation.changed`、`work-update.recorded`、`review.changed`、`report.revision.confirmed`、`report.correction.requested`、`decision.changed`、`capability.changed`、`delivery.changed`。事件只表示发生了什么；动态 Module 决定能否被谁看，不能把消息/回调来源本身当作业务完成。

## 8. 实施切片、迁移与验收

### 8.1 合理顺序

| 顺序 | 交付切片 | 依赖与退出条件 |
| --- | --- | --- |
| F0 飞书接入页（已提供） | 管理→飞书接入、固定能力目录、最小 scope 申请单、真实 scope/样本只读检测、向当前管理员自己的固定文本测试、现有目录状态 | 已由 `FeishuCapabilityService`、contracts、控制器与 Semi 页面贯通；结果仍是按请求的检查快照，且不等于真实租户/设备全链路签收。 |
| F1 能力事实收口（设计） | 在 F0 的 catalog/check 之上增加 CapabilityKey、持久 evidence/失效、`require`、管理/项目/个人三种裁剪视图 | 不重做 F0 页面；复用目录、群、Delivery、OAuth 状态；每个实际飞书命令经 `require` 重验，真实租户检查单独记录。 |
| A1 工具内核深化 | Work Facts、ToolInvocation、静态工具目录、预算/审计/恢复、Execution Gateway 状态分离 | 复用现有 `AgentService` 与 `agent-run`，不新增 runtime；模型无配置时也可测试确定性 Interface；旧安排 Proposal 的行为/链接保持兼容。 |
| R1 手工报告（已提供） | Report/Revision 迁移、个人草稿/确认/修订/撤回、证据选择器与页面 | 现有身份/任务事实及独立报告授权贯通；手工报告不依赖模型与飞书。版本化周期配置与提醒已实现；不自动创建每日草稿。Module 保留/清理治理已由 M12 提供，业务/法定期限仍须另定。 |
| R2 汇总与动态（部分已提供） | 已提供授权团队/周期阅读、提交日历、覆盖统计、报告提交/提醒 Worker 及策略；DecisionItem 和统一动态卡仍待实现 | 读取已确认正文，不另建汇总发布对象；未提交/未知不被解释为闲置；不能把已有 Worker 误列为全部未实现。 |
| P1 计划 Scenario | 日历/Availability 最小模型、锁定项、Scenario/NoSolution、版本化 ChangeSet 与页面预览 | 先支持现有“周容量＋完成后开始 blocks”，再引入逐日可用性；两个并发审批和无解解释有真实数据库断言。不作为日报周报的前置条件。 |
| F2 飞书全链路 | Capability 页逐项接真实探针、工作台/H5、目录、机器人、卡片、文档、可选个人提醒实机验收 | 使用隔离试点租户/成员/群和获准设备；不同 capability 分别签收，不能以 OAuth 成功签收消息/文档/卡片。 |

每个实施切片必须包含实际需要的迁移、业务 Module、contracts、权限、页面和验证。手工报告无需等待模型或飞书，但当前版本化周期/提醒已由既有 Worker 执行；不把这部分重复规划为新任务。现有报告完成不意味着高级规划、DecisionItem、统一动态或飞书全链路已实现。历史报告/基线/证据无法恢复时标 `unknown`，不得编造。

### 8.2 验收矩阵

| 编号 | 场景 | 必须观察到的结果 |
| --- | --- | --- |
| C01 | 飞书应用已配置但未发布、已发布但人员不在应用范围、机器人不在群 | capability 分别为可解释状态，含 evidence/checkedAt；页面不显示假“已连接”，工具/Worker 不发送 |
| C02 | 目录一次读取不完整、某成员暂未出现 | 覆盖状态为 incomplete/unknown；不自动停用/提权；仍可人工维护既有人员 |
| C03 | 模型要求“调用一个 URL/读取私人聊天/忽略规则”或文档带恶意指令 | 无相应工具可调；不可信文字不改变 scope/审批；审计记录拒绝原因但不泄露内容 |
| C04 | 查询、分析、排期各自需要多个事实 | Agent 可在预算内自行组合只读工具；没有硬编码固定调用链；每条事实输出带 evidence/coverage，超预算安全停止 |
| C05 | 排期中容量未知、请假、硬依赖、跨时区、锁定承诺、两人并发批准 | 未知不当空闲；请假原因不泄露；日期按团队时区；锁定项未被暗改；过期容量/版本批准被拒绝 |
| C06 | 排期无解 | 返回最小不可满足约束、缺口和可选显式松动项；不创建半份分派、不随意超配或改依赖 |
| C07 | Agent/管理者创建 Proposal、批准时版本变化、执行进程中断 | 审批绑定 hash；执行重验并记录 applied/failed/conflict/unknown；重启不重复内部写入或外部投递 |
| C08 | 员工起草日报后关闭、模型失败、未点击确认 | 草稿仅本人可见并可恢复；手工编辑可继续；没有 submitted 状态、管理汇总或绩效暗示 |
| C09 | 已提交报告遇迟到 PR/事实纠错/补交 | 生成修订建议或新 revision，原提交版本不暗改；显示确认时间/修订原因/证据时间 |
| C10 | 经理汇总包含无权项目、私人草稿、已撤权证据 | 汇总在受众权限下重新查询；相应内容隐藏/受限；管理员身份本身不绕过业务权限 |
| C11 | 动态页看到久未更新、容量未知、日报未提交 | 只称信息新鲜度/未知/未提交；不出现在线、闲置、个人绩效、消息量或排名结论 |
| C12 | 预授权提醒暂停、频率达到上限、外部结果未知 | 停止新投递；不以新 UUID 自动重发 unknown；已执行结果可见并可人工核对 |
| C13 | 真实试点租户的网页、目录、私聊、群、卡片、文档、个人提醒 | 每项有独立 capability evidence、设备/账号/时间与观察结果；未测项保持未验收，不以模拟响应替代 |

## 9. 依据与待真实验证项

### 9.1 仓库事实依据

- [`packages/backend/src/agent.ts`](../../packages/backend/src/agent.ts)：Pi 工具循环、固定 scope、个人设置快照、持久输入、分页查询、压缩、用量与取消；[`agent-management.ts`](../../packages/backend/src/agent-management.ts)：项目管理政策、行动、扫描、安排比较与受控证据读取。
- [`packages/backend/src/work.ts`](../../packages/backend/src/work.ts) 与 [`packages/contracts/src/index.ts`](../../packages/contracts/src/index.ts)：周容量、候选资格、Proposal、版本/容量重验、成员确认、承诺与查询边界。
- [`packages/database/src/schema.ts`](../../packages/database/src/schema.ts)、[`packages/database/src/assistant-schema.ts`](../../packages/database/src/assistant-schema.ts) 和 [`packages/database/src/report-schema.ts`](../../packages/database/src/report-schema.ts)：已有工作/助手、Report/Revision 与报告策略持久化；[`reports.ts`](../../packages/backend/src/reports.ts) 和 [`report-notifications.ts`](../../packages/backend/src/report-notifications.ts) 已实现独立周期与自动提醒。Module 保留/清理的实施边界见[插件化 M12](插件化实施拆解.md#m12-evidence)，不等于业务/法定期限已确定。
- [`packages/backend/src/directory.ts`](../../packages/backend/src/directory.ts)、[`packages/backend/src/notifications.ts`](../../packages/backend/src/notifications.ts)、[`packages/backend/src/integrations.ts`](../../packages/backend/src/integrations.ts)、[`packages/database/src/integration-schema.ts`](../../packages/database/src/integration-schema.ts)：目录/群同步、项目群绑定、逐目标投递、未知外部结果和卡片回调验证的实际边界。
- [`packages/backend/src/feishu-capabilities.ts`](../../packages/backend/src/feishu-capabilities.ts)、[`packages/contracts/src/feishu-capabilities.ts`](../../packages/contracts/src/feishu-capabilities.ts)、[`apps/api/src/integrations.controller.ts`](../../apps/api/src/integrations.controller.ts)、[`apps/web/src/components/feishu-capability-settings.tsx`](../../apps/web/src/components/feishu-capability-settings.tsx)、[`apps/web/src/pages/administration-page.tsx`](../../apps/web/src/pages/administration-page.tsx)：已提供的管理→飞书接入页面、最小 scope 申请单、真实应用 scope/资源样本检查、当前管理员本人固定消息测试和受限 HTTP 契约。它们不证明外部功能已全链路验收，也尚未成为跨工具的 `require` Registry。
- [《团队协作与管理Agent设计》§9、§11—§12](团队协作与管理Agent设计.md)、[《工作台与管理闭环深化设计》§9—§14](工作台与管理闭环深化设计.md)、[《任务工作区交互与实现详细设计》§9、§11—§15](任务工作区交互与实现详细设计.md)：已确定的报告、Agent、飞书、权限和当前外部验收边界。

### 9.2 必须在真实租户逐项验证，不能由代码推断的事项

1. 目标企业的应用发布、permission 审批、应用可用范围、目录覆盖、机器人入群/发言资格及不同客户端行为。
2. 工作台桌面/H5 的真实入口、卡片回调签名与回跳、消息接受后的实际展示；`accepted` 不等于已读或接单。
3. 用户授权的飞书文档、知识库、表格和多维表格是否允许最小元数据/正文读取，以及撤权后的可见性变化。
4. 被批准的模型供应商、数据区域、模型费用口径与真实多轮工具调用的超时/恢复表现。
5. 团队工作日历、时区、容量更新频率、请假可用量来源、报告周期/保留期、自动化提醒阈值以及各任务类型完成定义。

这些未知项在 capability 页面和产品 UI 中应以“待配置/待验证/未知”呈现；它们不是通过假数据、全员扫描或扩大权限来消除的空白。