/** The console's line icons, on one 24-unit grid with one stroke. */
const PATHS = {
  home: "M4 11l8-7 8 7v9h-5v-6H9v6H4z",
  review: "M7 3h7l4 4v14H7zM14 3v4h4M10 14.5l2 2 3.5-4",
  decision: "M6 4v16M6 8h9a3 3 0 0 0 3-3V4M6 16h9a3 3 0 0 1 3 3v1",
  key: "M8 15.5a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM12 11.5h9M17.5 11.5v3.5M21 11.5v2.5",
  ask: "M4 5h16v11H11l-4 4v-4H4zM8.5 10.5h7",
  base: "M12 3l9 5-9 5-9-5zM3 12.5l9 5 9-5M3 17l9 5 9-5",
  relations:
    "M6 8.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zM18 11.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zM9 20.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zM8.4 6.8l7.2 1.6M6.6 8.4l1.8 7.2M16.4 11l-5.8 5.4",
  code: "M8 7.5L3.5 12 8 16.5M16 7.5l4.5 4.5-4.5 4.5M13.5 5l-3 14",
  processing: "M20 12a8 8 0 1 1-2.6-5.9M20 3v4.5h-4.5",
  agent:
    "M5 9h14v10H5zM12 9V5M12 5h.01M9.5 13.5v1.5M14.5 13.5v1.5M2.5 13v3M21.5 13v3",
  help: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM9.7 9.5a2.4 2.4 0 1 1 3.5 2.1c-.8.4-1.2.9-1.2 1.9M12 16.8v.2",
  people:
    "M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM2.5 20c.4-3.6 3-5.5 6.5-5.5s6.1 1.9 6.5 5.5M16 4.5a3.5 3.5 0 0 1 0 6.2M18 14.8c2 .7 3.2 2.5 3.5 5.2",
  policy:
    "M12 3l8 3v6c0 4.5-3.2 7.6-8 9-4.8-1.4-8-4.5-8-9V6zM9 12l2.2 2.2L15.5 10",
  space: "M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z",
  health: "M3 12h4l2.5-6 4.5 12 2.5-6H21",
  quality: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM8.5 12.3l2.5 2.5 4.5-5",
  evaluation:
    "M9 3h6M10 3v6L4.5 19a1.5 1.5 0 0 0 1.3 2h12.4a1.5 1.5 0 0 0 1.3-2L14 9V3M7.5 15h9",
  audit: "M5 4h14v16H5zM8.5 8.5h7M8.5 12h7M8.5 15.5h4",
  model:
    "M7 7h10v10H7zM10 3v4M14 3v4M10 17v4M14 17v4M3 10h4M3 14h4M17 10h4M17 14h4",
  profile: "M4 6h10M18 6h2M4 12h3M11 12h9M4 18h9M17 18h3M14 4v4M7 10v4M13 16v4",
  connector: "M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-12 0zM12 17v4",
  ticket: "M3 7h18v3.5a1.5 1.5 0 0 0 0 3V17H3v-3.5a1.5 1.5 0 0 0 0-3zM14 7v10",
  settings: "M4 7h9M17 7h3M4 17h3M11 17h9M15 4.8v4.4M9 14.8v4.4",
  add: "M12 5v14M5 12h14",
  less: "M5 12h14",
  fit: "M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5",
  list: "M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01",
  folder: "M3 6h6.5l2 2.5H21V19H3z",
  copy: "M9 9h11v11H9zM15 9V4H4v11h5",
  close: "M6 6l12 12M18 6L6 18",
  save: "M12 4v11M7.5 11l4.5 4.5 4.5-4.5M5 20h14",
  record: "M4 5h16v14H4zM8 9.5h8M8 13h8M8 16h4",
  calendar: "M4 6h16v14H4zM4 10.5h16M8.5 3.5V8M15.5 3.5V8",
  previous: "M14.5 6L8.5 12l6 6",
  next: "M9.5 6l6 6-6 6",
  globe:
    "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM3.5 9.5h17M3.5 14.5h17M12 3c-2.6 2.6-3.8 5.6-3.8 9s1.2 6.4 3.8 9c2.6-2.6 3.8-5.6 3.8-9S14.6 5.6 12 3z",
  open: "M8 16L17 7M9.5 7H17v7.5",
  search: "M10.5 17a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13zM20 20l-4.8-4.8",
  back: "M15 6l-6 6 6 6",
  undo: "M8 5L4 9l4 4M4 9h10a5 5 0 0 1 0 10H9",
  updown: "M8 10l4-4 4 4M8 14l4 4 4-4",
  menu: "M4 7h16M4 12h16M4 17h16",
  source: "M7 3h7l4 4v14H7zM14 3v4h4",
  draft: "M4 20h4L19 9l-4-4L4 16zM13 7l4 4",
  approved: "M5 12.5l4.5 4.5L19 7.5",
  waiting: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7.5V12l3 2",
  alert: "M12 4L2.8 20h18.4zM12 10v4.5M12 17.2v.3",
  stop: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM8.5 8.5l7 7M15.5 8.5l-7 7",
  dot: "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z",
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 16 }: { name: IconName; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={PATHS[name]} />
    </svg>
  );
}
