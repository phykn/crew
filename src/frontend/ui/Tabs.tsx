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

// A tab picked from a text field would inherit its keyboard ring, so the list remembers whether the last pick was by pointer
export function TabList({ children }: { children: ReactNode }) {
  return (
    <div className="ui-tab-bar">
      <RTabs.List
        className="ui-tab-list"
        onPointerDown={(e) => (e.currentTarget.dataset.pointer = '')}
        onKeyDown={(e) => delete e.currentTarget.dataset.pointer}
      >
        {children}
      </RTabs.List>
    </div>
  );
}

// An icon with its name, readable without a hover; waiting marks a tab that needs the user
export function Tab({
  icon,
  name,
  waiting,
  ...rest
}: ComponentProps<typeof RTabs.Trigger> & { icon: ReactNode; name: string; waiting?: boolean }) {
  return (
    <RTabs.Trigger className="ui-tab" data-waiting={waiting || undefined} {...rest}>
      {icon}
      <span className="ui-tab-name">{name}</span>
    </RTabs.Trigger>
  );
}
