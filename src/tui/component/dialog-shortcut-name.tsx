/**
 * Shortcut name prompt dialog - asks for a session name before executing a shortcut
 */

import { createSignal, createEffect, onCleanup } from "solid-js"
import { InputRenderable } from "@opentui/core"
import { useKeyboard } from "@opentui/solid"
import { useTheme } from "@tui/context/theme"
import { useSync } from "@tui/context/sync"
import { useDialog } from "@tui/ui/dialog"
import { useToast } from "@tui/ui/toast"
import { DialogHeader } from "@tui/ui/dialog-header"
import { DialogFooter } from "@tui/ui/dialog-footer"
import { ActionButton } from "@tui/ui/action-button"
import { executeShortcut, getShortcutGroupPath } from "@/core/shortcut"
import { generateTitle } from "@/core/session"
import type { Shortcut } from "@/core/types"

interface DialogShortcutNameProps {
  shortcut: Shortcut
}

export function DialogShortcutName(props: DialogShortcutNameProps) {
  const dialog = useDialog()
  const sync = useSync()
  const toast = useToast()
  const { theme } = useTheme()

  const [name, setName] = createSignal(generateTitle())
  const [executing, setExecuting] = createSignal(false)
  const [spinnerFrame, setSpinnerFrame] = createSignal(0)

  const spinnerFrames = ["\u280B", "\u2819", "\u2839", "\u2838", "\u283C", "\u2834", "\u2826", "\u2827", "\u2807", "\u280F"]

  createEffect(() => {
    if (executing()) {
      const interval = setInterval(() => {
        setSpinnerFrame((f) => (f + 1) % spinnerFrames.length)
      }, 80)
      onCleanup(() => clearInterval(interval))
    }
  })

  let inputRef: InputRenderable | undefined

  async function handleCreate() {
    if (executing()) return

    const sessionName = name().trim()
    if (!sessionName) {
      toast.show({ message: "Name cannot be empty", variant: "error", duration: 2000 })
      return
    }

    setExecuting(true)
    try {
      await executeShortcut({ shortcut: props.shortcut, nameOverride: sessionName })
      const groupPath = getShortcutGroupPath(props.shortcut)
      toast.show({
        message: `Created '${sessionName}' in ${groupPath} group`,
        variant: "success",
        duration: 2000
      })
      dialog.clear()
      sync.refresh()
    } catch (err) {
      toast.error(err as Error)
    } finally {
      setExecuting(false)
    }
  }

  useKeyboard((evt) => {
    if (evt.name === "return" && !evt.shift) {
      evt.preventDefault()
      handleCreate()
    }
  })

  return (
    <box gap={1} paddingBottom={1}>
      <DialogHeader title={`Shortcut: ${props.shortcut.name}`} />

      <box paddingLeft={4} paddingRight={4} paddingTop={1} gap={1}>
        <text fg={theme.primary}>Session Name</text>
        <input
          value={name()}
          onInput={setName}
          focusedBackgroundColor={theme.backgroundElement}
          cursorColor={theme.primary}
          focusedTextColor={theme.text}
          ref={(r) => {
            inputRef = r
            setTimeout(() => inputRef?.focus(), 1)
          }}
        />
      </box>

      <box paddingLeft={4} paddingRight={4}>
        <text fg={theme.textMuted}>{props.shortcut.projectPath}</text>
      </box>

      <ActionButton
        label="Create"
        loadingLabel={`${spinnerFrames[spinnerFrame()]} Creating...`}
        loading={executing()}
        onAction={handleCreate}
      />

      <DialogFooter hint="Enter: create | Esc: cancel" />
    </box>
  )
}
