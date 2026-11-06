
import { ManagementLayout, ManagementNavigation } from "@/components/management-layout";
import { ModuleRetentionPanel } from "@/components/module-retention";
import { useWorkspace } from "@/components/workspace";
import { getAdminSettings } from "@/lib/ui-contributions";

const governanceSections = {
  retention: {
    title: "数据保留",
    description: "历史保留、精确清理和独立批准在此处理；不会授予业务正文读取权。",
  },
} as const;

export function GovernancePage() {
  const { session } = useWorkspace();
  const activeTab = "retention";
  const activeSection = governanceSections[activeTab];

  return <ManagementLayout
    title={activeSection.title}
    description={activeSection.description}
    navigation={<ManagementNavigation activeId={activeTab} settings={getAdminSettings(session)} />}
  >
    <ModuleRetentionPanel />
  </ManagementLayout>;
}
