import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Banner, Button, Form, Toast } from "@douyinfe/semi-ui";
import { notificationKindLabels } from "@yfp/contracts";

import { useWorkspace } from "@/components/workspace";
import { ErrorPanel, LoadingPanel } from "@/components/states";
import { api } from "@/lib/api";

const kinds = Object.keys(notificationKindLabels) as Array<keyof typeof notificationKindLabels>;

function hhmm(value: Date | string | undefined) {
  if (!value) return null;
  if (typeof value === "string") return value.slice(0, 5);
  return `${String(value.getHours()).padStart(2, "0")}:${String(value.getMinutes()).padStart(2, "0")}`;
}

/** The signed-in person's Feishu notification choices; the in-app inbox always keeps everything. */
export function NotificationSettings() {
  const { session } = useWorkspace();
  const queryClient = useQueryClient();
  const key = ["notificationPreferences", session.tenant.id, session.person.id];
  const preferences = useQuery({ queryKey: key, queryFn: api.notificationPreferences });
  const [error, setError] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: api.updateNotificationPreferences.bind(null, session.csrfToken),
    onSuccess: (saved) => { queryClient.setQueryData(key, saved); setError(null); Toast.success("已保存通知设置"); },
    onError: (failure) => setError(failure instanceof Error ? failure.message : "保存失败"),
  });
  if (preferences.isPending) return <LoadingPanel rows={2} />;
  if (preferences.isError) return <ErrorPanel error={preferences.error} onRetry={() => preferences.refetch()} title="无法加载通知设置" />;
  const current = preferences.data;
  return <Form
    initValues={{
      feishuEnabled: current.feishuEnabled,
      quiet: Boolean(current.quietHours),
      quietStart: current.quietHours?.start ?? "22:00",
      quietEnd: current.quietHours?.end ?? "08:00",
      mutedKinds: current.mutedKinds,
    }}
    key={current.version}
    onSubmit={(values) => {
      const start = hhmm(values.quietStart);
      const end = hhmm(values.quietEnd);
      if (values.quiet && (!start || !end || start === end)) return setError("请设置不同的免打扰开始与结束时间。");
      save.mutate({
        version: current.version,
        feishuEnabled: Boolean(values.feishuEnabled),
        quietHours: values.quiet && start && end ? { start, end } : null,
        mutedKinds: values.mutedKinds ?? [],
      });
    }}
  >
    {({ formState }) => <>
      <Form.Switch extraText="关闭后只在站内通知中心提醒，不再发送飞书消息。" field="feishuEnabled" label="接收飞书通知" />
      {formState.values?.feishuEnabled ? <>
        <Form.Switch extraText={`按组织时区（${current.timezone}）计算；期间的飞书消息在结束后发送，站内通知不受影响。`} field="quiet" label="免打扰时段" />
        {formState.values?.quiet ? <div className="flex flex-wrap gap-4">
          <Form.TimePicker field="quietStart" format="HH:mm" label="开始" />
          <Form.TimePicker field="quietEnd" format="HH:mm" label="结束" />
        </div> : null}
        <Form.CheckboxGroup extraText="勾选的类型不发飞书，仍会出现在站内通知中心。" field="mutedKinds" label="不通过飞书发送" options={kinds.map((kind) => ({ label: notificationKindLabels[kind], value: kind }))} />
      </> : null}
      {error ? <Banner bordered description={error} fullMode={false} type="danger" /> : null}
      <div className="settings-page__form-actions"><Button htmlType="submit" loading={save.isPending} theme="solid">保存通知设置</Button></div>
    </>}
  </Form>;
}

