# Folio

> **Own your writing.** Keep your voice, your draft and the final say—an AI collaborator works inside your manuscript, not on top of it.

Folio is a local, single-editor writing workspace. You write in a clean manuscript; an agent reads a frozen revision and project files, then proposes exact block changes. You review those changes where they belong—on the manuscript itself—before anything is applied.

## Writing with Folio

![Chat-style tools rewrite the whole draft; Folio works on one precise block while you keep writing](assets/writing-with-folio.svg)

A chat-style agent tends to pull the draft into its own context and hand back a full rewrite; over time the agent writes the whole thing. Folio keeps the manuscript in place: ask at the exact paragraph with `@now`, or use Assistant for broader work. The agent proposes changes only for that location, only the proposed block locks for review, and you keep writing everywhere else. Nothing is applied until you **Accept**.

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
