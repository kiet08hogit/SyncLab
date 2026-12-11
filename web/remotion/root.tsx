import { Composition } from "remotion";

import { TerminalRun, TERMINAL_FPS, TERMINAL_FRAMES, TERMINAL_HEIGHT, TERMINAL_WIDTH } from "./terminal-run";
import { WorkspaceWalkIn } from "./workspace-walk-in";
import { WORKSPACE_FRAMES, WORKSPACE_FPS, WORKSPACE_WIDTH, WORKSPACE_HEIGHT } from "../lib/workspace-camera";

export function Root() {
  return (
    <>
      <Composition id="WorkspaceWalkIn" component={WorkspaceWalkIn} durationInFrames={WORKSPACE_FRAMES} fps={WORKSPACE_FPS} width={WORKSPACE_WIDTH} height={WORKSPACE_HEIGHT} />
      <Composition id="TerminalRun" component={TerminalRun} durationInFrames={TERMINAL_FRAMES} fps={TERMINAL_FPS} width={TERMINAL_WIDTH} height={TERMINAL_HEIGHT} />
    </>
  );
}
