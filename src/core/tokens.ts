/**
 * Claude Code transcript token parser.
 *
 * Reads the context-window fill level from a Claude session's JSONL transcript,
 * using the same approach as Wire (src/hook.ts): parse each line, find the
 * LAST entry with a usage block, sum input + cache_creation + cache_read.
 *
 * Results are cached by file mtime — a session whose transcript hasn't changed
 * since the last read returns the cached value with a single stat() call.
 */

import * as fs from "fs"
import { getSessionFilePath } from "./claude"

interface CacheEntry {
  mtimeMs: number
  tokens: number
}

const cache = new Map<string, CacheEntry>()

/**
 * Get the current context window size (in tokens) for a Claude session.
 *
 * @param projectPath - Absolute path of the session's working directory
 * @param claudeSessionId - The Claude session UUID from session.toolData.claudeSessionId
 * @returns context-window tokens, or undefined if the transcript is missing/unparseable
 */
export function getSessionContextTokens(projectPath: string, claudeSessionId: string): number | undefined {
  const filePath = getSessionFilePath(projectPath, claudeSessionId)

  let mtimeMs: number
  try {
    mtimeMs = fs.statSync(filePath).mtimeMs
  } catch {
    return undefined
  }

  const cached = cache.get(filePath)
  if (cached && cached.mtimeMs === mtimeMs) {
    return cached.tokens > 0 ? cached.tokens : undefined
  }

  let contextTokens = 0
  try {
    const content = fs.readFileSync(filePath, "utf-8")
    const lines = content.split("\n")
    for (const line of lines) {
      if (!line) continue
      try {
        const entry = JSON.parse(line)
        const usage = entry.usage ?? entry.message?.usage
        if (usage) {
          const ctx = (usage.input_tokens ?? 0)
            + (usage.cache_creation_input_tokens ?? 0)
            + (usage.cache_read_input_tokens ?? 0)
          if (ctx > 0) contextTokens = ctx
        }
      } catch {
        // Skip malformed lines
      }
    }
  } catch {
    return undefined
  }

  cache.set(filePath, { mtimeMs, tokens: contextTokens })
  return contextTokens > 0 ? contextTokens : undefined
}

/**
 * Clear a session's cached token count. Useful when a session is deleted.
 */
export function clearSessionTokenCache(projectPath: string, claudeSessionId: string): void {
  cache.delete(getSessionFilePath(projectPath, claudeSessionId))
}
