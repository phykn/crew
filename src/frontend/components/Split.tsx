import { type CSSProperties, type ReactNode, useLayoutEffect, useRef, useState } from 'react';
import type { View } from '../../shared';
import { call } from '../api';
import { t } from '../lang';
import { Splitter } from '../ui/Splitter';

// The stacked layout of a narrow window in styles.css
const STACKED = '(max-width: 800px)';
// The least of the window the camp keeps, in percent: less, and its people are too small to follow
const CAMP_LEAST = 30;
const token = (name: string) => parseFloat(getComputedStyle(document.documentElement).getPropertyValue(name));

// The camp and the panel, with the bar between them that the user drags; only this draws again while it moves
export function Split({ view, camp, children }: { view: View; camp: ReactNode; children: ReactNode }) {
  const body = useRef<HTMLElement>(null);
  const [shares, setShares] = useState({ split: view.split, stacked: view.stacked });
  // The panel keeps its least width or height, so how far the bar goes depends on the window
  const [room, setRoom] = useState({ stacked: false, max: 100 });
  useLayoutEffect(() => {
    const measure = () => {
      const stacked = matchMedia(STACKED).matches;
      const box = body.current!.getBoundingClientRect();
      const panel = getComputedStyle(body.current!.lastElementChild!);
      const least = stacked
        ? parseFloat(panel.getPropertyValue('min-height')) / box.height
        : parseFloat(panel.getPropertyValue('min-width')) / box.width;
      setRoom({ stacked, max: Math.max(CAMP_LEAST, 100 * (1 - least)) });
    };
    measure();
    addEventListener('resize', measure);
    return () => removeEventListener('resize', measure);
  }, []);

  const which = room.stacked ? 'stacked' : 'split';
  const share = shares[which] ?? token(room.stacked ? '--camp-share-stacked' : '--camp-share');
  const set = (value: number | undefined) => setShares((s) => ({ ...s, [which]: value }));
  const keep = (value: number | undefined) => void call('view.write', { [which]: value });
  const style = {
    '--camp-share': shares.split && `${shares.split}%`,
    '--camp-share-stacked': shares.stacked && `${shares.stacked}%`,
  } as CSSProperties;
  return (
    <main className="body" ref={body} style={style}>
      {camp}
      <Splitter
        label={t('app.split')}
        value={Math.min(room.max, Math.max(CAMP_LEAST, share))}
        min={CAMP_LEAST}
        max={room.max}
        stacked={room.stacked}
        onChange={set}
        onDone={keep}
        onReset={() => {
          set(undefined);
          keep(undefined);
        }}
      />
      {children}
    </main>
  );
}
