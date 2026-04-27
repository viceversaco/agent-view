/**
 * Agent Orchestrator
 * OpenTUI-based Agent Management
 */

import { parseArgs, printHelp } from "./cli/args"
import type { CLICommand } from "./cli/args"
import pkg from "../package.json"

async function executeHeadlessCommand(command: CLICommand): Promise<void> {
  // Lazy import to avoid loading TUI dependencies for headless commands
  const { cmdNew, cmdList, cmdDelete, cmdStop, cmdRestart, cmdAttach, cmdStatus, cmdInfo, cmdSend, cmdHibernate, cmdWake, cmdAutoHibernate } = await import("./cli/commands")

  switch (command.type) {
    case "new":
      await cmdNew(command.options)
      break
    case "list":
      await cmdList(command.options)
      break
    case "delete":
      await cmdDelete(command.id, command.worktree, command.force)
      break
    case "stop":
      await cmdStop(command.id)
      break
    case "restart":
      await cmdRestart(command.id)
      break
    case "attach":
      await cmdAttach(command.id)
      break
    case "status":
      await cmdStatus(command.id)
      break
    case "info":
      await cmdInfo(command.id, command.json)
      break
    case "send":
      await cmdSend(command.id, command.message)
      break
    case "hibernate":
      await cmdHibernate(command.id)
      break
    case "wake":
      await cmdWake(command.id)
      break
    case "auto-hibernate":
      await cmdAutoHibernate(command.minutes)
      break
  }
}

async function launchTUI(mode: "light" | "dark"): Promise<void> {
  const { tui } = await import("./tui/app")
  await tui({
    mode,
    onExit: async () => {
      console.log("Goodbye!")
    }
  })
}

async function launchPicker(): Promise<void> {
  const { picker } = await import("./tui/picker")
  await picker()
}

async function launchTitleWatcher(): Promise<void> {
  const { watchTitles } = await import("./cli/title-watcher")
  await watchTitles()
}

async function launchTermToggle(): Promise<void> {
  const { termToggle } = await import("./cli/term-toggle")
  await termToggle()
}

async function main() {
  const command = parseArgs(process.argv)

  if (command.type === "help") {
    printHelp()
    process.exit(0)
  }

  if (command.type === "version") {
    console.log(`agent-view v${pkg.version}`)
    process.exit(0)
  }

  if (command.type === "tui") {
    try {
      await launchTUI(command.mode)
    } catch (error) {
      console.error("Fatal error:", error)
      process.exit(1)
    }
    return
  }

  if (command.type === "picker") {
    try {
      await launchPicker()
    } catch (error) {
      console.error("Picker error:", error)
      process.exit(1)
    }
    return
  }

  if (command.type === "watch-titles") {
    try {
      await launchTitleWatcher()
    } catch (error) {
      // Silent failure — this is a background helper, don't pollute terminals
      process.exit(1)
    }
    return
  }

  if (command.type === "term-toggle") {
    try {
      await launchTermToggle()
    } catch {
      process.exit(1)
    }
    return
  }

  // Headless command
  try {
    await executeHeadlessCommand(command)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    process.stderr.write(`Error: ${message}\n`)
    process.exit(1)
  }
}

main()
