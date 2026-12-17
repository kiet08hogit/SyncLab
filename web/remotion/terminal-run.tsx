import { useState, type CSSProperties, type ReactNode } from "react";
import { AbsoluteFill, Sequence, cancelRender, continueRender, delayRender, interpolate, useCurrentFrame } from "remotion";

import sans from "../fonts/geist-latin.woff2";
import mono from "../fonts/jetbrains-mono-latin-400.woff2";

export const TERMINAL_FPS = 30;
export const TERMINAL_FRAMES = 660;
export const TERMINAL_WIDTH = 1920;
export const TERMINAL_HEIGHT = 800;

const SCENE = TERMINAL_FRAMES / 5;

const GROUND = "#101115";
const PANEL = "#15171c";
const RULE = "#262930";
const BLUE = "#8aa2ff";
const BLUE_DEEP = "#365eff";
const INK = "#f2f3f5";
const MUTED = "#9aa0ab";
const DIM = "#5d6270";
const OK = "#3dce8e";

const SANS = "Geist, ui-sans-serif, system-ui, sans-serif";
const MONO = "JetBrains Mono, ui-monospace, monospace";

function useFonts() {
  const [handle] = useState(() => {
    const id = delayRender("fonts");
    const faces = [
      new FontFace("Geist", `url(${sans}) format("woff2")`, { weight: "100 900" }),
      new FontFace("JetBrains Mono", `url(${mono}) format("woff2")`),
    ];
    Promise.all(faces.map((face) => face.load())).then((loaded) => {
      loaded.forEach((face) => document.fonts.add(face));
      continueRender(id);
    }, cancelRender);
    return id;
  });
  return handle;
}

function clamp(frame: number, input: number[], output: number[]) {
  return interpolate(frame, input, output, { extrapolateLeft: "clamp", extrapolateRight: "clamp" });
}

function Spinner({ frame, size, color = BLUE }: { frame: number; size: number; color?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" style={{ transform: `rotate(${frame * 12}deg)`, flex: "none" }}>
      <circle cx="12" cy="12" r="9" fill="none" stroke={color} strokeOpacity={0.25} strokeWidth="3" />
      <circle cx="12" cy="12" r="9" fill="none" stroke={color} strokeWidth="3" strokeDasharray="20 60" strokeLinecap="round" />
    </svg>
  );
}

function Check({ size }: { size: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" style={{ flex: "none" }}>
      <circle cx="12" cy="12" r="11" fill={OK} />
      <path d="M7 12.5l3.2 3.2L17 9" fill="none" stroke={GROUND} strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function stripes(color: string, deep: string) {
  return `repeating-linear-gradient(-45deg, ${color} 0 14px, ${deep} 14px 26px)`;
}

/* Camera: one flat surface tilted back and turned so rows climb to the right, drifting along the rows. */
function Camera({ drift, children }: { drift: [number, number]; children: ReactNode }) {
  return (
    <div
      style={{
        position: "absolute",
        left: "50%",
        top: "50%",
        width: 3400,
        height: 2000,
        marginLeft: -1700,
        marginTop: -1000,
        transform: `rotateX(54deg) rotateZ(-27deg) scale(1.25) translate(${drift[0] + 120}px, ${drift[1] + 360}px)`,
        transformStyle: "preserve-3d",
      }}
    >
      <div style={{ position: "absolute", inset: 0, background: PANEL, borderRadius: 28, overflow: "hidden" }}>{children}</div>
    </div>
  );
}

const SHARP_MASK = "radial-gradient(ellipse 46% 52% at 44% 26%, #000 0%, #000 45%, transparent 100%)";
const NEAR_MASK = "linear-gradient(172deg, transparent 0% 50%, #000 78%)";

/* Depth of field: the same surface three times, sharp in a band through the upper middle, soft far away, very soft up close. */
function Lens({ children }: { children: ReactNode }) {
  const layer = (blur: number, mask?: string): CSSProperties => ({
    position: "absolute",
    inset: 0,
    perspective: 1300,
    perspectiveOrigin: "50% 20%",
    filter: blur ? `blur(${blur}px)` : undefined,
    WebkitMaskImage: mask,
    maskImage: mask,
  });
  return (
    <>
      <div style={layer(4)}>{children}</div>
      <div style={layer(0, SHARP_MASK)}>{children}</div>
      <div style={layer(18, NEAR_MASK)}>{children}</div>
    </>
  );
}

function Scene({ from: start, drift, render }: { from: number; drift: [number, number, number, number]; render: (frame: number) => ReactNode }) {
  return (
    <Sequence from={start} durationInFrames={SCENE} layout="none">
      <SceneBody drift={drift} render={render} />
    </Sequence>
  );
}

function SceneBody({ drift, render }: { drift: [number, number, number, number]; render: (frame: number) => ReactNode }) {
  const frame = useCurrentFrame();
  const x = interpolate(frame, [0, SCENE], [drift[0], drift[2]]);
  const y = interpolate(frame, [0, SCENE], [drift[1], drift[3]]);
  return (
    <AbsoluteFill>
      <Lens>
        <Camera drift={[x, y]}>{render(frame)}</Camera>
      </Lens>
    </AbsoluteFill>
  );
}

/* 1. CLI: installing the MCP server. */
const LOG = [
  { at: 0, kind: "prompt", text: "npx -y @synclab/mcp" },
  { at: 4, kind: "head", text: "synclab-mcp v0.4.2" },
  { at: 10, kind: "step", text: "Resolving @synclab/mcp@latest" },
  { at: 18, kind: "step", text: "@synclab/mcp@0.4.2 installed" },
  { at: 28, kind: "step", text: "Added to Cursor (~/.cursor/mcp.json)" },
  { at: 38, kind: "step", text: "Added to Claude Code (~/.claude.json)" },
  { at: 50, kind: "step", text: "Watching 7 sources across 2 providers" },
  { at: 64, kind: "live", text: "Listening on stdio" },
];

function Install(frame: number) {
  return (
    <div style={{ padding: "140px 0 0 1160px", fontFamily: MONO, fontSize: 58, lineHeight: 1 }}>
      <div style={{ display: "flex", gap: 40, color: DIM, fontFamily: SANS, fontSize: 40, marginBottom: 60 }}>
        <span style={{ color: INK }}>Terminal</span>
        <span>Output</span>
        <span>Problems</span>
      </div>
      {LOG.map((line, index) => {
        if (frame < line.at) return null;
        if (line.kind === "prompt") {
          return (
            <div key={line.text} style={{ height: 120, whiteSpace: "nowrap" }}>
              <span style={{ color: DIM }}>~/harbor/api </span>
              <span style={{ color: BLUE }}>$ </span>
              <span style={{ color: INK }}>{line.text}</span>
            </div>
          );
        }
        const last = index === LOG.length - 1 || frame < LOG[index + 1].at;
        const mark = line.kind === "head" ? MUTED : line.kind === "live" ? BLUE : OK;
        return (
          <div key={line.text} style={{ display: "flex", alignItems: "center", height: 104, whiteSpace: "nowrap" }}>
            <span style={{ position: "relative", width: 90, height: "100%", flex: "none" }}>
              <span style={{ position: "absolute", left: 21, top: 0, bottom: 0, width: 3, background: RULE }} />
              <span
                style={{ position: "absolute", left: 10, top: 41, width: 24, height: 24, background: mark, transform: "rotate(45deg)", borderRadius: 3 }}
              />
            </span>
            <span style={{ color: line.kind === "head" ? INK : MUTED }}>{line.text}</span>
            {last && line.kind === "live" && Math.floor(frame / 8) % 2 === 0 ? (
              <span style={{ width: 32, height: 62, marginLeft: 20, background: MUTED }} />
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

/* 2. A job's trace: stage tree on the left, waterfall on the right. */
const STAGES = [
  { name: "Clone", start: 0, seconds: 4.2 },
  { name: "Changelog", start: 4.2, seconds: 2.8 },
  { name: "Install", start: 7.0, seconds: 31.6 },
  { name: "Baseline", start: 38.6, seconds: 48.3 },
  { name: "Upgrade", start: 86.9, seconds: 6.1 },
  { name: "Refactor", start: 93.0, seconds: 41.7 },
  { name: "Test", start: 134.7, seconds: 52.4 },
  { name: "Pull request", start: 187.1, seconds: 3.9 },
];
const PX_PER_SECOND = 11;

function Trace(frame: number) {
  const clock = clamp(frame, [0, SCENE - 6], [62, 172]);
  return (
    <div style={{ padding: "200px 0 0 1060px", fontFamily: SANS }}>
      <div style={{ display: "flex", alignItems: "center", height: 100, fontSize: 40, color: DIM }}>
        <span style={{ display: "flex", alignItems: "center", gap: 18, width: 620, color: BLUE }}>
          <span style={{ width: 18, height: 18, borderRadius: 99, background: BLUE }} />
          Live
        </span>
        {["0ms", "30s", "1m", "1m 30s", "2m", "2m 30s", "3m"].map((tick) => (
          <span key={tick} style={{ width: 30 * PX_PER_SECOND, fontFamily: MONO }}>
            {tick}
          </span>
        ))}
      </div>
      <div style={{ display: "flex", alignItems: "center", height: 130, borderTop: `2px solid ${RULE}`, fontSize: 48, color: INK }}>
        <span style={{ width: 620, fontFamily: MONO, fontSize: 44 }}>job_7Hk2mQ</span>
        <span style={{ fontFamily: MONO, fontSize: 40, color: DIM }}>stripe 17.4.0 · harbor/api</span>
      </div>
      {STAGES.map((stage) => {
        const elapsed = Math.max(0, Math.min(stage.seconds, clock - stage.start));
        const done = elapsed >= stage.seconds;
        const running = elapsed > 0 && !done;
        return (
          <div key={stage.name} style={{ display: "flex", alignItems: "center", height: 130, borderTop: `2px solid ${RULE}` }}>
            <span style={{ display: "flex", alignItems: "center", gap: 26, width: 620, paddingLeft: 56, fontSize: 46, color: elapsed > 0 ? INK : DIM }}>
              {done ? <Check size={40} /> : running ? <Spinner frame={frame} size={40} /> : <span style={{ width: 40 }} />}
              {stage.name}
            </span>
            <span style={{ position: "relative", height: 66 }}>
              {elapsed > 0 ? (
                <span
                  style={{
                    position: "absolute",
                    left: stage.start * PX_PER_SECOND,
                    top: 0,
                    height: 66,
                    width: Math.max(elapsed * PX_PER_SECOND, 130),
                    borderRadius: 12,
                    background: stripes(done ? "#3a3e48" : BLUE_DEEP, done ? "#2c2f37" : "#2a46c2"),
                    backgroundPosition: `${frame * 1.5}px 0`,
                    display: "flex",
                    alignItems: "center",
                    paddingLeft: 20,
                    fontFamily: MONO,
                    fontSize: 36,
                    color: INK,
                    whiteSpace: "nowrap",
                  }}
                >
                  {elapsed.toFixed(1)}s
                </span>
              ) : null}
            </span>
          </div>
        );
      })}
    </div>
  );
}

/* 3. Jobs table. */
const JOBS = [
  { id: "job_7Hk2mQ", name: "stripe", version: "17.4.0", repo: "harbor/api", at: "Dec 17, 2026, 8:29:14 AM", took: "3m 11s", live: true },
  { id: "job_6Fd9pL", name: "openai", version: "5.8.2", repo: "harbor/api", at: "Dec 17, 2026, 8:12:40 AM", took: "2m 41s", live: false },
  { id: "job_5Rt3vN", name: "@anthropic-ai/sdk", version: "0.52.0", repo: "harbor/worker", at: "Dec 17, 2026, 7:58:03 AM", took: "3m 02s", live: false },
  { id: "job_4Wq8kZ", name: "gpt-4o", version: "openai", repo: "harbor/api", at: "Dec 16, 2026, 6:44:51 PM", took: "4m 27s", live: false },
  { id: "job_3Nb6sY", name: "zod", version: "4.1.5", repo: "harbor/web", at: "Dec 16, 2026, 2:17:36 PM", took: "1m 58s", live: false },
  { id: "job_2Lc4hX", name: "next", version: "16.0.1", repo: "harbor/web", at: "Dec 16, 2026, 11:05:22 AM", took: "5m 13s", live: false },
  { id: "job_1Jp7dW", name: "@prisma/client", version: "7.9.1", repo: "harbor/worker", at: "Dec 15, 2026, 4:39:08 PM", took: "2m 36s", live: false },
];

function Jobs(frame: number) {
  const cols = "380px 620px 420px 400px 760px 1fr";
  const finished = frame > 96;
  return (
    <div style={{ padding: "240px 0 0 900px", fontFamily: SANS }}>
      <div style={{ display: "grid", gridTemplateColumns: cols, color: DIM, fontSize: 40, fontWeight: 500, paddingBottom: 36 }}>
        <span>ID</span>
        <span>Migration</span>
        <span>Repository</span>
        <span>Status</span>
        <span>Started</span>
        <span>Duration</span>
      </div>
      {JOBS.map((job) => {
        const running = job.live && !finished;
        return (
          <div
            key={job.id}
            style={{ display: "grid", gridTemplateColumns: cols, alignItems: "center", height: 140, borderTop: `2px solid ${RULE}`, fontSize: 48, color: INK }}
          >
            <span style={{ fontFamily: MONO, fontSize: 42, color: MUTED }}>{job.id}</span>
            <span style={{ display: "flex", alignItems: "baseline", gap: 18, whiteSpace: "nowrap" }}>
              {job.name}
              <span style={{ fontFamily: MONO, fontSize: 38, color: DIM }}>{job.version}</span>
            </span>
            <span style={{ color: MUTED }}>{job.repo}</span>
            <span style={{ display: "flex", alignItems: "center", gap: 22, color: running ? BLUE : OK }}>
              {running ? <Spinner frame={frame} size={44} /> : <Check size={44} />}
              {running ? "Running" : "Completed"}
            </span>
            <span style={{ fontFamily: MONO, fontSize: 40, color: DIM }}>{job.at}</span>
            <span style={{ fontFamily: MONO, fontSize: 40, color: DIM }}>{running ? "-" : job.took}</span>
          </div>
        );
      })}
    </div>
  );
}

/* 4. Watched sources. */
const SOURCES = [
  { provider: "OpenAI", kind: "Spec", url: "github.com/openai/openai-openapi", checked: "2m ago" },
  { provider: "OpenAI", kind: "Deprecations", url: "developers.openai.com/api/docs/deprecations", checked: "2m ago" },
  { provider: "OpenAI", kind: "Release notes", url: "developers.openai.com/api/docs/changelog", checked: "2m ago" },
  { provider: "OpenAI", kind: "SDK changelog", url: "github.com/openai/openai-node", checked: "2m ago" },
  { provider: "Anthropic", kind: "Deprecations", url: "platform.claude.com/docs/en/about-claude/model-deprecations", checked: "14m ago" },
  { provider: "Anthropic", kind: "Release notes", url: "platform.claude.com/docs/en/release-notes/overview", checked: "14m ago" },
  { provider: "Anthropic", kind: "SDK changelog", url: "github.com/anthropics/anthropic-sdk-typescript", checked: "14m ago" },
];

function Watched() {
  const cols = "380px 480px 1300px 1fr";
  return (
    <div style={{ padding: "220px 0 0 1000px", fontFamily: SANS }}>
      <div style={{ display: "grid", gridTemplateColumns: cols, color: DIM, fontSize: 40, fontWeight: 500, paddingBottom: 36 }}>
        <span>Provider</span>
        <span>Kind</span>
        <span>Source</span>
        <span>Last checked</span>
      </div>
      {SOURCES.map((row) => (
        <div
          key={row.url}
          style={{ display: "grid", gridTemplateColumns: cols, alignItems: "center", height: 140, borderTop: `2px solid ${RULE}`, fontSize: 48, color: INK }}
        >
          <span style={{ fontWeight: 500 }}>{row.provider}</span>
          <span style={{ color: MUTED }}>{row.kind}</span>
          <span style={{ fontFamily: MONO, fontSize: 40, color: MUTED, whiteSpace: "nowrap" }}>{row.url}</span>
          <span style={{ fontFamily: MONO, fontSize: 40, color: DIM }}>{row.checked}</span>
        </div>
      ))}
    </div>
  );
}

/* 5. Branches the jobs pushed. */
const BRANCHES = [
  { name: "synclab/stripe-17-4-0", pr: "#214", state: "Open", at: "Just now" },
  { name: "synclab/openai-5-8-2", pr: "#213", state: "Open", at: "17m ago" },
  { name: "synclab/anthropic-ai-sdk-0-52-0", pr: "#212", state: "Merged", at: "31m ago" },
  { name: "synclab/api-openai-gpt-4o-3f9c2a1b", pr: "#209", state: "Merged", at: "14h ago" },
  { name: "synclab/zod-4-1-5", pr: "#207", state: "Merged", at: "18h ago" },
  { name: "synclab/next-16-0-1", pr: "#205", state: "Merged", at: "21h ago" },
];

function Branches(frame: number) {
  const cols = "1240px 260px 360px 1fr";
  const typed = "synclab/".slice(0, Math.max(0, Math.floor((frame - 20) / 4)));
  return (
    <div style={{ padding: "200px 0 0 1060px", fontFamily: SANS }}>
      <div style={{ fontSize: 52, fontWeight: 500, color: INK, marginBottom: 40 }}>Branches</div>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          width: 1100,
          height: 100,
          padding: "0 34px",
          marginBottom: 40,
          border: `2px solid ${RULE}`,
          borderRadius: 16,
          fontFamily: MONO,
          fontSize: 40,
          color: typed ? INK : DIM,
        }}
      >
        {typed || "Search branch name"}
        {typed && Math.floor(frame / 8) % 2 === 0 ? <span style={{ width: 4, height: 50, marginLeft: 6, background: INK }} /> : null}
      </div>
      <div style={{ display: "grid", gridTemplateColumns: cols, color: DIM, fontSize: 40, fontWeight: 500, paddingBottom: 36 }}>
        <span>Branch</span>
        <span>PR</span>
        <span>State</span>
        <span>Updated</span>
      </div>
      {BRANCHES.map((row) => (
        <div
          key={row.name}
          style={{ display: "grid", gridTemplateColumns: cols, alignItems: "center", height: 140, borderTop: `2px solid ${RULE}`, fontSize: 48, color: INK }}
        >
          <span style={{ fontFamily: MONO, fontSize: 44, whiteSpace: "nowrap" }}>{row.name}</span>
          <span style={{ fontFamily: MONO, fontSize: 42, color: MUTED }}>{row.pr}</span>
          <span style={{ display: "flex", alignItems: "center", gap: 20, color: row.state === "Open" ? OK : MUTED }}>
            <span style={{ width: 20, height: 20, borderRadius: 99, background: row.state === "Open" ? OK : DIM }} />
            {row.state}
          </span>
          <span style={{ fontFamily: MONO, fontSize: 40, color: DIM }}>{row.at}</span>
        </div>
      ))}
    </div>
  );
}

export function TerminalRun() {
  useFonts();
  return (
    <AbsoluteFill style={{ background: GROUND, overflow: "hidden" }}>
      <Scene from={0} drift={[0, 200, -160, -100]} render={Install} />
      <Scene from={SCENE} drift={[60, -40, -360, -140]} render={Trace} />
      <Scene from={SCENE * 2} drift={[-120, 120, -420, 60]} render={Jobs} />
      <Scene from={SCENE * 3} drift={[-40, 80, -340, 20]} render={Watched} />
      <Scene from={SCENE * 4} drift={[200, -100, -80, -160]} render={Branches} />
    </AbsoluteFill>
  );
}
