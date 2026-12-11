import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Banner, Button, Form, Tag, Toast } from "@douyinfe/semi-ui";
import type { AttachmentConfigurationView, ProfileUpdateInput } from "@yfp/contracts";

import { api, request } from "@/lib/api";
import { assistantApi } from "@/lib/assistant-api";
import { useWorkspace } from "@/components/workspace";
import { ErrorPanel, LoadingPanel } from "@/components/states";
import { ManagementLayout } from "@/components/management-layout";
import { CodeAccountsEditor } from "@/components/people/code-accounts-editor";
import { NotificationSettings } from "@/components/notification-settings";
import { CustomCommandsSettings } from "@/components/custom-commands-settings";
import { ExternalAgentSettings } from "@/components/external-agent-settings";
import { SkillsEditor, skillsValue, type SkillsValue } from "@/components/people/skills-editor";
import "@/pages/settings-page.css";

type ProfileFormValues = {
  defaultPage?: ProfileUpdateInput["defaultPage"];
  jobTitle?: string;
  name?: string;
  responsibilities?: string;
  workBadge?: boolean;
};

function AttachmentSettings() {
  const configuration = useQuery({
    queryKey: ["attachment-policy"],
    queryFn: () => request<AttachmentConfigurationView>("/collaboration/attachment-policy"),
  });
  if (configuration.isPending) return <LoadingPanel rows={2} />;
  if (configuration.isError) return <ErrorPanel error={configuration.error} onRetry={() => configuration.refetch()} title="无法加载附件配置" />;
  const { policy, storage, scanner } = configuration.data;
  return <section aria-labelledby="attachment-security-settings" className="settings-card">
    <h2 className="settings-card__title" id="attachment-security-settings">讨论附件与安全扫描</h2>
    <div className="settings-page__attachment-copy">
      <div className="flex flex-wrap gap-2">
        <Tag color={storage.configured ? "green" : "grey"}>私有存储：{storage.configured ? "已配置" : "未配置"}</Tag>
        <Tag color={scanner.configured ? "green" : "grey"}>病毒扫描：{scanner.configured ? "已配置" : "未配置"}</Tag>
      </div>
      <p>单文件上限 {policy.maxAttachmentBytes / 1024 / 1024} MiB，每条评论最多 {policy.maxAttachmentsPerComment} 个文件，总计不超过 {policy.maxTotalAttachmentBytes / 1024 / 1024} MiB。</p>
      <p>允许格式：{policy.allowedExtensions.join("、")}。未发布的临时文件在 {policy.uploadExpiresAfterHours} 小时后回收。</p>
      <p>配置存在不代表连接已验证。上传时逐文件检测，扫描失败或不可用不会放行；预览和下载始终重新检查当前对象权限。部署凭据仅在服务端环境中配置。</p>
    </div>
  </section>;
}
type AssistantPromptValues = {
  instructions?: string;
  stylePrompt?: string;
};

function AssistantPromptSettings() {
  const { session } = useWorkspace();
  const queryClient = useQueryClient();
  const scope = [session.tenant.id, session.person.id] as const;
  const settingsQuery = useQuery({
    queryKey: ["assistant", "settings", ...scope],
    queryFn: assistantApi.settings,
  });
  const [formError, setFormError] = useState<string | null>(null);
  const update = useMutation({
    mutationFn: (input: { instructions: string; stylePrompt: string; version: number }) => assistantApi.updateSettings(session.csrfToken, input),
    onSuccess: updated => {
      queryClient.setQueryData(["assistant", "settings", ...scope], updated);
      setFormError(null);
      Toast.success("已保存个人 Agent 偏好");
    },
    onError: error => setFormError(error instanceof Error ? error.message : "保存 Agent 偏好失败"),
  });

  if (settingsQuery.isPending) return <LoadingPanel rows={3} />;
  if (settingsQuery.isError) return <section className="settings-card" aria-label="个人 Agent 偏好"><ErrorPanel error={settingsQuery.error} onRetry={() => void settingsQuery.refetch()} title="无法读取 Agent 偏好" /></section>;

  const settings = settingsQuery.data;
  const save = (values: AssistantPromptValues) => {
    setFormError(null);
    update.mutate({
      instructions: String(values.instructions ?? "").trim(),
      stylePrompt: String(values.stylePrompt ?? "").trim(),
      version: settings.version,
    });
  };
  const reset = () => {
    setFormError(null);
    update.mutate({ instructions: "", stylePrompt: "", version: settings.version });
  };

  return <section aria-label="个人 Agent 偏好" className="settings-card">
    <Form<AssistantPromptValues> className="settings-page__form" initValues={{ instructions: settings.instructions, stylePrompt: settings.stylePrompt }} key={settings.version} onSubmit={save}>
      <Form.TextArea extraText="可留空以使用服务端默认指令；最多 8000 个字符。" field="instructions" label="工作偏好与长期指令" maxLength={8000} rows={5} />
      <Form.TextArea extraText="可留空以使用默认表达风格；最多 4000 个字符。" field="stylePrompt" label="表达风格" maxLength={4000} rows={4} />
      {formError ? <Banner bordered description={formError} fullMode={false} title="Agent 偏好未保存" type="danger" /> : null}
      <div className="settings-page__form-actions">
        <Button disabled={update.isPending} onClick={reset} theme="outline">恢复默认</Button>
        <Button htmlType="submit" loading={update.isPending} theme="solid">保存偏好</Button>
      </div>
    </Form>
  </section>;
}

type SettingsSection = { id: string; title: string; description: string };

/** The personal settings, grouped as the side menu shows them; one section is shown at a time. */
function settingsSections(agentEnabled: boolean): Array<{ label: string; items: SettingsSection[] }> {
  return [
    { label: "个人", items: [
      { id: "profile", title: "个人资料", description: "姓名、技能与职责，以及登录后的默认页面。修改会保留当前身份关联。" },
      { id: "notifications", title: "通知", description: "控制飞书提醒的接收方式；站内通知中心始终保留全部通知。" },
      { id: "code", title: "代码平台账号", description: "绑定 GitHub、GitLab 或 Gitea 账号后，PR、提交与评审会自动关联到你。" },
    ] },
    ...(agentEnabled ? [{ label: "Agent", items: [
      { id: "agent", title: "Agent 偏好", description: "仅用于你的后续 Agent 运行。清空并恢复默认不会修改既有运行保存的提示词快照。" },
      { id: "commands", title: "我的命令", description: "保存常用指令，在 Agent 输入框中输入 / 即可选用；只有你自己能看到。" },
      { id: "external", title: "连接外部 Agent", description: "让 Claude Code、Codex 等支持 MCP 的工具读取和处理你的工作。需要管理员在 Agent 策略中开通“外部 Agent（MCP）”渠道。" },
    ] }] : []),
    { label: "账号与环境", items: [
      { id: "account", title: "权限与环境", description: "你的权限、团队时区与部署环境的集成状态，仅供查看。" },
    ] },
  ];
}

export function SettingsPage() {
  const [params] = useSearchParams();
  const { refreshSession, retryWorkContext, session, workContext, workContextState } = useWorkspace();
  const queryClient = useQueryClient();
  const [formError, setFormError] = useState<string | null>(null);
  /** Edited skills; `null` until the person changes them, so a refreshed profile shows its saved skills. */
  const [skills, setSkills] = useState<SkillsValue | null>(null);
  const scope = [session.tenant.id, session.person.id] as const;
  const profileQuery = useQuery({
    queryKey: ["profile", ...scope],
    queryFn: api.profile,
  });
  const updateProfile = useMutation({
    mutationFn: (input: ProfileUpdateInput) => api.updateProfile(session.csrfToken, input),
    onSuccess: async (updated) => {
      queryClient.invalidateQueries({ queryKey: ["profile", ...scope] });
      await refreshSession();
      setSkills(null);
      setFormError(null);
      Toast.success(`已保存 ${updated.person.name} 的个人设置`);
    },
    onError: (error) => setFormError(error instanceof Error ? error.message : "保存个人设置失败"),
  });

  function submit(values: ProfileFormValues) {
    if (!profileQuery.data) {
      return;
    }
    setFormError(null);
    updateProfile.mutate({
      defaultPage: values.defaultPage ?? profileQuery.data.defaultPage,
      jobTitle: String(values.jobTitle ?? "").trim(),
      name: String(values.name ?? "").trim(),
      responsibilities: String(values.responsibilities ?? "").trim(),
      workBadge: values.workBadge ?? profileQuery.data.workBadge,
      skills: (skills ?? skillsValue(profileQuery.data.person)).skills,
      skillLevels: (skills ?? skillsValue(profileQuery.data.person)).levels,
      version: profileQuery.data.rowVersion,
    });
  }

  if (profileQuery.isPending) {
    return <LoadingPanel rows={5} />;
  }
  if (profileQuery.isError) {
    return <ErrorPanel error={profileQuery.error} onRetry={() => profileQuery.refetch()} title="无法加载个人设置" />;
  }

  const profile = profileQuery.data;
  const projectManagerCount = workContext?.projects.filter((project) => project.role === "manager").length;
  const sections = settingsSections(session.agent.enabled);
  const requested = params.get("section");
  const active = sections.flatMap(group => group.items).find(item => item.id === requested) ?? sections[0]!.items[0]!;
  const navigation = sections.map(group => <section className="management-layout__nav-group" key={group.label}>
    <h2 className="management-layout__nav-label">{group.label}</h2>
    <div className="management-layout__nav-list">
      {group.items.map(item => <Link aria-current={item.id === active.id ? "page" : undefined} className="management-layout__nav-item" key={item.id}
        replace to={`/settings?section=${item.id}`}>{item.title}</Link>)}
    </div>
  </section>);

  return <ManagementLayout className="settings-page" description={active.description} navigation={navigation} navigationLabel="个人设置" title={active.title}>
    {active.id === "profile" ? <section aria-label="个人资料" className="settings-card">
      <Form<ProfileFormValues>
        className="settings-page__form"
        initValues={{
          defaultPage: profile.defaultPage,
          jobTitle: profile.person.jobTitle,
          name: profile.person.name,
          responsibilities: profile.person.responsibilities,
          workBadge: profile.workBadge,
        }}
        key={profile.rowVersion}
        onSubmit={submit}
      >
        <div className="settings-page__field-grid">
          <Form.Input field="name" label="姓名" maxLength={100} rules={[{ message: "请输入姓名。", required: true }]} />
          <Form.Input field="jobTitle" label="职位" maxLength={100} />
        </div>
        <Form.Slot label="技能与熟练度"><SkillsEditor onChange={setSkills} value={skills ?? skillsValue(profile.person)} /></Form.Slot>
        <Form.TextArea field="responsibilities" label="职责与经验" maxLength={2000} rows={4} />
        <div className="settings-page__field-grid">
          <Form.Select field="defaultPage" label="登录后的默认页面" style={{ width: "100%" }} optionList={[...(session.agent.enabled ? [{ label: "Agent 首页（推荐）", value: "agent" }] : []), { label: "我的工作（跨项目看板）", value: "home" }, { label: "项目", value: "projects" }, { label: "项目工作项", value: "tasks" }]} />
        </div>
        <Form.Switch extraText="数字是你作为当前处理人、尚未结束的工作项数，与“我的工作”中“待我处理”一致。" field="workBadge" label="在导航“我的工作”旁显示待我处理数" />
        {formError ? <Banner bordered description={formError} fullMode={false} title="无法保存个人设置" type="danger" /> : null}
        <div className="settings-page__form-actions"><Button disabled={updateProfile.isPending} htmlType="submit" loading={updateProfile.isPending} theme="solid">保存设置</Button></div>
      </Form>
    </section> : null}
    {active.id === "notifications" ? <section aria-label="通知设置" className="settings-card"><NotificationSettings /></section> : null}
    {active.id === "code" ? <section aria-label="代码平台账号" className="settings-card"><CodeAccountsEditor csrfToken={session.csrfToken} personId={null} /></section> : null}
    {active.id === "agent" ? <AssistantPromptSettings /> : null}
    {active.id === "commands" ? <section aria-label="我的命令" className="settings-card"><CustomCommandsSettings /></section> : null}
    {active.id === "external" ? <section aria-label="连接外部 Agent" className="settings-card"><ExternalAgentSettings csrfToken={session.csrfToken} /></section> : null}
    {active.id === "account" ? <div className="settings-stack">
      <section aria-labelledby="my-permissions" className="settings-card">
        <h2 className="settings-card__title" id="my-permissions">我的权限</h2>
        <div className="settings-page__facts">
          <div className="flex flex-wrap gap-2"><Tag color={profile.person.active ? "green" : "grey"} size="small" type={profile.person.active ? "light" : "ghost"}>{profile.person.active ? "在职" : "已停用"}</Tag>{session.isAdmin ? <Tag color="green" size="small">组织管理员</Tag> : <Tag color="grey" size="small" type="ghost">非组织管理员</Tag>}</div>
          {workContextState === "ready" ? <p>你在 {workContext!.projects.length} 个项目中有成员身份，其中 {projectManagerCount} 个为项目管理员。</p>
            : workContextState === "loading" ? <p>正在加载你的项目成员身份和工作区访问范围。</p>
              : <p>项目成员身份暂时不可用，不影响个人资料和连接设置。<Button onClick={() => { void retryWorkContext(); }} size="small" theme="borderless" type="tertiary">重试</Button></p>}
          <p>组织管理员仅能管理项目元数据；工作项内容仍依项目成员身份和服务端授权决定。</p>
        </div>
      </section>
      <section aria-labelledby="team-timezone" className="settings-card">
        <h2 className="settings-card__title" id="team-timezone">团队时区</h2>
        <div className="settings-page__facts"><span className="settings-page__timezone">{session.tenant.timezone}</span><p>此设置由团队统一提供，仅供查看，不能在个人设置中修改。</p></div>
      </section>
      <section aria-labelledby="integration-status" className="settings-card">
        <h2 className="settings-card__title" id="integration-status">集成状态</h2>
        <p className="settings-card__description">状态仅表示部署环境中是否配置了相应变量，不表示连接、鉴权或外部服务可用性已验证。</p>
        <div className="settings-page__integration-list">
          <article className="settings-page__integration">
            <div className="settings-page__integration-heading"><h3>飞书</h3><Tag color={session.integrations.feishu ? "green" : "grey"} size="small" type={session.integrations.feishu ? "light" : "ghost"}>{session.integrations.feishu ? "已配置" : "未配置"}</Tag></div>
            <p>仅显示配置标志；不会展示应用凭据、令牌或身份详情。</p>
          </article>
          <article className="settings-page__integration">
            <div className="settings-page__integration-heading"><h3>模型服务</h3><Tag color={session.integrations.model ? "green" : "grey"} size="small" type={session.integrations.model ? "light" : "ghost"}>{session.integrations.model ? "已配置" : "未配置"}</Tag></div>
            <p>仅显示配置标志；不会展示模型密钥、端点或其他连接凭据。</p>
          </article>
        </div>
      </section>
      <AttachmentSettings />
    </div> : null}
  </ManagementLayout>;
}
