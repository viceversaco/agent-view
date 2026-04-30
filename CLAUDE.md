# Agent View

OpenTUI-based terminal interface for managing and monitoring AI coding agent sessions.

## Documentation

- **This file (`CLAUDE.md`)** — in-repo dev guide: structure, conventions, build/dev workflows.
- **`README.md`** — user-facing install & usage.
- **`CHANGELOG.md`** — release notes.
- **Design / architecture (Obsidian vault, local-only):** the note `Wire Agent-View Integration` (under `Projects/Advanced Personal AI System/`) — high-level design, decisions, integration with the Wire agent-orchestration system, and how this project fits into the broader AI-tooling stack. Read this for *why*; read this `CLAUDE.md` for *how*.

## Tech Stack

- **Runtime:** Bun
- **Framework:** Solid.js
- **UI:** OpenTUI (terminal UI framework)
- **Storage:** SQLite (via bun:sqlite)
- **Session Management:** tmux

## Project Structure

```
src/
├── index.ts                # Entry point — argv parse, dispatch
├── cli/
│   ├── args.ts             # CLI arg parser (CLICommand union)
│   ├── commands.ts         # Headless command handlers (--new, --list, ...)
│   ├── term-toggle.ts      # F12 hide/unhide term panes (break-pane/join-pane)
│   └── title-watcher.ts    # Background subprocess: poll claude transcripts → tmux rename-window
├── core/
│   ├── claude.ts           # Claude command builders, custom-title transcript scan
│   ├── config.ts           # ~/.agent-view/config.json
│   ├── git.ts              # Git/worktree utilities
│   ├── history.ts          # Autocomplete history
│   ├── recents.ts          # Recent paths/branches
│   ├── remote.ts           # Remote session metadata
│   ├── session.ts          # SessionManager — lifecycle, status polling
│   ├── shortcut.ts         # Saved-shortcut spawning
│   ├── ssh.ts              # SSH attach for remote sessions
│   ├── storage.ts          # SQLite (bun:sqlite, WAL)
│   ├── tmux.conf           # Inlined tmux config (written to ~/.agent-view/tmux.conf at runtime)
│   ├── tmux.ts             # tmux shell-out helpers, attachSessionSync
│   ├── tokens.ts           # Token-usage parsing
│   ├── types.ts            # Shared types (Session, Group, etc.)
│   ├── updater.ts          # Self-update check
│   └── wire.ts             # Wire agent integration (nested wire-* tmux windows)
└── tui/
    ├── app.tsx             # Main TUI app + provider stack
    ├── picker.tsx          # Ctrl+L tmux-popup session picker (minimal app)
    ├── component/          # Dialogs (new/fork/rename/sessions/settings/...)
    ├── context/            # Solid.js providers (theme/sync/route/keybind/kv/config/...)
    ├── routes/             # Page components (home.tsx)
    ├── ui/                 # Base UI primitives (DialogSelect, Toast, ...)
    └── util/               # Group/session/status helpers
```

## Key Features

- **Session Management:** Create, stop, restart, delete, fork, hibernate/wake AI agent sessions
- **Multiple Tools:** Claude Code, OpenCode, Gemini, Codex, Custom commands, plain shell
- **Git Worktrees:** Create sessions in isolated git worktrees
- **Auto-suggestions:** Fuzzy search for previously used paths and branch names
- **Status Monitoring:** Real-time session status (running, waiting, idle, error, hibernated)
- **Bidirectional Title Sync:** `/rename` inside Claude propagates to tmux + agent-view storage; agent-view's session title is passed to claude via `claude --name` so it shows in `/resume`.
- **Remote Sessions:** SSH-attached sessions managed alongside local ones.
- **Wire Integration:** Nested wire-agent tmux windows surfaced in the dashboard and Ctrl+L picker.
- **Term-pane Layout:** Ctrl+T cycles 1 → 2 → 3 panes (claude + bottom term + bottom-right term); F12 hides/unhides terms preserving shell state; F9/F10 resize.

## Installation

### Quick Install (Recommended)

```bash
curl -fsSL https://raw.githubusercontent.com/frayo44/agent-view/main/install.sh | bash
```

This will:
- Install Bun if not present
- Clone the repository to `~/.agent-view`
- Build the project
- Create `agent-view` and `av` commands in `~/.local/bin`

### Manual Install

```bash
git clone https://github.com/frayo44/agent-view.git
cd agent-view
bun install
bun run build
```

### Compile to Standalone Binary

```bash
bun run compile        # Compile for current platform
bun run compile:all    # Compile for all platforms (darwin/linux, x64/arm64)
```

Binaries are output to the `bin/` directory.

### Uninstall

```bash
curl -fsSL https://raw.githubusercontent.com/frayo44/agent-view/main/uninstall.sh | bash
```

## Development

```bash
bun install      # Install dependencies
bun run dev      # Run in development mode
bun run build    # Build for production
bun run compile  # Compile standalone binary
bun test         # Run tests
```

## Important Files

- `src/tui/routes/home.tsx` — Main dashboard (session list + preview)
- `src/tui/app.tsx` — Provider stack and top-level keybinds
- `src/tui/picker.tsx` — Ctrl+L tmux-popup session picker
- `src/tui/component/dialog-new.tsx` — New session dialog
- `src/tui/component/dialog-settings.tsx` — Settings dialog (press `c` on home)
- `src/core/session.ts` — `SessionManager` — lifecycle, 500ms status polling
- `src/core/storage.ts` — SQLite (sessions, groups, shortcuts, recents)
- `src/core/tmux.ts` — tmux shell-out, `attachSessionSync`, conf writer
- `src/core/tmux.conf` — tmux config (inlined into binary; see "Modifying tmux Configuration" below)
- `src/core/claude.ts` — Claude command builders, custom-title transcript scan
- `src/core/wire.ts` — Wire agent discovery / nested tmux windows
- `src/core/config.ts` — App config (`~/.agent-view/config.json`)
- `src/core/git.ts` — Worktree operations
- `src/cli/title-watcher.ts` — Background helper: keeps tmux window names in sync with claude `/rename`
- `src/cli/term-toggle.ts` — F12 break-pane / join-pane logic for the term layer

## Settings Dialog Convention

When adding a new feature that has user-facing configuration (i.e. a new field in `AppConfig` in `src/core/config.ts`), you **must** also expose it in the TUI settings dialog at `src/tui/component/dialog-settings.tsx`. This ensures all config is discoverable via the `c` keybind on the home screen, not just via manual config.json editing. Follow the existing pattern: add an entry to the `options` array in `showSettingsList()` and a corresponding `show*()` method that uses `DialogSelect`.

## Modifying tmux Configuration

The tmux config lives at `src/core/tmux.conf` and is inlined into the compiled binary. At runtime, `ensureConfig()` in `src/core/tmux.ts` writes it to `~/.agent-view/tmux.conf` — but only when the inlined content has changed since the last write.

**Two-layer staleness gotcha when iterating on tmux.conf:**

1. `bun run install-local` rebuilds the binary but does **not** push the new conf to disk. The disk conf is only rewritten next time `av` starts (and `ensureConfig()` notices a content diff).
2. The running tmux server (`-L agent-view`) only reads its config at startup. Live changes to the disk file don't apply automatically.

**To apply tmux conf changes to a running server without losing sessions:**

```bash
# 1. rebuild + install (puts the new conf inside the binary)
bun run install-local

# 2. push the new conf to disk (av only does this on next start)
cp src/core/tmux.conf ~/.agent-view/tmux.conf

# 3. live-reload the running tmux server
tmux -L agent-view source-file ~/.agent-view/tmux.conf
```

Full reset alternative (kills every session on the agent-view socket): `tmux -L agent-view kill-server`.

Stateful options like `set-option -g window-size <mode>` or per-window sizes set during a prior run can persist on existing windows even after a `source-file`. To force a resnap: `tmux -L agent-view set-option -t <session> window-size latest && tmux -L agent-view resize-window -t <session> -A`.
