import { useId, useState, type ReactNode } from "react";
import { Typography } from "@douyinfe/semi-ui";
import { Link } from "react-router-dom";
import type { AdminSettingsEntry } from "@/lib/ui-contributions";

import "./management-layout.css";

const navigationGroups = [
  { id: "organization", label: "组织与成员" },
  { id: "applications", label: "应用与集成" },
  { id: "operations", label: "审计与运维" },
] as const;

export function ManagementNavigation({ settings, activeId, onSelectSetting }: {
  settings: readonly AdminSettingsEntry[];
  activeId: string;
  onSelectSetting?: (id: string) => void;
}) {
  return <>{navigationGroups.map(group => {
    const entries = settings.filter(setting => setting.group === group.id);
    if (!entries.length) return null;
    return <section className="management-layout__nav-group" key={group.id}>
      <h2 className="management-layout__nav-label">{group.label}</h2>
      <div className="management-layout__nav-list">
        {entries.map(setting => <Link
          aria-current={activeId === setting.id ? "page" : undefined}
          className="management-layout__nav-item"
          key={setting.id}
          onClick={onSelectSetting ? event => { event.preventDefault(); onSelectSetting(setting.id); } : undefined}
          to={`/admin?tab=${encodeURIComponent(setting.id)}`}
        >{setting.title}</Link>)}
      </div>
    </section>;
  })}</>;
}

export function ManagementLayout({ title, description, navigation, children, navigationLabel = "管理", className }: {
  title: string;
  description: string;
  navigation: ReactNode;
  children: ReactNode;
  /** Names the menu for its landmark and the narrow-screen toggle, e.g. "管理" or "个人设置". */
  navigationLabel?: string;
  className?: string;
}) {
  const [navigationOpen, setNavigationOpen] = useState(false);
  const navigationId = useId();
  return <div className={`page-layout management-layout${className ? ` ${className}` : ""}`}>
    <div className="management-layout__body">
      <nav aria-label={`${navigationLabel}导航`} className="management-layout__navigation">
        <button aria-controls={navigationId} aria-expanded={navigationOpen} className="management-layout__nav-toggle" onClick={() => setNavigationOpen(open => !open)} type="button">
          {navigationOpen ? `收起${navigationLabel}导航` : `切换${navigationLabel}页面`}
        </button>
        <div className="management-layout__nav-content" data-expanded={navigationOpen} id={navigationId} onClick={event => { if (event.target instanceof Element && event.target.closest("a")) setNavigationOpen(false); }}>{navigation}</div>
      </nav>
      <section aria-label={title} className="management-layout__content">
        <header className="management-layout__header">
          <Typography.Title className="management-layout__title" heading={3}>{title}</Typography.Title>
          <Typography.Paragraph className="management-layout__description" type="tertiary">{description}</Typography.Paragraph>
        </header>
        <div className="management-layout__panel">{children}</div>
      </section>
    </div>
  </div>;
}
