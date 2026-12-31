import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { Application, useApplication } from '@pixi/react';
// The window's security policy forbids eval, which Pixi builds its shaders with unless given this
import 'pixi.js/unsafe-eval';
import type { CrewMember } from '../../backend/domain/crew';
import { COLORS } from '../crew';
import { campScene, doing } from '../locale';
import { createWalkers } from '../camp/walkers.js';
import type { CampNow } from './CampSide';
import { calm, createStage, type Walkers } from '../camp/stage/stage';

// Kept while the camp's tab is closed, so nobody walks in anew each time it opens
let crowd: Walkers | null = null;

// The camp, drawn with WebGL behind the legend; it follows the crew list it is given
export function Camp({
  members,
  state,
  onPick,
}: {
  members: CrewMember[];
  state: (CampNow & { fresh: boolean }) | null;
  onPick: (key: string) => void;
}) {
  const wrap = useRef<HTMLDivElement>(null);
  const walkers = useRef<Walkers | null>(null);
  if (!crowd) {
    crowd = createWalkers();
    // Known before anyone arrives, who then need not walk in
    crowd.rest(calm.matches);
  }
  walkers.current ??= crowd;
  const stage = useRef<ReturnType<typeof createStage> | null>(null);
  // The camp starts once its place has a size, and starts over for a screen of another pixel ratio
  const [shown, setShown] = useState(false);
  const [dpr, setDpr] = useState(devicePixelRatio);
  useEffect(() => {
    if (!state) return;
    walkers.current!.applyLog(
      state.log.map((l) => ({ ...l, text: campScene(l.scene) })),
      state.fresh,
    );
  }, [state]);

  // People are kept by key, so a renamed member keeps walking where they were and only the name tag changes
  useEffect(() => {
    walkers.current!.applyStaff(
      members
        .filter((m) => m.status === 'hired')
        .map((m) => {
          const work = state?.working[m.key],
            // 리드 tells the user how a task ended
            ended = m.key === 'interpreter' && state?.ended;
          return {
            team: m.key,
            name: m.nickname,
            title: m.role,
            role: m.base,
            color: COLORS[m.base],
            state: state?.waiting[m.key] ? 'waiting' : work ? 'working' : 'idle',
            // A step is work handed out in the camp; a run without one, such as an answer, just starts
            step: !!work && 'step' in work,
            done: !!state?.done.includes(m.key),
            doing: work ? doing(work) : null,
            since: work ? Date.parse(work.since) : null,
            ended: ended ? { scene: ended, text: campScene(ended) } : null,
          };
        }),
    );
  }, [members, state]);

  // Taken down before React unmounts the Pixi application, which the camp would otherwise go on drawing with
  useLayoutEffect(
    () => () => {
      stage.current?.destroy();
      stage.current = null;
    },
    [dpr],
  );
  // Work given out or handed back starts to show at once, not at the next slow beat
  useEffect(() => stage.current?.wake(), [members, state]);

  useEffect(() => {
    const ro = new ResizeObserver(() => wrap.current!.clientWidth && wrap.current!.clientHeight && setShown(true));
    ro.observe(wrap.current!);
    // A window moved to a screen of another scale keeps its size, so only the pixel ratio says to start again
    let ratio: MediaQueryList;
    const watch = () => {
      ratio = matchMedia(`(resolution: ${devicePixelRatio}dppx)`);
      ratio.addEventListener('change', rescale, { once: true });
    };
    const rescale = () => {
      setDpr(devicePixelRatio);
      watch();
    };
    watch();
    return () => {
      ro.disconnect();
      ratio.removeEventListener('change', rescale);
    };
  }, []);

  return (
    <div
      className="camp-canvas"
      ref={wrap}
      onClick={(e) => {
        const key = stage.current?.at(e.clientX, e.clientY);
        if (key) onPick(key);
      }}
    >
      {shown && (
        <Application key={dpr} autoStart={false} resolution={dpr} autoDensity preference="webgl" background={0x0c0a08}>
          <Stage stage={stage} walkers={walkers.current!} wrap={wrap} />
        </Application>
      )}
    </div>
  );
}

// Lives inside the Pixi application, which it hands to the camp's own code
function Stage({
  stage,
  walkers,
  wrap,
}: {
  stage: RefObject<ReturnType<typeof createStage> | null>;
  walkers: Walkers;
  wrap: RefObject<HTMLDivElement | null>;
}) {
  const { app, isInitialised } = useApplication();
  useEffect(() => {
    if (isInitialised) stage.current = createStage(app, wrap.current!, walkers);
  }, [isInitialised]);
  return null;
}
