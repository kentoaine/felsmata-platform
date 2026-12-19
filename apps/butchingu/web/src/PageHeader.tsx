import type { ComponentType, ReactNode } from "react";

export function PageHeader({ title, Icon, children }: {
  title: ReactNode; Icon: ComponentType<{ "aria-hidden": "true" }>; children?: ReactNode;
}) {
  return <header className="page-header">
    <h1><Icon aria-hidden="true" />{title}</h1>
    {children}
  </header>;
}
