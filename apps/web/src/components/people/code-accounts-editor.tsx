import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { IconDelete, IconGit, IconGithubLogo, IconGitlabLogo } from "@douyinfe/semi-icons";
import { Banner, Button, Input, Select } from "@douyinfe/semi-ui";
import type { CodeAccountInput, CodeAccountView, CodePlatform } from "@yfp/contracts";
import { api } from "@/lib/api";
import "./people-editors.css";

const platformOptions: Array<{ label: string; value: CodePlatform }> = [
  { label: "GitHub", value: "github" },
  { label: "GitLab", value: "gitlab" },
  { label: "Gitea", value: "gitea" },
];
const hostPlaceholders: Record<CodePlatform, string> = {
  github: "github.com（企业版填实例地址）",
  gitlab: "gitlab.com 或内网地址",
  gitea: "如 git.example.com",
};

function PlatformIcon({ platform }: { platform: CodePlatform }) {
  if (platform === "github") return <IconGithubLogo />;
  if (platform === "gitlab") return <IconGitlabLogo />;
  return <IconGit />;
}

/**
 * Code-platform accounts of one person, so pull requests and pushes can be attributed to them. `personId` null means
 * the signed-in person, managed from their own settings.
 */
export function CodeAccountsEditor({ personId, csrfToken }: { personId: string | null; csrfToken: string }) {
  const queryClient = useQueryClient();
  const queryKey = ["codeAccounts", personId ?? "self"];
  const accounts = useQuery({
    queryKey,
    queryFn: () => personId ? api.personCodeAccounts(personId) : api.ownCodeAccounts(),
  });
  const [draft, setDraft] = useState<CodeAccountInput>({ platform: "github", host: "", username: "" });
  const [error, setError] = useState<string | null>(null);
  const add = useMutation({
    mutationFn: (input: CodeAccountInput) => personId ? api.addPersonCodeAccount(personId, csrfToken, input) : api.addOwnCodeAccount(csrfToken, input),
    onSuccess: () => {
      setDraft((current) => ({ ...current, username: "" }));
      setError(null);
      void queryClient.invalidateQueries({ queryKey });
    },
    onError: (failure) => setError(failure instanceof Error ? failure.message : "绑定失败"),
  });
  const remove = useMutation({
    mutationFn: (account: CodeAccountView) => personId ? api.removePersonCodeAccount(personId, account.id, csrfToken) : api.removeOwnCodeAccount(account.id, csrfToken),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey }),
    onError: (failure) => setError(failure instanceof Error ? failure.message : "解除绑定失败"),
  });

  return <div className="people-accounts">
    {accounts.data && accounts.data.length > 0 ? <ul className="people-accounts__list">
      {accounts.data.map((account) => <li className="people-accounts__item" key={account.id}>
        <span className="people-accounts__icon"><PlatformIcon platform={account.platform} /></span>
        <span className="people-accounts__name">{account.username}</span>
        <span className="people-accounts__host">{account.host}</span>
        <Button aria-label={`解除 ${account.username}`} disabled={remove.isPending} icon={<IconDelete />} onClick={() => remove.mutate(account)} size="small" theme="borderless" type="tertiary" />
      </li>)}
    </ul> : <p className="people-accounts__empty">{accounts.isPending ? "正在加载…" : "尚未绑定。绑定后，代码平台上的 PR、提交与评审会自动关联到此人。"}</p>}
    <div className="people-accounts__add">
      <Select
        aria-label="代码平台"
        className="people-accounts__platform"
        onChange={(platform) => setDraft((current) => ({ ...current, platform: platform as CodePlatform }))}
        optionList={platformOptions}
        value={draft.platform}
      />
      <Input aria-label="实例地址" maxLength={255} onChange={(host) => setDraft((current) => ({ ...current, host }))} placeholder={hostPlaceholders[draft.platform]} value={draft.host} />
      <Input aria-label="用户名" maxLength={100} onChange={(username) => setDraft((current) => ({ ...current, username }))} placeholder="用户名" value={draft.username} />
      <Button disabled={!draft.username.trim() || add.isPending} loading={add.isPending} onClick={() => add.mutate({ ...draft, username: draft.username.trim(), host: draft.host.trim() })} theme="outline">绑定</Button>
    </div>
    {error ? <Banner bordered description={error} fullMode={false} type="danger" /> : null}
  </div>;
}
