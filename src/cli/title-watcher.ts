/**
 * Title watcher — runs as a detached background process while the agent-view
 * TUI is blocked inside `attachSessionSync` (tmux attach is a synchronous
 * spawn that freezes the parent's event loop).
 *
 * Polls each claude session's transcript for `custom-title` changes. When the
 * title differs from what's stored, mirrors it back: updates SQLite + renames
 * the tmux window + forces a status-bar refresh, so `/rename` inside an
 * attached claude session is reflected within ~1s without requiring detach.
 *
 * Spawned as `av --watch-titles` and killed by the parent on detach.
 */

import { Storage, setStorage } from "@/core/storage"
import { runTmuxCommand } from "@/core/tmux"
import { getCustomTitle } from "@/core/claude"

const POLL_INTERVAL_MS = 1000

function shellSingleQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`
}

export async function watchTitles(): Promise<void> {
  const storage = new Storage()
  setStorage(storage)

  let stopped = false
  const stop = () => { stopped = true }
  process.on("SIGTERM", stop)
  process.on("SIGINT", stop)

  while (!stopped) {
    try {
      const sessions = storage.loadSessions()
      for (const session of sessions) {
        if (session.tool !== "claude") continue
        if (!session.tmuxSession) continue
        const claudeSessionId = session.toolData?.claudeSessionId
        if (typeof claudeSessionId !== "string") continue

        const customTitle = getCustomTitle(session.projectPath, claudeSessionId)
        if (!customTitle) continue
        if (customTitle === session.title) continue

        storage.updateSessionField(session.id, "title", customTitle)

        const target = shellSingleQuote(session.tmuxSession)
        const newName = shellSingleQuote(customTitle)
        try {
          await runTmuxCommand(`rename-window -t ${target} ${newName}`)
          await runTmuxCommand(`refresh-client -S -t ${target}`)
        } catch {
          // Tmux session may be gone — ignore
        }
      }
    } catch {
      // Don't let a transient error kill the watcher
    }

    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS))
  }

  storage.close()
}
