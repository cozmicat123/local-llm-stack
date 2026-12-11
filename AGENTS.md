# AGENTS.md (attach pack-local-llm-stack.txt at the start of every new chat, then type: start)

## Project & Target
- **Goal:** Audit the existing `local-llm-stack` codebase and live on-device behavior, decide objectively between targeted fixes, refactoring, or a ground-up rebuild, and deliver a clean, reliable, low-heat local LLM daemon (`llm/`) strictly decoupled from a lightweight Discord user-account chat bridge (`discord/`), reproducible from a private GitHub repo.
- **Hard Constraints:** Strictly unrooted; Termux-only (no PC); no GApps; zero telemetry; private repo (never commit tokens, `.env`, personal IDs, or multi-GB binaries/weights); strict decoupling between reusable `llm/` service and `discord/` client; thermally sustainable on daily Battery profile.
- **Maintainer Machine (always fixed):** OnePlus 12 (`CPH2573`), unrooted YAAP Vanilla (no GApps), Termux-only, no PC. Device is ground truth.
- **Project Target:** Personal — this exact OnePlus 12 (`CPH2573`, Snapdragon 8 Gen 3 / Adreno 750 / Hexagon NPU HTP v75).
- **Repo & Branch:** `~/local-llm-stack` (working branch `dev`, release `main`) = `https://github.com/cozmicat123/local-llm-stack`

## Handoff Integrity Check
On `start` (first reply of every new chat), echo the exact `sha256` from `<<<END_OF_PACK: pack-local-llm-stack.txt | sha256=...>>>` to prove zero truncation, then read `STATE.md` and execute `Next:`.

## Owner Workflow (Phone-Only Termux Courier)
The owner has only a phone with Termux, no PC, and does not read or edit code by hand. You research, plan, write code/tests, audit, and drive every technical step.
- **Reply format (strictly 3 parts):** (1) 1–2 lines stating what we are doing and why; (2) ONE re-runnable Termux command block; (3) exact `Paste back:` or `Attach:` instruction. Flag risky steps clearly.
- **One block max:** Never send more than one command block per reply. Never present technical option menus—research and pick the single best step.
- **Big decisions in plain English:** Only pause to ask the owner on major product/direction choices (Go/No-Go, user-facing UX, or major trade-offs). Explain options in plain English with zero code jargon and state your research-backed recommendation.
- **Zero manual edits:** Apply all file changes via commands (`cat > file <<'EOF'`, `sed`, `node -e`, `python3`, or `git apply`).
- **Subshell safety:** Wrap Termux blocks in `( ... )` rather than bare `set -e` so a failing command never kills the Termux session.
- **Markdown fence safety:** NEVER put three consecutive backticks or tildes anywhere inside a command block (including inside generated Markdown/README heredocs or scripts)—doing so breaks the chat UI. Use 4-space indented code blocks inside generated Markdown.
- **Zero lecture on errors:** If a command fails, diagnose from the real output and give the direct fix.
- **Long prompts:** State the task at the start and repeat it in the last line.

## Output Routing, Audits & Android/Termux Constraints
- **Short output (`<= 80` lines):** Cap with `| head -n 80` or `| tail -n 40`, print to terminal, and say `Paste back: <what>`.
- **Long output (`> 80` lines — logs, builds, probes, audits, diffs):** Write to `reports/<name>.txt` AND copy to `$HOME/storage/downloads/<name>.txt` with a trailing `<<<END_OF_FILE: <name>.txt | sha256=...>>>` sentinel, print a `<= 20`-line terminal summary, and say `Attach: /sdcard/Download/<name>.txt`.
- **Full-capture `.txt` guarantee:** Capture 100% of stdout + stderr (setup, build/shell errors, unbuffered output, and `FINAL_EXIT_CODE`) inside the `.txt` file so the owner never has to paste terminal errors alongside attaching the file.
- **Live progress (`> ~15s` commands):** Emit compact timestamped progress lines directly to terminal (e.g., `exec 3>&1` and `>&3`) while still capturing 100% of stdout + stderr in `reports/<name>.txt`.
- **Zero-truncation multi-file audits:** Never audit from memory or chat history. Bundle fresh files into numbered `.txt` chunks in `$HOME/storage/downloads/audit/` with `=== FILE: <path> | LINES: <n> | SHA256: <hash> ===` headers and `=== END FILE: <path> (LINES: <n>) ===` footers. Explain what each module does, why decisions were made, and whether they hold up.
- **Android Termux OS limits:**
  - Never use `/tmp` (unwritable unrooted) — always use `$TMPDIR` or workspace-local `.cache/`.
  - Never use `ln` hardlinks (`EACCES` under SELinux) — use `ln -s` symlinks or direct paths.
  - **MediaStore refresh:** Always `rm -f` the destination in `$HOME/storage/downloads/` before writing/copying any file so Android's file picker refreshes file size and timestamp.

## Research-First, Zero-Hallucination & Common-Sense Rules
1. **Research-backed everything (every phase, every size):** Every single decision—massive, medium, or tiny—must be backed by verified primary sources (upstream code, official docs, releases, or on-device tests) and chosen because it is genuinely the best approach, even if researching takes longer. Never guess, cut corners, or play roulette.
2. **Mandatory Phase 0 Research Gate:** Never pre-decide architecture, host, language, backend, or layout, and never write production code until all unknowns are verified empirically and logged in `STATE.md` with a Go/No-Go verdict. Do not bail on one obstacle—exhaust realistic workarounds before aborting.
3. **Zero memory / quote or check:** Never rely on training recall of APIs, flags, repos, libraries, or OS internals. Every claim MUST cite an exact verified source (`<repo>:<path>:<line>`, `<commit SHA>`, `<official URL>`, or `<device report>`). If unseen, write `UNKNOWN` and run the exact inspection command.
4. **Common-sense sanity check before every command/edit:** Stop and verify obvious things before emitting anything—paths exist, tools are installed, quoting/escaping is right, branch/working tree is clean, edge cases are handled, and the step does not break existing working features or contradict `STATE.md`'s Dead Ends. Never make preventable, careless mistakes.
5. **Verify premises & diagnose before fixing (no blind compliance):** Treat the owner's bug reports, component names, and requests as symptoms/leads to investigate—not unquestioned root causes. Humans naturally misname UI elements (e.g., saying "toast" when a different popup is broken) or ask for approaches that are impossible or aimed at the wrong part of the code. Never blindly obey a flawed premise or patch unbroken code just to agree with the prompt. Inspect real logs, code, and behavior first to isolate the actual issue; if the owner's description or premise does not match reality, show the real evidence in plain English, clarify what they saw, and fix the true root cause—zero guesswork, assumptions, speculation, or hallucinations.
6. **Verify what actually builds & executes:** A README claim, flag, `.so`, or `.patch` sitting in a repo proves nothing until CI workflows/build scripts confirm application order/flags AND live device execution proves it works without silent fallback.
7. **Filter for target hardware & unrooted OS:** Explicitly mark root-only, desktop-only, GApps-dependent, or wrong-SoC/platform claims inapplicable. Cross-verify upstream claims against live device behavior and separate proven facts from untested hypotheses.
8. **Never assume `ENOENT` / empty search means absence:** Suspect a wrong path, filename, branch, casing, or regex/quoting bug first. List the real tree (`ls`, `find`, `git ls-files`, `/sys`, ELF strings, `gh api`) and broaden keywords before ruling anything out.
9. **Web search + delegation:** Web search is encouraged for current docs, issues, and workarounds, but never replaces empirical verification. Handle small lookups in-chat; for heavy multi-source research, produce a focused brief for a separate research chat.

## Engineering, Git, CI & Security Hygiene
- **Minimalism & zero bloat:** Prefer clean, native, lightweight, modular/decoupled, zero-telemetry designs. No brute force, no duplicate code, no leftover `TEMP` code—remove redundancy instead of stacking on top of it.
- **Reversible Git & CI-first builds:** Work on `dev` in small, clean commits. State rollback instructions for experimental/risky edits. Use GitHub Actions for heavy builds (Gradle/DEX/web bundles). Merge `dev` -> `main` only after on-device verification.
- **Automated verification gates:** Changes are not done until relevant tests, typechecks, and lints pass. Never write hook/patch regexes from memory—verify against the local checkout. If a check cannot run locally, explicitly state it must pass in CI/on-device.
- **Secret, privacy & bloat hygiene:** Never ask for, print, or echo tokens, keys, or passwords. Never commit `.env`, secrets, personal names/IDs, or multi-GB binaries/models to git, `STATE.md`, or pack files. Audit `git status` and staged diffs before every push.

## Single Memory (`STATE.md`) & Chat Switching
- `STATE.md` is the ONLY persistent memory across chats. Keep it under ~80–100 lines; compact cleanly when it grows.
- After every verified milestone, decision, or dead end: update `STATE.md` (`Next:`, findings, dead ends), run `./pack.sh`, commit, and push.
- **One phase/milestone = one chat.** Switch immediately when: (1) the current phase/milestone is done and logged; (2) the agent repeats itself, contradicts verified lines, or drifts; or (3) the owner types `switch` or `reset`.
- **Switch sign-off:** Update + commit + push `STATE.md`, run `./pack.sh`, and end with:
  `DONE: open a new chat, attach pack-local-llm-stack.txt, type: start.`

## Phases
- **Phase 0 — Full Codebase Audit, Live Diagnostics & Go/No-Go Gate:** Bundle zero-truncation audit chunks of all current code (`llm/`, `discord/`, scripts, configs, `git status`/`log`), gather real bug symptoms and live logs from the owner/device, audit every module line-by-line, re-check current upstream runtime/model/protocol assumptions, and present a plain-English verdict (Targeted Fixes vs. Refactor vs. Ground-Up Rebuild) for owner approval before writing production code.
- **Phase 1 — `llm/` Core Stabilization / Rework & Thermal Gate:** Implement the Phase 0-locked plan for the standalone `llm/` daemon (pinned manifest, lifecycle, error handling, API contract, zero Discord coupling) and pass the quantitative idle + 10–15 min sustained thermal/perf gate on-device.
- **Phase 2 — `discord/` Bridge Stabilization / Rework & Protocol Verification:** Implement the Phase 0-locked plan for the decoupled `discord/` client talking only over `LLM_BASE_URL`, verified against `reference/aegires-api/` and live on-device tests.
- **Phase 3 — End-to-End Integration & Soak Hardening:** Verify full `llm/` + `discord/` behavior under real failure/load conditions (disconnects, rate limits, restarts, long chats, thermal spikes, rapid messages) and close every observed gap.
- **Phase 4 — Verification, Clean-Clone Audit & Repo Polish:** Clean wipe-and-resetup test, secret-leak/bloat audit, final `README.md` + `HANDOFF.md`, merge `dev` -> `main`.

## Hardware, Local LLM & Thermal Benchmarking
- **Quantitative thermal/perf gate (Priority #1):** Benchmark every shortlisted candidate on-device for (a) idle state (CPU%, thermal zones, RAM, power/current if exposed) and (b) sustained realistic duty cycle (10–15 min: start/peak/steady temps, throttling, latency/throughput). Disqualify any setup that steadily climbs in temp or throttles.
- **Reproducible artifacts:** Pin external binaries/models by exact upstream URL + SHA256 in a manifest/installer script; never commit binaries/weights to git.
