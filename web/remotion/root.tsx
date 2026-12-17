import { Composition } from "remotion";

import { TerminalRun, TERMINAL_FPS, TERMINAL_FRAMES, TERMINAL_HEIGHT, TERMINAL_WIDTH } from "./terminal-run";

export function Root() {
  return (
    <Composition id="TerminalRun" component={TerminalRun} durationInFrames={TERMINAL_FRAMES} fps={TERMINAL_FPS} width={TERMINAL_WIDTH} height={TERMINAL_HEIGHT} />
  );
}
