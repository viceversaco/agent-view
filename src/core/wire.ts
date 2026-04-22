/**
 * Wire integration: discovery and read-only querying of Wire agents.
 *
 * Wire is a separate project (see ~/Projects/wire) that runs AI sub-agents as
 * persistent Claude Code sessions. When Wire is running inside an agent-view-managed
 * tmux session, its agents appear as tmux windows in the same session. This module
 * discovers those agents via:
 *
 *   1. Wire's lead env file (~/.wire/run/lead-{PID}.env) — maps a tmux pane_id
 *      (the lead claude) to a WIRE_LEAD_ID uuid.
 *   2. Wire's SQLite DB (~/.wire/v1.db, WAL mode) — agent rows keyed by lead_id,
 *      with name, model, effort, status, cc_session_id, tmux_target (window_id).
 *   3. tmux list-windows on the lead's session — cross-reference @wire_agent
 *      window option to identify live windows.
 *
 * Reads only. Mutations (kill, pop-out) happen elsewhere.
 */

import { existsSync, readdirSync, readFileSync } from "fs"
import * as path from "path"
import * as os from "os"
import { Database } from "bun:sqlite"
import { getConfig } from "./config"
import { runTmuxCommand } from "./tmux"

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface WireAgent {
  name: string
  agentDef: string
  model: string
  effort: string
  status: string          // "running" | "waiting" | "idle" | "dead" | ...
  tokens: number
  ccSessionId: string
  windowId: string        // e.g. "@3" — empty if the window is gone
  unread: number
  displayMode: string     // "tmux" | "headless"
}

export interface WireLead {
  leadId: string
  leadPid: number
  leadPane: string        // tmux pane_id (e.g. "%22")
  leadSession: string     // tmux session name
  cwd: string
  displayMode: string
}

// ---------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------

function defaultDbPath(): string {
  return getConfig().wire?.dbPath ?? path.join(os.homedir(), ".wire", "v1.db")
}

function defaultRunDir(): string {
  return getConfig().wire?.runDir ?? path.join(os.homedir(), ".wire", "run")
}

// ---------------------------------------------------------------------------
// Availability
// ---------------------------------------------------------------------------

export function isWireAvailable(): boolean {
  const config = getConfig().wire
  if (config?.enabled === false) return false
  return existsSync(defaultDbPath())
}

// ---------------------------------------------------------------------------
// Lead env file discovery
// ---------------------------------------------------------------------------

/**
 * Parse a Wire lead env file into a WireLead struct. Returns null if the file
 * is missing a required field.
 */
function parseLeadEnv(filePath: string, pidFromName: number): WireLead | null {
  try {
    const content = readFileSync(filePath, "utf-8")
    const env: Record<string, string> = {}
    for (const line of content.split("\n")) {
      const eq = line.indexOf("=")
      if (eq > 0) env[line.slice(0, eq)] = line.slice(eq + 1)
    }
    if (!env.WIRE_LEAD_ID || !env.WIRE_LEAD_PANE) return null
    return {
      leadId: env.WIRE_LEAD_ID,
      leadPid: pidFromName,
      leadPane: env.WIRE_LEAD_PANE,
      leadSession: env.WIRE_LEAD_SESSION ?? "",
      cwd: env.WIRE_LEAD_CWD ?? "",
      displayMode: env.WIRE_DISPLAY_MODE ?? "",
    }
  } catch {
    return null
  }
}

/**
 * Find the Wire lead that owns a given tmux pane_id. Returns null if no Wire
 * lead is associated with that pane.
 *
 * The lead env file is named lead-{PID}.env — we scan the directory and match
 * by WIRE_LEAD_PANE. Typically a handful of files at most.
 */
export function discoverLeadForPane(paneId: string): WireLead | null {
  if (!paneId) return null
  const runDir = defaultRunDir()
  if (!existsSync(runDir)) return null

  let entries: string[]
  try {
    entries = readdirSync(runDir)
  } catch {
    return null
  }

  for (const entry of entries) {
    if (!entry.startsWith("lead-") || !entry.endsWith(".env")) continue
    const pidStr = entry.slice(5, -4)
    const pid = parseInt(pidStr, 10)
    if (isNaN(pid)) continue

    const lead = parseLeadEnv(path.join(runDir, entry), pid)
    if (lead && lead.leadPane === paneId) return lead
  }
  return null
}

// ---------------------------------------------------------------------------
// DB access (readonly)
// ---------------------------------------------------------------------------

let _db: Database | null = null

function getDb(): Database | null {
  if (_db) return _db
  const p = defaultDbPath()
  if (!existsSync(p)) return null
  try {
    _db = new Database(p, { readonly: true, create: false })
    return _db
  } catch {
    return null
  }
}

/**
 * Close the cached read-only DB handle. Useful if the DB file is replaced
 * (e.g. user wipes ~/.wire and restarts).
 */
export function resetWireDb(): void {
  if (_db) {
    try { _db.close() } catch {}
  }
  _db = null
}

interface AgentRow {
  name: string
  status: string
  agent_def: string
  tmux_target: string
  display_mode: string
  cc_session_id: string | null
  model: string
  effort: string
  tokens: number | null
}

export function listAgentsForLead(leadId: string): WireAgent[] {
  if (!leadId) return []
  const db = getDb()
  if (!db) return []

  try {
    // Exclude all terminal statuses so the sidebar only shows live agents.
    // Wire writes 'dead' on wire_kill, and 'completed'/'failed' when the tmux
    // window closes (either via our kill-window flow or external close).
    const rows = db
      .prepare(
        `SELECT name, status, agent_def, tmux_target, display_mode,
                cc_session_id, model, effort, tokens
         FROM agents
         WHERE lead_id = ?
           AND name != 'lead'
           AND status NOT IN ('dead', 'completed', 'failed')
         ORDER BY created_at ASC`,
      )
      .all(leadId) as AgentRow[]

    return rows.map((r) => ({
      name: r.name,
      agentDef: r.agent_def || "",
      model: r.model || "",
      effort: r.effort || "",
      status: r.status || "idle",
      tokens: r.tokens ?? 0,
      ccSessionId: r.cc_session_id ?? "",
      windowId: r.tmux_target || "",
      unread: getUnreadCount(leadId, r.name),
      displayMode: r.display_mode || "headless",
    }))
  } catch {
    return []
  }
}

function getUnreadCount(leadId: string, agentName: string): number {
  const db = getDb()
  if (!db) return 0
  try {
    const row = db
      .prepare(
        `SELECT count(*) AS c FROM messages
         WHERE lead_id = ? AND to_agent = ? AND read_at IS NULL`,
      )
      .get(leadId, agentName) as { c: number } | undefined
    return row?.c ?? 0
  } catch {
    return 0
  }
}

// ---------------------------------------------------------------------------
// Tmux window enumeration (cross-check against DB)
// ---------------------------------------------------------------------------

export interface WireWindow {
  windowId: string
  windowName: string
  agentName: string
}

/**
 * List Wire-tagged tmux windows in a session. Matches windows whose
 * `@wire_agent` window option is set.
 *
 * Falls back to name-prefix matching (`wire-*`) for windows that were spawned
 * before the @wire_agent tag existed.
 */
export async function listWireWindowsInSession(sessionName: string): Promise<WireWindow[]> {
  if (!sessionName) return []
  try {
    const stdout = await runTmuxCommand(
      `list-windows -t '${sessionName}' -F '#{window_id}\t#{window_name}\t#{@wire_agent}'`,
    )
    const result: WireWindow[] = []
    for (const line of stdout.trim().split("\n")) {
      if (!line) continue
      const [windowId, windowName, agentName] = line.split("\t")
      if (!windowId) continue
      if (agentName) {
        result.push({ windowId, windowName: windowName || "", agentName })
      } else if (windowName && windowName.startsWith("wire-")) {
        result.push({ windowId, windowName, agentName: windowName.slice(5) })
      }
    }
    return result
  } catch {
    return []
  }
}

// ---------------------------------------------------------------------------
// High-level: everything for a session
// ---------------------------------------------------------------------------

export interface WireSessionInfo {
  lead: WireLead
  agents: WireAgent[]
}

/**
 * Discover the Wire lead (if any) for an agent-view-managed tmux session and
 * list its agents with live window IDs cross-referenced.
 *
 * Returns null if Wire is disabled, not installed, or no lead is running in
 * this session.
 */
export async function getWireInfoForSession(
  sessionName: string,
  firstPaneId: string,
): Promise<WireSessionInfo | null> {
  if (!isWireAvailable()) return null
  if (!firstPaneId) return null

  const lead = discoverLeadForPane(firstPaneId)
  if (!lead) return null

  const agents = listAgentsForLead(lead.leadId)
  if (!agents.length) return { lead, agents: [] }

  // Cross-reference DB agents with live tmux windows (for display_mode='tmux' agents).
  // Headless agents have no window, so their windowId stays empty.
  const windows = await listWireWindowsInSession(sessionName)
  const byAgentName = new Map(windows.map((w) => [w.agentName, w.windowId]))

  for (const a of agents) {
    if (a.displayMode === "tmux") {
      const liveId = byAgentName.get(a.name)
      if (liveId) a.windowId = liveId
    }
  }

  return { lead, agents }
}
