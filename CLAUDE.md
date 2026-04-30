# Agent View

OpenTUI-based terminal interface for managing and monitoring AI coding agent sessions.

## Tech Stack

- **Runtime:** Bun
- **Framework:** Solid.js
- **UI:** OpenTUI (terminal UI framework)
- **Storage:** SQLite (via bun:sqlite)
- **Session Management:** tmux

## Project Structure

```
src/
├── cli/           # CLI entry point
├── core/          # Core business logic
│   ├── git.ts     # Git/worktree utilities
│   ├── history.ts # History manager for autocomplete
│   ├── session.ts # Session lifecycle management
│   ├── storage.ts # SQLite storage layer
│   ├── tmux.ts    # tmux session control
│   └── types.ts   # TypeScript types
└── tui/           # Terminal UI
    ├── component/ # Reusable components (dialogs)
    ├── context/   # Solid.js contexts (theme, sync, routes)
    ├── routes/    # Page components (home, session)
    └── ui/        # Base UI components (dialog, toast, autocomplete)
```

## Key Features

- **Session Management:** Create, stop, restart, delete AI agent sessions
- **Multiple Tools:** Claude Code, OpenCode, Gemini, Codex, Custom commands
- **Git Worktrees:** Create sessions in isolated git worktrees
- **Auto-suggestions:** Fuzzy search for previously used paths and branch names
- **Status Monitoring:** Real-time session status (running, waiting, idle, error)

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

- `src/tui/component/dialog-new.tsx` - New session dialog with tool selection
- `src/tui/component/dialog-settings.tsx` - Settings dialog (press `c` in home screen)
- `src/tui/routes/home.tsx` - Main home screen with session list
- `src/core/session.ts` - Session creation and lifecycle
- `src/core/config.ts` - App configuration (`~/.agent-view/config.json`)
- `src/core/git.ts` - Git worktree operations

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
