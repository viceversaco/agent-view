/**
 * Term-pane hide/unhide toggle.
 *
 * Bound to F12 in tmux.conf. Tmux has no native pane visibility — so we use
 * `break-pane -d` to move every non-claude pane out into a hidden detached
 * window, keyed by the source window's ID. Toggle re-runs `join-pane` to
 * restore them in the original layout (first below claude, second to the
 * right of the first), preserving shell state and command history.
 *
 * No-op when there are no term panes to hide and no hidden windows to
 * restore — so the keybind is always safe to mash.
 */

import { runTmuxCommand } from "@/core/tmux"

const HIDDEN_PREFIX = "__hidden_terms__"

export async function termToggle(): Promise<void> {
  const winId = (await runTmuxCommand("display-message -p '#{window_id}'")).trim()
  if (!winId) return

  // Source-window-keyed name so multiple windows can each have their own
  // independent hidden term stash without collision.
  const hiddenName = `${HIDDEN_PREFIX}${winId.replace(/^@/, "")}`

  const allWindowsRaw = (await runTmuxCommand("list-windows -a -F '#{window_id} #{window_name}'")).trim()
  const hiddenWindowIds = allWindowsRaw
    .split("\n")
    .map((line) => {
      const space = line.indexOf(" ")
      if (space === -1) return null
      return { id: line.slice(0, space), name: line.slice(space + 1) }
    })
    .filter((w): w is { id: string; name: string } => !!w && w.name === hiddenName)
    .map((w) => w.id)

  if (hiddenWindowIds.length > 0) {
    // Unhide: join each hidden pane back, recreating the original layout.
    for (let i = 0; i < hiddenWindowIds.length; i++) {
      const panes = (await runTmuxCommand(`list-panes -t '${winId}' -F '#{pane_id}'`))
        .trim()
        .split("\n")
        .filter(Boolean)

      // Match the spawn dimensions from Ctrl+T:
      //   1st split: -v -l 30% (bottom term takes 30% of window height)
      //   2nd split: -h (right term takes 50% of bottom by default)
      const splitFlag = i === 0 ? "-v -l '30%'" : "-h"
      // Target pane: first restore goes below claude (pane 0); second goes to
      // the right of the first restored term (last pane in the list).
      const targetPane = i === 0 ? panes[0] : panes[panes.length - 1]

      try {
        await runTmuxCommand(`join-pane ${splitFlag} -s '${hiddenWindowIds[i]}' -t '${targetPane}'`)
      } catch {
        // Hidden window may have died — keep going so partial restore still works
      }
    }
    return
  }

  // Hide: break every non-claude pane out into a detached hidden window.
  const panesRaw = (await runTmuxCommand(`list-panes -t '${winId}' -F '#{pane_id}'`)).trim()
  const panes = panesRaw.split("\n").filter(Boolean)
  if (panes.length <= 1) return // No term panes — nothing to hide

  // Iterate over the *current* tail each time, since pane indices shift after
  // each break-pane and we always want to break the highest-index pane.
  while (true) {
    const remainingRaw = (await runTmuxCommand(`list-panes -t '${winId}' -F '#{pane_id}'`)).trim()
    const remaining = remainingRaw.split("\n").filter(Boolean)
    if (remaining.length <= 1) break
    const target = remaining[remaining.length - 1]
    try {
      await runTmuxCommand(`break-pane -d -s '${target}' -n '${hiddenName}'`)
    } catch {
      break // Don't loop forever if break-pane keeps failing
    }
  }
}
