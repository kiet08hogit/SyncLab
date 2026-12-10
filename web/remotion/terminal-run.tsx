import { AbsoluteFill, cancelRender, continueRender, delayRender, Easing, interpolate, useCurrentFrame } from "remotion";
import { useState } from "react";

import mono from "../fonts/jetbrains-mono-latin-400.woff2";

export const TERMINAL_FPS = 30;
export const TERMINAL_FRAMES = 360;
export const TERMINAL_WIDTH = 1920;
export const TERMINAL_HEIGHT = 800;

const GROUND = "#121317";
const PANEL = "#18191e";
const BLUE = "#8aa2ff";
const OUTPUT_START = 24;

/** Illustrative job log. Uses the real pipeline phase names, not a recorded job. */
const OUTPUT: { phase: string; text: string }[] = [
  { phase: "api change", text: "model gpt-4o retired" },
  { phase: "prepare", text: "cloned acme/api, 2 call sites affected" },
  { phase: "test", text: "baseline 13 passed, no network" },
  { phase: "refactor", text: "gpt-4o -> gpt-4.1 in 2 files" },
  { phase: "test", text: "13/13 passed" },
  { phase: "validate", text: "passed" },
  { phase: "publish", text: "opened pull request #42" },
];
const LINE_GAP = 24;

function useMonoFont() {
  const [handle] = useState(() => {
    const id = delayRender("JetBrains Mono");
    const face = new FontFace("JetBrains Mono", `url(${mono}) format("woff2")`);
    face.load().then((loaded) => {
      document.fonts.add(loaded);
      continueRender(id);
    }, cancelRender);
    return id;
  });
  return handle;
}

export function TerminalRun() {
  useMonoFont();
  const frame = useCurrentFrame();
  const loopFade = interpolate(frame, [0, 12, TERMINAL_FRAMES - 24, TERMINAL_FRAMES], [0, 1, 1, 0], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });
  const drift = interpolate(frame, [OUTPUT_START, OUTPUT_START + OUTPUT.length * LINE_GAP], [0, -50], { extrapolateLeft: "clamp", extrapolateRight: "clamp", easing: Easing.inOut(Easing.cubic) });

  return (
    <AbsoluteFill style={{ background: GROUND, overflow: "hidden", perspective: 1800 }}>
      <div
        style={{
          position: "absolute",
          left: 120,
          top: 150,
          width: 2400,
          height: 1500,
          background: PANEL,
          border: "2px solid #2a2c33",
          borderRadius: 18,
          fontFamily: "JetBrains Mono, monospace",
          fontVariantLigatures: "none",
          color: "#d7d8dc",
          transform: `translateY(${drift}px) rotateX(40deg) rotateZ(-11deg)`,
          transformOrigin: "30% 0%",
          opacity: loopFade,
        }}
      >
        <div style={{ padding: "52px 64px", fontSize: 40, lineHeight: 1.6 }}>
          <div style={{ color: "#6b6e78" }}>
            <span style={{ color: BLUE }}>synclab</span> job #42 acme/api
          </div>
          {OUTPUT.map((line, index) => {
            const at = OUTPUT_START + index * LINE_GAP;
            const shown = interpolate(frame, [at, at + 6], [0, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });
            if (shown === 0) return null;
            return (
              <div key={index} style={{ display: "flex", alignItems: "center", gap: 24, opacity: shown, transform: `translateY(${(1 - shown) * -8}px)`, whiteSpace: "pre" }}>
                <svg width="42" height="42" viewBox="0 0 24 24" fill="none" stroke={BLUE} strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                  <path d="M5 12.5l4.5 4.5L19 7.5" />
                </svg>
                <span style={{ color: "#f4f4f5" }}>{line.phase}</span>
                <span style={{ color: "#a4a6ad" }}>{line.text}</span>
              </div>
            );
          })}
        </div>
      </div>
    </AbsoluteFill>
  );
}
