/** Sheet colours by what is inside: read, written, counted, shown or heard. */
const KINDS: ReadonlyArray<[test: RegExp, label: string, colour: string]> = [
  [/pdf/, "PDF", "#a83a16"],
  [/wordprocessing|msword/, "DOC", "#4a5d7a"],
  [/spreadsheet|csv|excel/, "XLS", "#1f6240"],
  [/presentation|powerpoint/, "PPT", "#9a5b12"],
  [/markdown/, "MD", "#231f1b"],
  [/html/, "HTML", "#7a4a2c"],
  [/^image\//, "IMG", "#6b5a86"],
  [/^audio\//, "AUD", "#5f5330"],
  [/^text\/|json|xml/, "TXT", "#6a6259"],
];

/** The sheet a file is: its kind can be told in a list without reading it. */
export function FileMark({
  mediaType,
  size = 38,
}: {
  mediaType: string | null | undefined;
  size?: number;
}) {
  const type = mediaType?.toLowerCase() ?? "";
  const [, label, colour] = KINDS.find(([test]) => test.test(type)) ?? [
    null,
    "",
    "#6a6259",
  ];
  return (
    <svg
      className="file-mark"
      width={size * 0.82}
      height={size}
      viewBox="0 0 41 50"
      aria-hidden="true"
    >
      <path
        d="M4 1h23l13 13v32a3 3 0 0 1-3 3H4a3 3 0 0 1-3-3V4a3 3 0 0 1 3-3z"
        fill="#ffffff"
        stroke="#d8cebe"
        strokeWidth="1.5"
      />
      <path d="M27 1v10a3 3 0 0 0 3 3h10z" fill={colour} opacity="0.22" />
      <path
        d="M8 20h18M8 25h12"
        stroke="#d8cebe"
        strokeWidth="2"
        strokeLinecap="round"
      />
      <rect x="1" y="31" width="39" height="13" fill={colour} />
      <text
        x="20.5"
        y="40.6"
        textAnchor="middle"
        fontSize="9"
        fontWeight="700"
        letterSpacing="0.4"
        fill="#ffffff"
      >
        {label}
      </text>
    </svg>
  );
}
