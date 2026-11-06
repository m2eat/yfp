import { useSearchParams } from "react-router-dom";

import { DeploymentGovernancePanel } from "@/components/deployment-governance";
import { ManagementLayout, ManagementNavigation } from "@/components/management-layout";
import { ModuleRetentionPanel } from "@/components/module-retention";
import { useWorkspace } from "@/components/workspace";
import { getAdminSettings } from "@/lib/ui-contributions";

const governanceSections = {
  retention: {
    title: "数据保留",
    description: "历史保留、精确清理和独立批准在此处理；不会授予业务正文读取权。",
  },
  deployment: {
    title: "发布维护",
    description: "查看受审发布的当前阶段与阻断项；共享部署变更只由获授权的发布操作者执行。",
  },
} as const;

export function GovernancePage() {
  const { session } = useWorkspace();
  const [params] = useSearchParams();
  const activeTab = params.get("tab") === "deployment" ? "deployment" : "retention";
  const activeSection = governanceSections[activeTab];


  return <ManagementLayout
    title={activeSection.title}
    description={activeSection.description}
    navigation={<ManagementNavigation activeId={activeTab} settings={getAdminSettings(session)} />}
  >
    {activeTab === "retention" ? <ModuleRetentionPanel /> : <DeploymentGovernancePanel />}
  </ManagementLayout>;
}
