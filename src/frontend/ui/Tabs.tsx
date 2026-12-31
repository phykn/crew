import * as RTabs from '@radix-ui/react-tabs';
import { type ComponentProps, type ReactNode, useState } from 'react';
import './Tabs.css';

export const Tabs = RTabs.Root;
export function TabPanel({ className, ...rest }: ComponentProps<typeof RTabs.Content>) {
  return <RTabs.Content className={['ui-tab-panel', className].filter(Boolean).join(' ')} {...rest} />;
}

// Made when its tab is first opened and kept from then on: a screen never looked at costs nothing, and one left keeps its place
export function KeptPanel({ open, children, ...rest }: ComponentProps<typeof TabPanel> & { open: boolean }) {
  const [made, setMade] = useState(open);
  if (open && !made) setMade(true);
  return (
    <TabPanel forceMount {...rest}>
      {made && children}
    </TabPanel>
  );
}

// The screens as rows of a list; `strip` lays them side by side, names under icons, where a window is too short or too
// narrow for a row each. A tab picked from a text field would inherit its keyboard ring, so the list remembers whether
// the last pick was by pointer
export function TabList({ label, strip, children }: { label: string; strip?: boolean; children: ReactNode }) {
  return (
    <RTabs.List
      className={`ui-tab-list${strip ? ' ui-tab-list--strip' : ''}`}
      aria-label={label}
      onPointerDown={(e) => (e.currentTarget.dataset.pointer = '')}
      onKeyDown={(e) => delete e.currentTarget.dataset.pointer}
    >
      {children}
    </RTabs.List>
  );
}

export function Tab({ icon, name, ...rest }: ComponentProps<typeof RTabs.Trigger> & { icon: ReactNode; name: string }) {
  return (
    <RTabs.Trigger className="ui-tab" aria-label={name} {...rest}>
      {icon}
      <span className="ui-tab-name">{name}</span>
    </RTabs.Trigger>
  );
}
