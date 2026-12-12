/** One stroke icon set: 16px grid, 1.5 stroke, round caps. */
const PATHS = {
  today: 'M2.5 9.5h3l1 2h3l1-2h3M2.5 9.5 4.2 3.8a1 1 0 0 1 1-.8h5.6a1 1 0 0 1 1 .8l1.7 5.7v2.5a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1z',
  board: 'M3 2.5h2.5a.5.5 0 0 1 .5.5v10a.5.5 0 0 1-.5.5H3a.5.5 0 0 1-.5-.5V3a.5.5 0 0 1 .5-.5zM10.5 2.5H13a.5.5 0 0 1 .5.5v6a.5.5 0 0 1-.5.5h-2.5a.5.5 0 0 1-.5-.5V3a.5.5 0 0 1 .5-.5z',
  analytics: 'M2.5 13h11M4.5 13V8.5M8 13V4M11.5 13V6.5',
  settings: 'M8 10a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM13.2 9.6l.9.7-1.3 2.3-1.1-.4a4.6 4.6 0 0 1-1.4.8L10 14H7.4l-.3-1.1a4.6 4.6 0 0 1-1.4-.8l-1.1.4-1.3-2.3.9-.7a4.6 4.6 0 0 1 0-1.6l-.9-.7 1.3-2.3 1.1.4a4.6 4.6 0 0 1 1.4-.8L7.4 2H10l.3 1.1a4.6 4.6 0 0 1 1.4.8l1.1-.4 1.3 2.3-.9.7a4.6 4.6 0 0 1 0 1.6z',
  plus: 'M8 3v10M3 8h10',
  search: 'M7 12A5 5 0 1 0 7 2a5 5 0 0 0 0 10zM14 14l-3.5-3.5',
  external: 'M9.5 2.5h4v4M13.5 2.5 7.5 8.5M11.5 9.5v3a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1h3',
  back: 'M10 3 5 8l5 5',
  mail: 'M2.5 4.5a1 1 0 0 1 1-1h9a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1zM2.8 4.2 8 8.5l5.2-4.3',
  upload: 'M8 10.5V2.5M4.5 6 8 2.5 11.5 6M2.5 10.5v2a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1v-2',
  chevron: 'm6 4 4 4-4 4',
  user: 'M8 8a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zM3 13.5c.6-2.3 2.6-3.5 5-3.5s4.4 1.2 5 3.5',
  answers: 'M3 3.5h10a.5.5 0 0 1 .5.5v6.5a.5.5 0 0 1-.5.5H7l-3 2.5V11H3a.5.5 0 0 1-.5-.5V4a.5.5 0 0 1 .5-.5zM5.5 6.5h5M5.5 8.5h3',
  tools: 'M9.5 2.5a3.6 3.6 0 0 0-4.1 4.7l-3.1 3.1a1.8 1.8 0 0 0 2.5 2.5l3.1-3.1a3.6 3.6 0 0 0 4.7-4.1l-2.2 2.2-2.2-2.2z',
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 16 }: { name: IconName; size?: number }) {
  return (
    <svg className="icon" width={size} height={size} viewBox="0 0 16 16" aria-hidden="true">
      <path d={PATHS[name]} />
    </svg>
  );
}

/** The wordmark's tally: four strokes and a slash. */
export function Mark() {
  return (
    <svg className="mark" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M5 4v16M10 4v16M15 4v16M2 17 18 7" />
    </svg>
  );
}
