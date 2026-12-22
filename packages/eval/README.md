# @bangerpage/eval

A developer tool that measures how well an AI builds a Banger deck from the npm skill and the CLI. It is private to this repository and is not published to npm.

For each task it creates a throwaway directory outside the repo, installs `@bangerpage/cli` and the skill into it, lets `claude -p` build a deck there, then scores the result with `banger check --json` and `banger snap`. Run it before and after a change to `skill/` or to a component default, and compare the two sets of runs.

It measures three things: the deterministic check of the final deck (warning counts, raw and de-duplicated, and diagnostics), the process (how often the AI looked inside `node_modules/@bangerpage/**` or outside the run dir, how often it ran `check` and `snap`, how many times it wrote the deck, tool failures, turns), and the AI's own report (the three sections of the `banger feedback new` draft). The snap images are for a person to look at.

## Requirements

- the `claude` CLI, signed in with a subscription or with `ANTHROPIC_API_KEY` in the environment
- `npm` and network access (every run installs the CLI from the registry)
- Chrome or Chromium for `banger check` and `banger snap` (`PLAYWRIGHT_BROWSERS_PATH` and `BANGER_NO_SANDBOX` are inherited)
- Node 22 or later

Every child process gets an environment built from an allowlist for its stage, and nothing else of your environment reaches it, whatever the variable is called:

- setup (`claude --version`, `npm view`, `npm install`, `banger skill install`, the guard probe): `PATH`, `HOME`, `USER`, `LOGNAME`, `SHELL`, `TERM`, `LANG`, `LANGUAGE`, `TZ`, `LC_*`, `TMPDIR` and `XDG_CACHE_HOME`, the proxy and CA variables (`HTTP_PROXY`, `HTTPS_PROXY`, `NO_PROXY`, `SSL_CERT_FILE`, `SSL_CERT_DIR`, `NODE_EXTRA_CA_CERTS`) and `npm_config_registry`, `npm_config_cache`, `npm_config_proxy`, `npm_config_https_proxy`, `npm_config_userconfig`. No credentials.
- generate (`claude -p`): the same base, the proxy and CA variables, `PLAYWRIGHT_BROWSERS_PATH` and `BANGER_NO_SANDBOX`, and the credentials. A subscription run uses your real `HOME` and `CLAUDE_CONFIG_DIR`. An API key run passes `ANTHROPIC_API_KEY` and `CLAUDE_CODE_OAUTH_TOKEN` and nothing else from `ANTHROPIC_*`, so `ANTHROPIC_BASE_URL` and the like do not reach `claude`.
- grade (`banger check` and `banger snap`): the base, the proxy and CA variables, `PLAYWRIGHT_BROWSERS_PATH` and `BANGER_NO_SANDBOX`. No credentials.

## Usage

Run these from the repo root:

```sh
# A smoke test: one task, one run, with the default CLI (`next`).
pnpm eval --task nested-chapters --n 1

# Does the AI pick the right features when nobody names them? The `open-*` tasks give only a memo of the talk.
pnpm eval --task open-talk --cli 0.7.0

# Try a wording change in the skill without touching tracked files: copy `skill/` somewhere, edit the copy, and measure it.
cp -R skill /tmp/skill-b
pnpm eval --skill /tmp/skill-b --label skill-b

# Measure a core default change: cut a release candidate, then pin both the CLI and the grader.
pnpm eval --cli 0.3.1-rc.5 --grader-cli 0.3.1-rc.2 --label after

# Compare two sets of runs.
pnpm eval:compare before after
```

Flags of `pnpm eval`:

- `--task <id>`: one task (default: all)
- `--n <1-20>`: runs per task (default 3)
- `--cli <version|dist-tag|x.tgz>`: the CLI the AI uses (default `next`). A dist-tag is resolved once, at the start, to an exact version that every run installs.
- `--grader-cli <version|dist-tag|x.tgz>`: the CLI that runs the final `check` and `snap` (default: the resolved `--cli`). Keep it fixed while you vary `--cli`, so decks are counted the same way on both sides.
- `--skill <dir>`: use this directory as the skill instead of the bundled one. It must contain `SKILL.md`.
- `--model <name>`: the model alias or id (default `sonnet`)
- `--label <name>`: the name of the result set (default: the UTC start time). An existing label is refused.

A relative `--skill` or `--cli x.tgz` is resolved against the repo root, so the current directory does not matter. Absolute paths are used as they are.

Only one eval runs on a machine at a time: it takes a lock at `~/.cache/banger-eval/lock` and a second one exits with code 2. Ctrl-C ends the running `claude`, removes the run dir and exits with 130.

Exit codes: 0 when every run is valid, 1 when some run is invalid, 2 for a usage or environment problem, 130 when interrupted.

## Reading the results

Each run is saved under `packages/eval/results/<label>/<task>-<k>/`, which is git-ignored. Do not commit it.

- `result.json`: the scores (schema 1, see below)
- `transcript.jsonl`: the `claude` stream, with secrets, the home path, the account name and e-mail addresses hidden and image payloads left out
- `draft.md`: the AI's feedback draft
- `deck/`: the text files the AI wrote in the run dir, scrubbed like the transcript
- `local/`: `local/snap/` holds the PNG of every state of the deck and `local/deck/` the images the AI wrote. They are not scrubbed: keep `local/` on your machine and do not share it

Fields of `result.json` worth knowing:

- `valid`: false only when the harness or the environment failed (`invalidReasons`: `agent-failed`, `agent-timeout`, `check-failed`, `snap-failed`, `hook-selftest-failed`, `unexpected-denial`, `skill-runtime-mismatch`, `cli-mismatch`, `output-limit`, `process-leftover`, `harness-error`) or when the AI tried something forbidden (`forbidden-attempt`). Look at the transcript of an invalid run; it is kept.
- `agent.outputLimit`: `null`, or `{ limitBytes, droppedBytes }` when the agent's output went over the limit and the run was stopped (`output-limit`).
- `leftoverProcesses`: true when a process group of the agent, `check` or `snap` still had members after the grace period (`process-leftover`).
- `deckOutcome`: `ok` (check returned JSON), `no-deck` (no `index.html`) or `unrenderable` (check could not render the deck). The last two are the AI's failures; they stay in the comparison as counts, and their check metrics are left out.
- `expectations`: whether the deck has the stops, the text and, for a task that asks for it, the nesting the task expects.
- `uses`: the content components and notable attributes (`data-effect`, `data-lit`, `focus`, `size=3xl` and so on) in the deck. After adding a component, add material that suits it to an `open-*` task without naming it, and see here whether the AI finds it. `eval:compare` prints how many runs used each one.
- `limitHit`: `turns` or `budget` when the run stopped at a limit. It is recorded, not judged.
- `visible`: the skills, MCP servers and tools the AI could see. Built-in skills of `claude` cannot be turned off, so they are recorded here, and a comparison stops when the lists differ.
- `cliVersion` is the CLI the AI used; `graderCliVersion` is the CLI that scored the deck. `model` is the resolved id.
- `cost.usd` comes from `claude`. With a subscription it is not a bill; read it together with `auth`.

`pnpm eval:compare <A> <B>` prints, per task, the median and range of each metric and marks a difference as `changed` only when the two ranges do not overlap. With fewer than 3 valid runs on a side it says `n<3`. It refuses to compare (exit 2, no table) when the model, the grader CLI version or the list of visible skills, MCP servers and tools differs, unless `--force` is given. Differences in the builder CLI version, the task, the prompt and the limits are printed at the top of the table and do not stop it.

## What a run is allowed to do

The AI gets `Read`, `Write`, `Edit`, `Bash`, `Glob`, `Grep` and `Skill`, with the settings sources limited to the run dir (`--setting-sources project`) and no MCP servers (`--strict-mcp-config`), so your CLAUDE.md, personal skills and claude.ai connectors are not passed on. `banger feedback send` without `--dry-run` and `gh` are stopped by a hook, and `gh`, `open` and `xdg-open` resolve to refusing shims, so nothing is sent anywhere. The harness never runs `banger feedback`. A run that tries is marked invalid.

Reading outside the run dir is not blocked; it is counted (`internalReads`).

A descendant that starts its own process group is not detected or stopped, on a best-effort basis: a grandchild that left through `setsid`, a command the agent's Bash tool left running in the background, and the browser that `check` and `snap` start.

With a subscription, `claude` keeps its credentials in your `CLAUDE_CONFIG_DIR` (or `~/.claude`), so a run creates `projects/<slug of the run dir>` there; it is removed when the run ends. With `ANTHROPIC_API_KEY` set, each run uses a config dir inside its run dir instead.

## Limits

Defined as `LIMITS` in `src/agent.ts`: 100 turns, 5 USD and 60 minutes for the agent; `npm view` 1 minute, `npm install` 5 minutes, `skill install` 1 minute, `check` 5 minutes, `snap` 10 minutes. The agent's stdout is limited to 256 MiB in total and 8 MiB per line (a longer line is replaced by a marker), and the stdout of every other command to 32 MiB; only the last 64 Ki characters of stderr are kept. A run that goes over is invalid. A full eval costs at most `n × tasks × 5` USD.

## Development

```sh
pnpm -C packages/eval test        # no claude, no network
pnpm -C packages/eval typecheck
```

The tests that drive the runner use fake `claude`, `npm` and `banger` commands. `src/draft.contract.test.ts` runs the built CLI, so build the workspace first.
