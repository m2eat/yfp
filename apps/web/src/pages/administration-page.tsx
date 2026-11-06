import { Suspense } from "react";
import { useSearchParams } from "react-router-dom";

import { ErrorPanel, LoadingPanel } from "@/components/states";
import { ManagementLayout, ManagementNavigation } from "@/components/management-layout";
import { useWorkspace } from "@/components/workspace";
import { getAdminSettings } from "@/lib/ui-contributions";
import "@/pages/administration-page.css";


export function AdministrationPage() {
  const { session } = useWorkspace();
  const [params, setParams] = useSearchParams();
  const settings = getAdminSettings(session);
  const requestedTab = params.get("tab");
  const activeSetting = settings.find((setting) => setting.id === requestedTab)
    ?? settings.find((setting) => setting.id === "modules")
    ?? settings[0];

  function changeTab(next: string) {
    if (!settings.some((setting) => setting.id === next)) return;
    const nextParams = new URLSearchParams(params);
    nextParams.set("tab", next);
    setParams(nextParams, { replace: true });
  }

  if (!session.isAdmin) {
    return <ErrorPanel error={new Error("只有组织管理员可以管理人员、团队和访问控制。")} title="无权访问管理页" />;
  }
  if (!activeSetting) {
    return <ErrorPanel error={new Error("管理设置未能加载。")} title="无法打开管理页" />;
  }
  return <ManagementLayout
    title={activeSetting.title}
    description={activeSetting.description}
    navigation={<ManagementNavigation activeId={activeSetting.id} onSelectSetting={changeTab} settings={settings} />}
  >
    <Suspense fallback={<LoadingPanel rows={4} />}>{activeSetting.render()}</Suspense>
  </ManagementLayout>;
}
