# pi-system-prompt-switcher

A small Pi package that switches the active system prompt from `~/.pi/agent/systems/` and reloads Pi when the user swaps prompts.

## Bun-first workflow

Default to using Bun instead of Node.js.

- Use `bun <file>` instead of `node <file>` or `ts-node <file>`.
- Use `bun test` instead of Jest/Vitest.
- Use `bun run <script>` instead of npm/yarn/pnpm script runners.
- Use `bunx <package> <command>` instead of `npx`.
- Bun automatically loads `.env`; do not add dotenv.

## Validation

Run before claiming ready:

```bash
bun test
bun run typecheck
bun run check
bun pm pack --dry-run
PI_OFFLINE=1 bunx --bun pi --no-extensions -e . --list-models >/tmp/pi-system-prompt-switcher-pi-load.out
```

Also validate switching in a real interactive Pi session through tmux.
