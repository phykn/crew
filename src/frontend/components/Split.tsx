import { type CSSProperties, type ReactNode, useLayoutEffect, useRef, useState } from 'react';
import type { View } from '../../shared';
import { call } from '../api';
import { t } from '../lang';
import { Splitter } from '../ui/Splitter';

// The stacked layout of a narrow window in styles.css
const STACKED = '(max-width: 800px)';
// The least of the window the board keeps, in percent: less, and a title says too little
const BOARD_LEAST = 18;
const token = (name: string) => parseFloat(getComputedStyle(document.documentElement).getPropertyValue(name));

// The board and the panel, with the bar between them that the user drags; only this draws again while it moves
export function Split({ view, board, children }: { view: View; board: ReactNode; children: ReactNode }) {
  const body = useRef<HTMLElement>(null);
  const [shares, setShares] = useState({ board: view.board, boardStacked: view.boardStacked });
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
      setRoom({ stacked, max: Math.max(BOARD_LEAST, 100 * (1 - least)) });
    };
    measure();
    addEventListener('resize', measure);
    return () => removeEventListener('resize', measure);
  }, []);

  const which = room.stacked ? 'boardStacked' : 'board';
  const share = shares[which] ?? token(room.stacked ? '--board-share-stacked' : '--board-share');
  const set = (value: number | undefined) => setShares((s) => ({ ...s, [which]: value }));
  const keep = (value: number | undefined) => void call('view.write', { [which]: value });
  const style = {
    '--board-share': shares.board && `${shares.board}%`,
    '--board-share-stacked': shares.boardStacked && `${shares.boardStacked}%`,
  } as CSSProperties;
  return (
    <main className="body" ref={body} style={style}>
      {board}
      <Splitter
        label={t('app.split')}
        value={Math.min(room.max, Math.max(BOARD_LEAST, share))}
        min={BOARD_LEAST}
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
