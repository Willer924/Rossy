import { useId } from "react";
import type { Panel } from "./shared";

// Small illustrations, deliberately independent of live counts and receipt state.
export function PanelArt({ panel }: { panel: Panel }) {
  const id = useId();
  return (
    <svg aria-hidden="true" viewBox="0 0 88 76" fill="none" className="ov-art" strokeLinejoin="round" strokeLinecap="round">
      {panel === "handoff" && <>
        <defs>
          <linearGradient id={id} x1="0" x2="0.8" y1="0" y2="1">
            <stop stopColor="#eeeaff" /><stop offset="1" stopColor="#aaa1eb" />
          </linearGradient>
        </defs>
        <path d="M9 32 40 9Q44 6 48 9L79 32V63Q79 68 74 68H14Q9 68 9 63Z" fill="#9388e0" stroke="#7f74c6" />
        <g transform="rotate(-8 42 34)">
          <rect x="19" y="9" width="50" height="54" rx="4" fill="#faf9ff" stroke="#c6c0ea" />
          <path d="M26 26h32m-32 5h35m-35 5h21" stroke="#cdc8e9" strokeWidth="2"/>
          <path d="M26 18h10" stroke="#6456c0" strokeWidth="2.5"/>
        </g>
        <path d="m9 32 35 22 35-22v31q0 5-5 5H14q-5 0-5-5Z" fill={`url(#${id})`} stroke="#aaa1eb"/>
        <path d="m11 66 29-19q4-3 8 0l29 19q-1 2-4 2H15q-3 0-4-2Z" fill="#dcd7ff" stroke="#bab2ee"/>
        <circle cx="44" cy="50" r="10" fill="#da6936" stroke="#fde4ca" strokeWidth="1.5"/>
        <rect x="40" y="49" width="8" height="6" rx="1" stroke="white" strokeWidth="1.5"/>
        <path d="M41.5 49v-1.8a2.5 2.5 0 0 1 5 0V49" stroke="white" strokeWidth="1.5"/>
      </>}
      {panel === "versions" && <>
        <g strokeWidth="2">
          <path d="M16 26C44 26 37 14 67 14" stroke="var(--color-done)"/>
          <path d="M16 26C45 26 34 38 67 38" stroke="var(--color-ink-3)" strokeDasharray="3 4"/>
          <path d="M16 51C44 51 37 62 67 62" stroke="var(--color-wait)"/>
        </g>
        <rect x="5" y="17" width="20" height="18" rx="5" fill="var(--color-done)"/>
        <rect x="5" y="42" width="20" height="18" rx="5" fill="var(--color-wait)"/>
        <circle cx="71" cy="14" r="8" fill="var(--color-done)"/>
        <circle cx="71" cy="38" r="8" fill="var(--color-ink-3)"/>
        <circle cx="71" cy="62" r="8" fill="var(--color-wait)"/>
        <path d="M11 24h8M11 28h5M11 49h8M11 53h5M67 14l3 3 5-6M68 62h6M68 38h6" stroke="var(--color-surface)" strokeWidth="1.7"/>
      </>}
      {panel === "acceptance" && <>
        <defs>
          <clipPath id={id}><rect x="4" y="6" width="80" height="64" rx="10"/></clipPath>
        </defs>
        <g clipPath={`url(#${id})`}>
          <path fill="#ffdfba" d="M0 0h88v76H0z"/>
          <circle cx="65" cy="27" r="11" fill="#fff6da"/>
          <path fill="#f0a888" d="M0 47 31 33l17 8 19-4 21-6v27H0Z"/>
          <path fill="#7abbb8" d="M0 46h88v32H0z"/>
          <path fill="#409592" d="M0 56q20-5 45 0t43 0v20H0z"/>
          <path stroke="#d4faf1" strokeWidth="1.5" d="M9 53h15m30-3h12m-7 11h17M23 63h21"/>
          <path d="M27 51h29l-6 6H34Z" fill="#81432f"/>
          <path d="M40 22v30" stroke="#735451" strokeWidth="1.5"/>
          <path d="M38 22 25 48h13Z" fill="#fffdf6"/>
          <path d="M42 28v20h13Z" fill="#d66b47"/>
          <path d="m11 19 18-6-7 11-3-5Z" fill="#fff" stroke="#bf865e"/>
        </g>
      </>}
      {panel === "review" && <>
        <path d="M44 63V50C44 40 23 48 23 31M44 63V50C44 40 65 48 65 31" stroke="var(--color-id-rose)" strokeWidth="2"/>
        <circle cx="44" cy="62" r="5" fill="var(--color-id-rose)"/>
        <g transform="rotate(-9 23 24)">
          <rect x="6" y="7" width="34" height="32" rx="7" fill="#e9e4fa" stroke="#675796"/>
          <path d="M17 30l6-14 6 14M19 25h8" stroke="#675796" strokeWidth="2"/>
        </g>
        <g transform="rotate(8 65 24)">
          <rect x="48" y="7" width="34" height="32" rx="7" stroke="#a04b67" fill="#f8e2e7"/>
          <path d="M60 16h5a3.5 3.5 0 010 7h-5 6a3.5 3.5 0 010 7h-6z" stroke="#a04b67" strokeWidth="2"/>
        </g>
      </>}
    </svg>
  );
}
