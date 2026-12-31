import * as Select from '@radix-ui/react-select';
import type { ReactNode } from 'react';
import { Chevron } from '../components/Icons';
import { SelectGroup, SelectItem, SelectMenu } from './Menu';
import './Choice.css';

// A hint shows only in the open menu, so the closed control stays one word
// group: the heading it stands under; options of one group follow one another
type Option = { value: string; label: string; hint?: string; group?: string };
type Size = 'sm' | 'md' | 'lg';

// The closed control; a screen with its own menu (projects, sessions) puts it in its own Select.Root.
// wide: fills the width it is given, as in a form column
export function ChoiceTrigger({
  label,
  size = 'md',
  wide,
  waiting,
  className,
  title,
  children,
}: {
  label: string;
  size?: Size;
  wide?: boolean;
  // Something behind this choice needs the user
  waiting?: boolean;
  className?: string;
  // The whole value, for when the trigger is too narrow to show it
  title?: string;
  children: ReactNode;
}) {
  const classes = ['ui-choice', `ui-choice--${size}`, wide && 'ui-choice--wide', className];
  return (
    <Select.Trigger
      className={classes.filter(Boolean).join(' ')}
      aria-label={label}
      title={title}
      data-waiting={waiting || undefined}
    >
      {children}
      <Chevron />
    </Select.Trigger>
  );
}

export function ChoiceValue({ children }: { children?: ReactNode }) {
  return <span className="ui-choice-value">{children ?? <Select.Value />}</span>;
}

// Every pick-one control looks the same, instead of the system's own dropdown in some places
export function Choice({
  value,
  options,
  onChange,
  label,
  placeholder,
  size,
  wide,
  title,
}: {
  value: string;
  options: Option[];
  onChange: (v: string) => void;
  label: string;
  placeholder?: string;
  size?: Size;
  wide?: boolean;
  title?: string;
}) {
  const item = (o: Option) => (
    <SelectItem key={o.value} value={o.value} hint={o.hint}>
      {o.label}
    </SelectItem>
  );
  const groups = [...new Set(options.map((o) => o.group))];
  return (
    <Select.Root value={value} onValueChange={onChange}>
      <ChoiceTrigger label={label} size={size} wide={wide} title={title}>
        <ChoiceValue>
          <Select.Value placeholder={placeholder} />
        </ChoiceValue>
      </ChoiceTrigger>
      <SelectMenu>
        {groups.map((g) => {
          const items = options.filter((o) => o.group === g).map(item);
          return g ? (
            <SelectGroup key={g} label={g}>
              {items}
            </SelectGroup>
          ) : (
            items
          );
        })}
      </SelectMenu>
    </Select.Root>
  );
}
