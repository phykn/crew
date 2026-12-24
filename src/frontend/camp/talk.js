// What two people by the fire say to each other: a line, and its answer under the same key with '.re'. Some fit any hour,
// some the user's clock, so a camp at midnight does not plan lunch, and some follow what the crew just went through
const ANY = ['camp.fire', 'camp.seat', 'camp.owl', 'camp.read', 'camp.stiff', 'camp.stars'];
const HOURS = {
  morning: ['camp.morning1', 'camp.morning2'],
  day: ['camp.day1', 'camp.day2'],
  evening: ['camp.evening1', 'camp.evening2'],
  night: ['camp.night1', 'camp.night2'],
};
export const NEWS = {
  report: ['camp.report1', 'camp.report2'],
  failed: ['camp.failed1', 'camp.failed2'],
  rework: ['camp.rework1'],
};
export function smallTalk(hour) {
  if (hour >= 5 && hour < 11) return HOURS.morning;
  if (hour >= 11 && hour < 17) return HOURS.day;
  if (hour >= 17 && hour < 22) return HOURS.evening;
  return HOURS.night;
}

// The next exchange, never the one before it; news is talked about once, before anything else
export function nextTalk(hour, last, scene) {
  const list = (NEWS[scene] ?? [...ANY, ...smallTalk(hour)]).filter((key) => key !== last);
  return list[Math.floor(Math.random() * list.length)];
}
