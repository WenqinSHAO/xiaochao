# Folio

> **Own your writing.** Keep your voice, your draft and the final say—an AI collaborator works inside your manuscript, not on top of it.

Folio is a local, single-editor writing workspace. You write in a clean manuscript; an agent reads a frozen revision and project files, then proposes exact block changes. You review those changes where they belong—on the manuscript itself—before anything is applied.

## Writing with Folio

```text
  Chat-style writing                    Folio
  ──────────────────                    ─────
  You ── prompt ──▶ Agent               You write in the manuscript
    ◀── new draft ──┘                              │
  Copy, paste, reconcile                           │  @now / @note / Assistant
    │                                              ▼
    └── ask again ──▶ Agent              Agent reads a frozen draft + project
                                         and proposes block changes
                                                │
                                                ▼
                                         Review cards appear on target blocks;
                                         target blocks lock read-only
                                                │
                                                ▼
                                         Discuss / Accept / Reject per change
                                         or batch the remaining changes
                                                │
                                                ▼
                                         Revisions + undo/redo + history;
                                         rejected suggestions stay visible
```

Use `@now` at the start of a paragraph to delegate an immediate task, or `@note` to leave an editorial note for the Assistant later. Assistant handles broader research, review and coordinated edits. Every proposed change needs your explicit approval; nothing is inserted or rewritten automatically.

## Run it

Requires Linux or macOS, Python 3.10+, Node 22+ and npm.

```bash
npm ci
```

**Codex**

```bash
codex login   # if not already signed in
npm start
```

**DeepSeek**

```bash
export DEEPSEEK_API_KEY="..."
npm start -- --backend deepseek
```

Open the login link printed in the terminal. The project folder defaults to `local/`; pass `--project "/path/to/project"` to use another folder. Set `DEEPSEEK_MODEL=deepseek-flash` for the faster DeepSeek model, or `DEEPSEEK_BASE_URL` to change the endpoint.

## Documentation

- [BUILD.md](BUILD.md) — intentions, philosophy and product boundaries.
- [ARCHITECTURE_REVIEW.md](ARCHITECTURE_REVIEW.md) — app, server and agent boundaries, storage, records and the improvement surface.
- [DOCUMENT_OPERATIONS.md](DOCUMENT_OPERATIONS.md) — the shared manuscript model, review rules and tool contract for both backends.
- [CONTEXT_REVIEW.md](CONTEXT_REVIEW.md) — how context is assembled, how the thin DeepSeek harness runs, and what the inspector records.
- [NEXT_SESSION.md](NEXT_SESSION.md) — development setup, verification and remaining work.
- [REUSE_REVIEW.md](REUSE_REVIEW.md) — dependency and reuse choices.
