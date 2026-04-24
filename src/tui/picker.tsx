/**
 * Session picker — minimal OpenTUI app launched inside `tmux display-popup`
 * to let the user switch between sessions (and wire agent windows) without
 * leaving their currently attached tmux session.
 *
 * Bound to Ctrl+L via src/core/tmux.conf. Runs as `av --picker`.
 */

import { render, useRenderer } from "@opentui/solid"
import { onMount, createMemo } from "solid-js"
import { Storage, setStorage } from "@/core/storage"
import {
  runTmuxCommand,
  isTmuxAvailable,
  SESSION_PREFIX,
  refreshSessionCache,
  isSessionActive,
  capturePane,
  parseToolStatus,
} from "@/core/tmux"
import { listWireWindowsInSession } from "@/core/wire"
import type { Session, SessionStatus } from "@/core/types"
import { ThemeProvider, useTheme } from "@tui/context/theme"
import { DialogProvider, useDialog } from "@tui/ui/dialog"
import { DialogSelect, type DialogSelectOption } from "@tui/ui/dialog-select"
import { STATUS_ICONS } from "@tui/util/status"
import { formatSmartTime, truncatePath } from "@tui/util/locale"

const STATUS_ORDER: SessionStatus[] = ["running", "waiting", "idle", "error", "stopped"]

interface PickerEntry {
  target: string // tmux switch-client target: "session" or "session:@windowId"
  title: string
  description?: string
  footer?: string
  category: string
  status: SessionStatus
  isWireAgent: boolean
}

async function getCurrentTmuxSession(): Promise<string | null> {
  try {
    const out = await runTmuxCommand("display-message -p '#{session_name}'")
    return out.trim() || null
  } catch {
    return null
  }
}

async function deriveLiveStatus(session: Session & { tmuxSession: string }): Promise<SessionStatus> {
  try {
    const output = await capturePane(session.tmuxSession, { startLine: -100 })
    const s = parseToolStatus(output, session.tool)
    if (s.isWaiting) return "waiting"
    if (s.hasError) return "error"
    const active = isSessionActive(session.tmuxSession, 2)
    if (s.isBusy || active) return "running"
    return "idle"
  } catch {
    return session.status  // fall back to last persisted status
  }
}

async function deriveWindowStatus(windowId: string): Promise<SessionStatus> {
  if (!windowId) return "idle"
  try {
    const output = await capturePane(windowId, { startLine: -100 })
    const s = parseToolStatus(output, "claude")
    if (s.isWaiting) return "waiting"
    if (s.hasError) return "error"
    if (s.isBusy) return "running"
    return "idle"
  } catch {
    return "idle"
  }
}

async function buildEntries(): Promise<{ entries: PickerEntry[]; currentSession: string | null }> {
  const storage = new Storage()
  storage.migrate()
  setStorage(storage)

  const sessions = storage.loadSessions()
  const currentSession = await getCurrentTmuxSession()

  // Populate tmux activity cache once so isSessionActive() has data.
  await refreshSessionCache()

  // Filter to sessions that have a live tmux session we can switch to.
  // Hibernated/stopped sessions have no tmux process — we can't switch-client
  // to them. The user can still wake them from the dashboard.
  const switchable = sessions.filter(
    (s): s is Session & { tmuxSession: string } =>
      !!s.tmuxSession && s.status !== "hibernated"
  )

  // In parallel per session: enumerate wire windows AND derive live status
  // from pane output (so idle/running/waiting reflect NOW, not whenever the
  // main av process last refreshed — which may have been never).
  type Enrich = {
    session: Session & { tmuxSession: string }
    liveStatus: SessionStatus
    wires: Awaited<ReturnType<typeof listWireWindowsInSession>>
  }
  const enriched: Enrich[] = await Promise.all(
    switchable.map(async (s) => {
      const [liveStatus, wires] = await Promise.all([
        deriveLiveStatus(s),
        listWireWindowsInSession(s.tmuxSession).catch(() => []),
      ])
      return { session: s, liveStatus, wires }
    })
  )

  const entries: PickerEntry[] = []

  for (const status of STATUS_ORDER) {
    const inStatus = enriched.filter((e) => e.liveStatus === status)
    if (inStatus.length === 0) continue

    const categoryLabel = `${STATUS_ICONS[status]} ${status.charAt(0).toUpperCase() + status.slice(1)} (${inStatus.length})`

    for (const { session, liveStatus, wires } of inStatus) {
      entries.push({
        target: session.tmuxSession,
        title: session.title,
        description: truncatePath(session.projectPath),
        footer: formatSmartTime(session.lastAccessed),
        category: categoryLabel,
        status: liveStatus,
        isWireAgent: false
      })

      for (const w of wires) {
        const agentStatus = await deriveWindowStatus(w.windowId)
        entries.push({
          target: `${session.tmuxSession}:${w.windowId}`,
          title: `  ↳ ${w.agentName}`,
          description: w.windowName || "wire agent",
          category: categoryLabel,
          status: agentStatus,
          isWireAgent: true
        })
      }
    }
  }

  storage.close()
  return { entries, currentSession }
}

async function switchTo(target: string): Promise<void> {
  // Wire agent target format: "sessionName:windowId" (e.g. "sess:@42")
  const colonIdx = target.indexOf(":")
  if (colonIdx > 0 && target.startsWith(SESSION_PREFIX)) {
    const session = target.slice(0, colonIdx)
    const windowId = target.slice(colonIdx + 1)
    await runTmuxCommand(`switch-client -t '${session}' \\; select-window -t '${windowId}'`)
  } else {
    await runTmuxCommand(`switch-client -t '${target}'`)
  }
}

function PickerRoot(props: {
  entries: PickerEntry[]
  currentSession: string | null
  onDone: () => void
}) {
  const dialog = useDialog()
  const { theme } = useTheme()
  const renderer = useRenderer()

  const finish = () => {
    try {
      renderer.destroy()
    } catch {
      // ignore
    }
    props.onDone()
  }

  const options = createMemo<DialogSelectOption<string>[]>(() =>
    props.entries.map((e) => ({
      title: e.title,
      value: e.target,
      description: e.description,
      footer: e.footer,
      category: e.category,
      gutter: <StatusGutter status={e.status} />
    }))
  )

  onMount(() => {
    if (props.entries.length === 0) {
      // Nothing to pick — exit immediately so popup closes.
      props.onDone()
      return
    }

    dialog.setSize("large")
    dialog.push(
      () => (
        <box
          width="100%"
          height="100%"
          backgroundColor={theme.backgroundPanel}
          paddingTop={1}
        >
          <DialogSelect
            title="Switch Session"
            placeholder="Filter sessions..."
            options={options()}
            current={props.currentSession ?? undefined}
            flat
            fillHeight
            onSelect={async (opt) => {
              try {
                await switchTo(opt.value)
              } catch (err) {
                console.error("Switch error:", err)
              }
              finish()
            }}
          />
        </box>
      ),
      () => {
        // Fires on Esc — user cancelled. Exit without switching.
        finish()
      }
    )
  })

  return null
}

function StatusGutter(props: { status: SessionStatus }) {
  const { theme } = useTheme()
  const color = createMemo(() => {
    switch (props.status) {
      case "running": return theme.success
      case "waiting": return theme.warning
      case "error": return theme.error
      case "idle": return theme.textMuted
      case "stopped": return theme.textMuted
      case "hibernated": return theme.textMuted
    }
  })
  return (
    <text fg={color()} flexShrink={0}>
      {STATUS_ICONS[props.status]}
    </text>
  )
}

export async function picker(): Promise<void> {
  if (!(await isTmuxAvailable())) {
    console.error("Error: tmux is not available.")
    process.exit(1)
  }

  const { entries, currentSession } = await buildEntries()

  if (entries.length === 0) {
    // No switchable sessions — exit quietly.
    return
  }

  return new Promise<void>((resolve) => {
    const done = () => {
      resolve()
      process.exit(0)
    }

    render(
      () => (
        <ThemeProvider mode="dark">
          <DialogProvider noOverlay>
            <PickerRoot
              entries={entries}
              currentSession={currentSession}
              onDone={done}
            />
          </DialogProvider>
        </ThemeProvider>
      ),
      {
        targetFps: 60,
        exitOnCtrlC: false,
        useKittyKeyboard: {},
        openConsoleOnError: false
      }
    )
    process.on("SIGINT", () => process.exit(130))
  })
}
