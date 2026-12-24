import { z } from 'zod';

const Box = z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() });
export type Box = z.infer<typeof Box>;
// Where the window was left, and whether it filled the screen
export const Place = Box.extend({ maximized: z.boolean() });
export type Place = z.infer<typeof Place>;

export const SIZE = { width: 1600, height: 900 };
// How much of the title bar has to be on a display for the user to catch the window by it
const GRIP = { width: 120, height: 46 };

// Where the window opens: as it was left while its title bar is still on a display, else in the middle of the main one,
// never larger than the display it opens on. The areas are what the displays there are now leave free, the main one first
export function placeOn(saved: Place | null, areas: Box[]): Place {
  const area =
    saved &&
    areas.find(
      (a) =>
        Math.min(saved.x + saved.width, a.x + a.width) - Math.max(saved.x, a.x) >= GRIP.width &&
        saved.y >= a.y &&
        saved.y + GRIP.height <= a.y + a.height,
    );
  if (area)
    return {
      ...saved,
      width: Math.min(saved.width, area.width),
      height: Math.min(saved.height, area.height),
    };
  const [main] = areas;
  const width = Math.min(saved?.width ?? SIZE.width, main.width);
  const height = Math.min(saved?.height ?? SIZE.height, main.height);
  return {
    x: Math.round(main.x + (main.width - width) / 2),
    y: Math.round(main.y + (main.height - height) / 2),
    width,
    height,
    maximized: saved?.maximized ?? false,
  };
}
