/**
 * Claude-specific functionality
 *
 * This module handles:
 * - Session ID detection and tracking
 * - Fork command building
 * - Session file management for worktree forks
 */

import { homedir } from "os"
import path from "path"
import { readdirSync, statSync, readFileSync, existsSync, mkdirSync, copyFileSync, openSync, readSync, closeSync } from "fs"
import type { ClaudeOptions } from "./types"

// =============================================================================
// Constants
// =============================================================================

/** UUID v4 regex pattern for validating session IDs */
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Time window for considering a session "active" (5 minutes) */
const ACTIVE_SESSION_WINDOW_MS = 5 * 60 * 1000

// =============================================================================
// Path Utilities
// =============================================================================

/**
 * Get the Claude configuration directory (~/.claude)
 */
export function getClaudeConfigDir(): string {
  return path.join(homedir(), ".claude")
}

/**
 * Convert a project path to Claude's directory format.
 * Non-alphanumeric characters are replaced with hyphens.
 *
 * @example
 * convertToClaudeDirName("/Users/foo/project") // "-Users-foo-project"
 */
export function convertToClaudeDirName(projectPath: string): string {
  return projectPath.replace(/[^a-zA-Z0-9]/g, "-")
}

/**
 * Get the full path to a Claude session file
 */
export function getSessionFilePath(projectPath: string, sessionId: string): string {
  const configDir = getClaudeConfigDir()
  const projectDirName = convertToClaudeDirName(projectPath)
  return path.join(configDir, "projects", projectDirName, `${sessionId}.jsonl`)
}

/**
 * Check if a session file exists
 */
export function sessionFileExists(projectPath: string, sessionId: string): boolean {
  return existsSync(getSessionFilePath(projectPath, sessionId))
}

// =============================================================================
// Session Detection
// =============================================================================

/**
 * Check if a filename is a valid UUID-formatted session file
 */
function isUuidSessionFile(filename: string): boolean {
  if (!filename.endsWith(".jsonl")) return false
  if (filename.startsWith("agent-")) return false

  const baseName = filename.replace(".jsonl", "")
  return UUID_PATTERN.test(baseName)
}

/**
 * Find the most recently modified session file in a directory.
 * Only returns sessions modified within the active window (5 minutes).
 *
 * WARNING: This returns the most recent session, not necessarily the one
 * you want. Prefer using stored session IDs from toolData when available.
 */
function findActiveSessionID(configDir: string): string | null {
  return findSessionID(configDir, { activeOnly: true })
}

/**
 * Find session files in a directory.
 *
 * @param configDir - The Claude project config directory
 * @param options.activeOnly - If true, only return sessions modified within 5 minutes
 * @returns The most recent session ID or null
 */
function findSessionID(
  configDir: string,
  options: { activeOnly?: boolean } = {}
): string | null {
  if (!existsSync(configDir)) {
    return null
  }

  try {
    const files = readdirSync(configDir)
    const cutoffTime = options.activeOnly
      ? Date.now() - ACTIVE_SESSION_WINDOW_MS
      : 0

    let mostRecent: { sessionId: string; mtime: number } | null = null

    for (const file of files) {
      if (!isUuidSessionFile(file)) continue

      const filePath = path.join(configDir, file)
      try {
        const stats = statSync(filePath)
        const mtime = stats.mtimeMs

        // Skip if activeOnly and file is too old
        if (options.activeOnly && mtime < cutoffTime) continue

        if (!mostRecent || mtime > mostRecent.mtime) {
          mostRecent = {
            sessionId: file.replace(".jsonl", ""),
            mtime
          }
        }
      } catch {
        continue
      }
    }

    return mostRecent?.sessionId ?? null
  } catch {
    return null
  }
}

/**
 * Check if a session file contains actual conversation data.
 * This helps distinguish real sessions from "zombie" sessions
 * (e.g., Claude crashed on startup before creating conversation).
 *
 * Based on agent-deck's sessionHasConversationData() approach.
 */
export function sessionHasConversationData(
  projectPath: string,
  sessionId: string
): boolean {
  const sessionFile = getSessionFilePath(projectPath, sessionId)

  if (!existsSync(sessionFile)) {
    return false
  }

  try {
    const content = readFileSync(sessionFile, "utf-8")
    // Check if file has actual conversation - look for "sessionId" field
    // which indicates Claude wrote conversation data
    return content.includes('"sessionId"')
  } catch {
    return false
  }
}

/**
 * Find any session ID for a project (no time restriction).
 * Validates that the session has actual conversation data.
 *
 * Use this for forking old sessions that may not be "active".
 */
export function findAnySessionID(projectPath: string): string | null {
  const configDir = getClaudeConfigDir()
  const projectDirName = convertToClaudeDirName(projectPath)
  const projectConfigDir = path.join(configDir, "projects", projectDirName)

  const sessionId = findSessionID(projectConfigDir, { activeOnly: false })

  if (sessionId && sessionHasConversationData(projectPath, sessionId)) {
    return sessionId
  }

  return null
}

/**
 * Get the lastSessionId from .claude.json for a specific project
 */
function getLastSessionIdFromConfig(projectPath: string): string | null {
  const configDir = getClaudeConfigDir()
  const configFile = path.join(configDir, ".claude.json")

  if (!existsSync(configFile)) {
    return null
  }

  try {
    const content = readFileSync(configFile, "utf-8")
    const config = JSON.parse(content)

    if (config.projects?.[projectPath]?.lastSessionId) {
      return config.projects[projectPath].lastSessionId
    }

    if (config.lastSessionId) {
      return config.lastSessionId
    }

    return null
  } catch {
    return null
  }
}

/**
 * Find the most recently active Claude session ID for a project.
 *
 * WARNING: This uses file system detection and returns the most recent session,
 * which may not be the session you want when multiple sessions exist for the
 * same project. Prefer using stored session IDs from session.toolData when
 * forking a specific session.
 *
 * @returns Session ID or null if no active session found
 */
export function getClaudeSessionID(projectPath: string): string | null {
  const configDir = getClaudeConfigDir()
  const projectDirName = convertToClaudeDirName(projectPath)
  const projectConfigDir = path.join(configDir, "projects", projectDirName)

  const sessionId = findActiveSessionID(projectConfigDir)
  if (sessionId) {
    return sessionId
  }

  return getLastSessionIdFromConfig(projectPath)
}

// =============================================================================
// Fork Operations
// =============================================================================

/**
 * Check if a session can be forked (has an active Claude session).
 * This is a basic check - prefer checking session.toolData.claudeSessionId directly.
 */
export async function canFork(projectPath: string): Promise<boolean> {
  const sessionId = getClaudeSessionID(projectPath)
  return sessionId !== null
}

/**
 * Options for building a fork command
 */
export interface ForkCommandOptions {
  /** Working directory for the forked session */
  projectPath: string
  /** Claude session ID to fork from (the parent conversation) */
  parentSessionId: string
  /** New session ID for the forked session (must be pre-generated) */
  newSessionId: string
  /** Optional display name for the forked session (passed via --name) */
  name?: string
}

/**
 * Build the shell command to fork a Claude session.
 *
 * The command:
 * 1. Changes to the project directory
 * 2. Sets CLAUDE_SESSION_ID in tmux environment for tracking
 * 3. Runs claude with --session-id, --resume, and --fork-session flags
 *
 * IMPORTANT: The newSessionId must be the same UUID that is stored in
 * the session's toolData. If a different UUID is used, the fork will
 * fail with "No conversation found" because Claude won't find a session
 * matching the stored ID.
 */
export function buildForkCommand(options: ForkCommandOptions): string {
  // Escape single quotes for shell safety
  const escapedPath = options.projectPath.replace(/'/g, "'\\''")

  const nameFlag = options.name && options.name.trim()
    ? ` --name ${shellSingleQuote(options.name.trim())}`
    : ""

  // Build the command:
  // - cd to project directory
  // - set tmux env var for session tracking
  // - run claude with fork flags using the PRE-GENERATED session ID
  return (
    `cd '${escapedPath}' && ` +
    `tmux set-environment CLAUDE_SESSION_ID "${options.newSessionId}"; ` +
    `claude --session-id "${options.newSessionId}" --resume ${options.parentSessionId} --fork-session${nameFlag}`
  )
}

/**
 * Copy a Claude session file from one project to another.
 *
 * This is required when forking to a git worktree because Claude stores
 * sessions per-project-path. When the worktree has a different path,
 * Claude won't find the parent session unless we copy it.
 *
 * @param sessionId - The Claude session ID to copy
 * @param sourceProjectPath - Original project path where session exists
 * @param targetProjectPath - Worktree path where session should be copied
 * @returns true if copy succeeded, false otherwise
 */
export function copySessionToProject(
  sessionId: string,
  sourceProjectPath: string,
  targetProjectPath: string
): boolean {
  const configDir = getClaudeConfigDir()
  const sourceDirName = convertToClaudeDirName(sourceProjectPath)
  const targetDirName = convertToClaudeDirName(targetProjectPath)

  const sourceFile = path.join(configDir, "projects", sourceDirName, `${sessionId}.jsonl`)
  const targetDir = path.join(configDir, "projects", targetDirName)
  const targetFile = path.join(targetDir, `${sessionId}.jsonl`)

  if (!existsSync(sourceFile)) {
    return false
  }

  try {
    // Create target directory if it doesn't exist
    if (!existsSync(targetDir)) {
      mkdirSync(targetDir, { recursive: true })
    }

    // Copy the session file
    copyFileSync(sourceFile, targetFile)
    return true
  } catch {
    return false
  }
}

// =============================================================================
// Command Building
// =============================================================================

/**
 * Shell-quote a string for safe use inside a single-quoted argument.
 */
function shellSingleQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`
}

/**
 * Build the Claude command based on options.
 *
 * @param options - Claude session options
 * @param name - Optional session display name (passed via --name)
 * @returns Command string (e.g., "claude", "claude --resume --name 'foo'", etc.)
 */
export function buildClaudeCommand(options?: ClaudeOptions, name?: string): string {
  const parts: string[] = ["claude"]

  if (options?.sessionMode === "resume") {
    parts.push("--resume")
  }

  if (options?.skipPermissions) {
    parts.push("--dangerously-skip-permissions")
  }

  if (name && name.trim()) {
    parts.push(`--name ${shellSingleQuote(name.trim())}`)
  }

  return parts.join(" ")
}

// =============================================================================
// Session Info
// =============================================================================

/**
 * Session information for display purposes
 */
export interface ClaudeSessionInfo {
  sessionId: string
  projectPath: string
  lastModified: Date
}

/**
 * Get session info for display purposes
 */
export function getClaudeSessionInfo(projectPath: string): ClaudeSessionInfo | null {
  const sessionId = getClaudeSessionID(projectPath)
  if (!sessionId) return null

  const sessionFile = getSessionFilePath(projectPath, sessionId)

  try {
    if (existsSync(sessionFile)) {
      const stats = statSync(sessionFile)
      return {
        sessionId,
        projectPath,
        lastModified: stats.mtime
      }
    }
  } catch {
    // Ignore errors
  }

  return {
    sessionId,
    projectPath,
    lastModified: new Date()
  }
}

// =============================================================================
// Custom Title Sync (claude /rename → agent-view title)
// =============================================================================

/**
 * Cache: sessionId → { mtimeMs, title }. Lets callers skip re-reading
 * unchanged transcripts. The title may be `null` if the file has no
 * custom-title record yet — we still cache the mtime to avoid rescanning.
 */
const customTitleCache = new Map<string, { mtimeMs: number; title: string | null }>()

/**
 * Read the most recent `custom-title` record from a Claude session transcript.
 *
 * Claude writes a JSON line like `{"type":"custom-title","customTitle":"...","sessionId":"..."}`
 * whenever the session is named (via `--name` at launch or `/rename` mid-session).
 * The latest occurrence wins, so we scan the file backward in chunks for efficiency
 * — typical transcripts have the most recent rename within the last few KB.
 *
 * Returns `null` if no custom-title record exists, the file is missing, or on read error.
 * Results are cached by sessionId until the file's mtime advances.
 */
export function getCustomTitle(projectPath: string, sessionId: string): string | null {
  const sessionFile = getSessionFilePath(projectPath, sessionId)

  let mtimeMs: number
  try {
    mtimeMs = statSync(sessionFile).mtimeMs
  } catch {
    customTitleCache.delete(sessionId)
    return null
  }

  const cached = customTitleCache.get(sessionId)
  if (cached && cached.mtimeMs === mtimeMs) {
    return cached.title
  }

  const title = scanLastCustomTitle(sessionFile)
  customTitleCache.set(sessionId, { mtimeMs, title })
  return title
}

/**
 * Scan the file backward in 64KB chunks looking for the most recent line
 * matching `"type":"custom-title"`. Returns the customTitle string or null.
 */
function scanLastCustomTitle(filePath: string): string | null {
  const CHUNK = 64 * 1024
  let fd: number | null = null
  try {
    fd = openSync(filePath, "r")
    const size = statSync(filePath).size
    if (size === 0) return null

    let position = size
    let leftover = ""
    const buf = Buffer.alloc(CHUNK)

    while (position > 0) {
      const readLen = Math.min(CHUNK, position)
      position -= readLen
      const bytesRead = readSync(fd, buf, 0, readLen, position)
      const chunk = buf.subarray(0, bytesRead).toString("utf8") + leftover

      // Save partial first line for the next (earlier) chunk to prepend.
      const firstNewline = chunk.indexOf("\n")
      if (position > 0 && firstNewline !== -1) {
        leftover = chunk.slice(0, firstNewline)
      } else {
        leftover = ""
      }

      const lines = chunk.slice(firstNewline === -1 || position === 0 ? 0 : firstNewline + 1).split("\n")
      for (let i = lines.length - 1; i >= 0; i--) {
        const line = lines[i]
        if (!line || !line.includes('"type":"custom-title"')) continue
        try {
          const obj = JSON.parse(line)
          if (obj && obj.type === "custom-title" && typeof obj.customTitle === "string") {
            return obj.customTitle
          }
        } catch {
          // Malformed line — keep scanning.
        }
      }
    }
    return null
  } catch {
    return null
  } finally {
    if (fd !== null) {
      try { closeSync(fd) } catch {}
    }
  }
}
