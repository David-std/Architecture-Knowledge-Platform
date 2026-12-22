import { Mark } from "./mark";

/** The product's name: its mark, its modular letters and what this node is. */
export function Brand() {
  return (
    <span className="brand">
      <Mark />
      <span className="visually-hidden">AKP</span>
      <svg
        width="60"
        height="21"
        viewBox="0 0 58 20"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
      >
        {/* Modular A */}
        <rect x="0" y="4" width="4.5" height="16" rx="1" fill="#181615" />
        <rect x="11.5" y="4" width="4.5" height="16" rx="1" fill="#a83a16" />
        <rect x="0" y="0" width="16" height="4.5" rx="1" fill="#181615" />
        <rect x="4" y="10" width="8" height="3" rx="0.5" fill="#c9882f" />

        {/* Modular K */}
        <rect x="21" y="0" width="4.5" height="20" rx="1" fill="#181615" />
        <polygon points="25.5,11 31.5,1.5 37,1.5 28.5,12" fill="#c9882f" />
        <polygon points="27,10 37,20 31.5,20 23.5,12" fill="#a83a16" />
        <rect x="24" y="9.5" width="3" height="3" rx="0.5" fill="#44403c" />

        {/* Modular P */}
        <rect x="42" y="0" width="4.5" height="20" rx="1" fill="#181615" />
        <rect x="45" y="0" width="13" height="4.5" rx="1" fill="#a83a16" />
        <rect x="53.5" y="3" width="4.5" height="8.5" rx="1" fill="#181615" />
        <rect x="45" y="8.5" width="10" height="3.5" rx="0.5" fill="#c9882f" />
      </svg>
      <span className="brand-tag" aria-hidden="true">
        CORE
      </span>
    </span>
  );
}
