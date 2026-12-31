import type { ReactNode } from 'react';
import './Toolbar.css';

// One toolbar shape for every screen: its name, then views on the left and actions on the right
export function Toolbar({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="ui-toolbar">
      <h2 className="ui-toolbar-title">{title}</h2>
      {children}
    </div>
  );
}

export function ToolbarEnd({ children }: { children: ReactNode }) {
  return <span className="ui-toolbar-end">{children}</span>;
}
