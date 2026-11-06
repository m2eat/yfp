import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { IconDelete, IconEditStroked, IconPlus } from "@douyinfe/semi-icons";
import { Banner, Button, Form, Modal, Popconfirm, Tag, Toast } from "@douyinfe/semi-ui";
import type { AgentCustomCommandInput, AgentCustomCommandView } from "@yfp/contracts";

import { useWorkspace } from "@/components/workspace";
import { ErrorPanel, LoadingPanel } from "@/components/states";
import { api } from "@/lib/api";
import { focusFirstInvalidField, modalBodyStyle } from "@/lib/form";

const scopeOptions = [
  { value: "identity.personal", label: "个人" },
  { value: "work.project", label: "项目" },
  { value: "reports.team", label: "团队报告" },
];
const scopeName = (scope: string) => scopeOptions.find((option) => option.value === scope)?.label ?? scope;

/** The signed-in person's own `/` commands: a name and a saved instruction, offered in the chosen Agent scopes. */
export function CustomCommandsSettings() {
  const { session } = useWorkspace();
  const queryClient = useQueryClient();
  const commands = useQuery({ queryKey: ["customCommands"], queryFn: api.customCommands });
  const [editing, setEditing] = useState<AgentCustomCommandView | "new" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ["customCommands"] });
    void queryClient.invalidateQueries({ queryKey: ["assistant", "commands"] });
  };
  const save = useMutation({
    mutationFn: (input: AgentCustomCommandInput) => editing && editing !== "new"
      ? api.updateCustomCommand(editing.id, session.csrfToken, input)
      : api.createCustomCommand(session.csrfToken, input),
    onSuccess: (saved) => { refresh(); setEditing(null); Toast.success(`已保存命令 /${saved.label}`); },
    onError: (failure) => setError(failure instanceof Error ? failure.message : "保存失败"),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.removeCustomCommand(id, session.csrfToken),
    onSuccess: refresh,
    onError: (failure) => Toast.error(failure instanceof Error ? failure.message : "删除失败"),
  });
  if (commands.isPending) return <LoadingPanel rows={2} />;
  if (commands.isError) return <ErrorPanel error={commands.error} onRetry={() => commands.refetch()} title="无法加载我的命令" />;
  const initial: AgentCustomCommandInput = editing && editing !== "new"
    ? { label: editing.label, description: editing.description, instruction: editing.instruction, scopes: editing.scopes }
    : { label: "", description: "", instruction: "", scopes: ["identity.personal"] };
  return <div className="flex flex-col gap-3">
    {commands.data.length === 0 ? <p className="text-sm text-muted-foreground">还没有自己的命令。例如“站会稿”：按昨天、今天、阻碍整理我的站会发言。</p> : <ul className="flex flex-col gap-2">
      {commands.data.map((command) => <li className="flex items-start justify-between gap-3 rounded-md border border-[var(--semi-color-border)] px-3 py-2" key={command.id}>
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2"><strong>/{command.label}</strong>{command.scopes.map((scope) => <Tag key={scope} size="small">{scopeName(scope)}</Tag>)}</div>
          <p className="mt-1 truncate text-xs text-muted-foreground">{command.description || command.instruction}</p>
        </div>
        <div className="flex flex-none items-center">
          <Button aria-label={`编辑 ${command.label}`} icon={<IconEditStroked />} onClick={() => { setError(null); setEditing(command); }} size="small" theme="borderless" type="tertiary" />
          <Popconfirm onConfirm={() => remove.mutate(command.id)} title={`删除 /${command.label}？`}>
            <Button aria-label={`删除 ${command.label}`} icon={<IconDelete />} size="small" theme="borderless" type="danger" />
          </Popconfirm>
        </div>
      </li>)}
    </ul>}
    <div><Button icon={<IconPlus />} onClick={() => { setError(null); setEditing("new"); }}>新建命令</Button></div>
    <Modal bodyStyle={modalBodyStyle} centered footer={null} onCancel={() => setEditing(null)} title={editing === "new" ? "新建命令" : "编辑命令"} visible={editing !== null} width="min(560px, calc(100vw - 32px))">
      {editing ? <Form<AgentCustomCommandInput> initValues={initial} key={editing === "new" ? "new" : editing.id} onSubmit={(values) => { setError(null); save.mutate(values); }} onSubmitFail={focusFirstInvalidField}>
        <Form.Input addonBefore="/" field="label" label="名称" maxLength={20} rules={[{ required: true, message: "请输入名称。" }]} />
        <Form.Input field="description" label="说明" maxLength={60} placeholder="在命令菜单中显示" />
        <Form.TextArea extraText="选用命令时，这段指令会加在你的消息前面；Agent 的工具与权限不变。" field="instruction" label="指令" maxLength={2000} rows={5} rules={[{ required: true, message: "请输入指令。" }]} />
        <Form.CheckboxGroup direction="horizontal" field="scopes" label="在哪些范围可用" options={scopeOptions} rules={[{ required: true, message: "至少选择一个范围。" }]} />
        {error ? <Banner bordered description={error} fullMode={false} type="danger" /> : null}
        <div className="flex justify-end gap-2 pt-2">
          <Button onClick={() => setEditing(null)} theme="borderless">取消</Button>
          <Button htmlType="submit" loading={save.isPending} theme="solid">保存</Button>
        </div>
      </Form> : null}
    </Modal>
  </div>;
}
