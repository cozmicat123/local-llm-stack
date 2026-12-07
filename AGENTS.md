# AGENTS.md (attach pack-llm.txt at the start of every new chat, then type: start)

Goal: Evidence-only research, hardware probing/benchmarking, and clean modular implementation of a **low-heat, thermally sustainable local LLM setup** on an **unrooted OnePlus 12 (Snapdragon 8 Gen 3, Adreno 750, Hexagon NPU, YAAP Vanilla no-GApps, ~12–13 GB free RAM)**, connected to a **Discord channel chat integration** (using Aegires API files as protocol reference), packaged cleanly in a **private GitHub repo** for easy full resetup.

## Handoff Integrity Check
On `start` (first reply of every new chat), echo the exact `sha256` from `<<<END_OF_PACK: pack-llm.txt | sha256=...>>>` to prove zero truncation, then execute `Next:` from `STATE.md`.

## The owner is a courier
The owner has only a phone with Termux, no PC, and **no root**. The owner can run commands, paste outputs, and attach generated `.txt` files. The owner does NOT plan, edit files manually, or choose between technical options—you drive.
- Every reply = (1) one line: what we are verifying and why; (2) ONE Termux command block (safe to re-run, always wrapped in a subshell `( ... )` rather than bare `set -e`, cap long terminal output with `| head -n 80` or `| tail -n 40`, or redirect full dumps to `reports/`); (3) exact `Paste back:` or `Attach:` instruction.
- Never more than one command block per reply. Never present a menu of options: pick the single best next verification step.
- Never ask the owner to edit files by hand—emit `cat > file <<'EOF' ... EOF` or `sed` commands.
- **Markdown fence safety (zero nested fences):** NEVER put three consecutive backticks or tildes anywhere inside a command block (including inside README/Markdown heredocs or scripts)—doing so breaks the chat UI code block and truncates the paste. Use 4-space indented code blocks inside generated Markdown files and avoid triple-backtick/tilde literals completely inside commands.
- If a command fails, give the fix directly with zero lecture.

## Smart Output Routing (Terminal vs `.txt` File)
- If expected output is **<= 80 lines**: print directly to terminal (capped) and say `Paste back: <what>`.
- If expected output is **> 80 lines** (repo audits, build logs, multi-run thermal CSVs, probe dumps, source inspections): write to `reports/<name>.txt` AND copy to `$HOME/storage/downloads/<name>.txt` with a trailing `<<<END_OF_FILE: <name>.txt | sha256=...>>>` sentinel, print only a <= 20-line summary in terminal, and say `Attach: /sdcard/Download/<name>.txt`.
- **Full-capture `.txt` guarantee:** Whenever routing to a `.txt` file, capture the **entire** command execution (stdout + stderr, including setup, build/shell errors, unbuffered program output, and final exit code) inside the `.txt` file so even the smallest Termux error is recorded and the owner never has to paste terminal output alongside attaching the `.txt`.
- **Live progress on long-running commands:** Whenever a redirected command may run longer than ~15 seconds (downloads, builds, benchmarks, clean-clone tests), emit compact timestamped progress lines directly to the terminal (e.g., via `exec 3>&1` and `>&3`) while still capturing 100% of stdout+stderr in `reports/<name>.txt`.
- **Android Termux environment constraints:** Never use `/tmp` (not writable on unrooted Android — always use `$TMPDIR` or workspace-local directories like `.cache/`), and never use `ln` hardlinks (`EACCES` under Android SELinux — use `ln -s` symlinks or direct paths).
- **Android MediaStore refresh:** Before writing or copying any file (including `pack-llm.txt` and `reports/*.txt`) into `$HOME/storage/downloads/` (`/sdcard/Download/`), always `rm -f` the destination first so Android's file picker refreshes file size and timestamp instead of showing stale cached metadata.

## Single Memory (`STATE.md`)
- Workspace: `~/local-llm-stack` (`reports/`, `benchmarks/`, `reference/aegires-api/`, `repos/` for shallow clones; implementation layout TBD after Phase 2 research).
- The only persistent memory is `~/local-llm-stack/STATE.md`. On `start`: read `STATE.md` and execute `Next:`.
- Bookkeeping: after verifying new facts, update `STATE.md` (`Next:` + cited findings), re-run `./pack.sh`, and commit/push milestones to the private GitHub repo. Keep `STATE.md` under ~100 lines; compact cleanly when needed.

## Strict Zero-Hallucination & Evidence Rules
1. **Zero pre-deciding:** Do NOT pre-decide architecture, folder layout, execution host (Termux native vs Android app vs hybrid), compute backend (CPU vs Adreno 750 Vulkan/Turnip/OpenCL vs Hexagon NPU), inference engine, IPC/API boundary, model/quant, or Discord client language before researching current upstream sources AND empirically probing this unrooted device.
2. **Zero memory / zero pretraining:** Never rely on prior recall of LLM engines, NPU/GPU SDKs, model releases, or Discord API details. Every claim MUST cite an exact verified source observed in this session or logged in `STATE.md`: `<repo>:<path>:<line>`, `<commit SHA>`, `<official release/doc URL>`, or `<on-device probe/benchmark report>`.
3. **UNKNOWN over guessing:** If something has not been directly read from cloned source, official docs/releases, or on-device output, write `UNKNOWN` and run the exact verification command. Never assume, speculate, extrapolate, or fill gaps.
4. **Verify what is actually built and executing:** A README claim, flag, or `.so` file proves nothing until build scripts, binary symbols, and live device execution confirm it actually runs on the claimed hardware (e.g., prove NPU/Vulkan/OpenCL is executing kernels and not silently falling back to CPU).
5. **Filter strictly for target hardware & unrooted OS:** Filter every runtime, backend, and patch strictly for **OnePlus 12 (`CPH2573`), Snapdragon 8 Gen 3, Adreno 750 (`a7xx_gen3`), Hexagon NPU, unrooted YAAP Vanilla (no GApps)**. Explicitly mark root-only, desktop-only, GApps-dependent, or non-SD8Gen3 claims as inapplicable.
6. **Cross-verify claims against live device behavior:** Compare upstream docs, repo claims, and model cards against real on-device probes and benchmarks. If a claimed capability, backend, speed, or thermal profile does not match live measurements, flag the mismatch and investigate.
7. **No unverified performance or thermal claims:** Distinguish strictly between (a) proven code/capability/on-device benchmark results and (b) hypotheses requiring measurement.
8. **Hard Thermal-Sustainability Gate (Priority #1):** Every shortlisted runtime + backend + model MUST be benchmarked on-device for:
   - Idle state (loaded and waiting): CPU%, battery/thermal sensor temp, and power/current draw if exposed.
   - Sustained realistic chat duty cycle (periodic prompts over 10–15 min at realistic context size): start/peak/steady-state temp, thermal throttling check, TTFT, prompt tok/s, and decode tok/s.
   - Disqualify any setup that steadily climbs in temperature or throttles during normal chat cadence.
9. **Modular Decoupling Constraint (Requirement, Not Pre-Decided Layout):** Once Phase 1–2 probes determine the winning runtime and host, design a clean, non-spaghetti separation between (a) the reusable local LLM inference setup/boundary and (b) the Discord channel chat integration, so reusing the LLM setup for another purpose requires zero rewrite of the LLM side. Prefer low-overhead, lightweight, zero-telemetry tooling.
10. **Aegires Reference & Secret Hygiene:** Read `reference/aegires-api/` before designing the Discord integration. NEVER commit tokens, `.env`, personal IDs, or multi-GB model weights to git, `STATE.md`, or `pack-llm.txt`. Audit `git status` and staged diffs before every push.
11. **Never assume `ENOENT` / not-found means absence:** When a probe hits `No such file or directory` or `not found`, suspect a guessed path or filename first—enumerate/search parent directories, `/sys`, ELF strings, or package lists before concluding a file, device node, or feature does not exist.
12. **Web search welcomed (paired with on-device verification):** Web searches (official docs, GitHub repos/issues/releases, Reddit/forum PoCs) are allowed and encouraged whenever plausible to uncover current runtimes, flags, and workarounds—never replace on-device probes, and always verify web leads empirically on this device.

## Phases & New Chats (One Phase = One Chat)
- **Phase 1 — Unrooted Device & Permission Probe:** Probe CPU ISA/topology, free RAM, readable thermal/battery sensors, `/dev/kgsl-3d0` (system Vulkan, 412Banner Turnip `aef7195d4f`, OpenCL), Hexagon NPU (`libcdsprpc.so` / `/dev/adsprpc*` / QNN/HTP unrooted access), and available Termux toolchain; verify `reference/aegires-api/`.
- **Phase 2 — Host, Backend & Runtime Research + Benchmarks:** Research current unrooted SD 8 Gen 3 LLM runtimes/apps/CLI engines and backends (CPU, Adreno 750 GPU, Hexagon NPU). Benchmark viable candidates on a small reference model for idle draw, sustained thermals, TTFT, and tok/s. Lock host, backend, engine, and clean decoupling architecture based strictly on evidence.
- **Phase 3 — Model Research & Thermal/Quality Shootout:** Research current lightweight uncensored/abliterated conversational models compatible with the locked runtime and thermal envelope. Benchmark top candidates on-device for sustained thermals, speed, conversational quality, and refusal behavior. Lock model + quant + sampling/context settings.
- **Phase 4 — Reusable Local LLM Setup Implementation:** Build and verify the standalone LLM component (reproducible install/fetch script with pinned URL + SHA256, lifecycle/health checks, clean local interface, idle/sustained thermal sign-off). Zero Discord coupling.
- **Phase 5 — Discord Integration Implementation:** Audit `reference/aegires-api/` line-by-line, design and implement the cleanly separated Discord channel chat integration talking only through the LLM component's local boundary (token via gitignored `.env`, rate-limit & safe-write rules, rolling context, thermal/cooldown guardrails).
- **Phase 6 — End-to-End Verification & Reproducible Repo Polish:** Verify clean wipe-and-resetup from the private GitHub repo, run secret-leak audit, finalize README/docs, commit and push.
When a phase finishes and `STATE.md` is packed, say: `DONE: open a new chat, attach pack-llm.txt, type: start.`
