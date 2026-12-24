import { expect, test } from 'vitest';
import { placeOn } from '../../../src/backend/adapters/electron/place';

const main = { x: 0, y: 25, width: 1512, height: 920 };
const beside = { x: 1512, y: 0, width: 2560, height: 1440 };
const left = { x: 1700, y: 100, width: 1200, height: 900, maximized: false };

test('the window opens where it was left, on any display that is still there', () => {
  expect(placeOn(left, [main, beside])).toEqual(left);
  expect(placeOn({ ...left, maximized: true }, [main, beside])).toEqual({ ...left, maximized: true });
  // Hanging over an edge is how some leave it, as long as the title bar can still be caught
  const over = { ...left, x: 1300 };
  expect(placeOn(over, [main])).toEqual(over);
});

test('with its display gone, or its title bar out of reach, it opens in the middle of the main one at its size', () => {
  const middle = { x: 156, y: 35, width: 1200, height: 900, maximized: false };
  expect(placeOn(left, [main])).toEqual(middle);
  expect(placeOn({ ...left, x: 100, y: -400 }, [main])).toEqual(middle);
  expect(placeOn({ ...left, x: 100, y: 930 }, [main])).toEqual(middle);
});

test('it is never larger than the display, on a first start as after the display shrank', () => {
  expect(placeOn(null, [main])).toEqual({ x: 0, y: 35, width: 1512, height: 900, maximized: false });
  expect(placeOn({ x: 0, y: 25, width: 3000, height: 2000, maximized: false }, [main])).toEqual({
    x: 0,
    y: 25,
    width: 1512,
    height: 920,
    maximized: false,
  });
});
