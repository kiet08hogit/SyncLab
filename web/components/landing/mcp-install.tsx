"use client";

import { useEffect, useState } from "react";
import { Check, Copy } from "lucide-react";
import styles from "./landing.module.css";

const COMMAND = "npx -y @synclab/mcp";

export function McpInstall() {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1600);
    return () => window.clearTimeout(timer);
  }, [copied]);

  return (
    <div className={styles.install} data-mcp-install>
      <div className={styles.installBar}>
        <span className={styles.installPrompt} aria-hidden>$</span>
        <code>{COMMAND}</code>
        <button
          type="button"
          className={styles.installCopy}
          aria-label={copied ? "Copied" : "Copy install command"}
          onClick={() => navigator.clipboard.writeText(COMMAND).then(() => setCopied(true), () => {})}
        >
          {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
        </button>
      </div>
      <p className={styles.installNote}>
        <span className={styles.soon}>Coming soon</span>
        SyncLab as an MCP server for Cursor, Claude Code, and other MCP clients.
      </p>
    </div>
  );
}
