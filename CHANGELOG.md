# Changelog

## 0.8.1

### Runtime (`@bangerpage/core`)

- A link to a frame's id (`<a href="#detail">`) or a Tab press onto an element off screen no longer scrolls the stage and leaves every later stop out of place.
- An element that is not shown yet (`data-step`, a `bang-list` item) stays invisible in `snap`, PDF and `check` when the deck's own CSS sets `opacity` on it or it has `show="near"`. It used to appear there, though not in the live view.
- A `data-step` that is not a whole number no longer leaves the talk stuck on that stop: it rounds up, and `ready()` (so `banger check`) reports it once.
- `lang` on a `bang-frame` inside another frame is ignored, as the check says; it used to hide that frame in the other languages.
- `bang-chart` holds still whenever motion is off (`motion="none"`, the `m` key, reduced motion, export, the presenter window), also when its option says `"animation": true`, and it redraws in the new colours when the theme changes.
- `bang-code` reports a line that is cut off from the layout at the time of `ready()`. A width measured before the web font arrived could fail `banger check` for a deck that fits.
- The lines `bang-code` has not shown yet are no longer read by a screen reader or copied with a selection in the live view.
- A deck with one language aims the camera at a focus stop again once its web font arrives.
- Space advances from a link that has focus (Enter still opens it), Space and Enter are left to a `<video controls>` or `<audio controls>` that has focus, holding `o`, `f` or `m` no longer flips the setting back and forth, the letter keys work with Caps Lock on, and `f` does nothing where the browser has no fullscreen.
- Pressing `p` a second time brings the presenter window forward instead of loading it again, so the elapsed time stays. A window that joins a `?sync=` pair takes the position and the language of the window already there, so a move made while the presenter window was loading is not lost.
- A `history.replaceState` that the browser refuses (Safari does after many calls in a short time) no longer stops the presenter window from following.
- `bang-list` items that are not shown yet no longer flash when the deck opens.
- `url(sprite.svg#abc)` in a `bang-free` is not reported as a colour code, a `bang-notes` without `lang` next to per-language ones is not reported as a missing translation, the `lang` warning of `bang-code` suggests a syntax name that works, and a screen reader reads the name of a roadmap band once.
- `bang-roadmap`: a `bang-plan` or `bang-lane` replaced by an identical copy keeps its steps, a roadmap taken out of the page and put back follows its width again, and a screen reader no longer reads the name of a lane that is cut off entirely.

### CLI (`@bangerpage/cli`)

- A deck without stops (no `bang-stop` inside a `bang-path`) is an error for `check`, `snap`, `export`, `time` and `publish`. `check` used to answer `ok: 0 stops, no problems`.
- `.bangerignore` rules match names with dakuten and other combined characters whichever way the file system stores them. A rule typed in an editor could miss a file made in Finder, and the file was published.
- `banger preview`: a deck can no longer leave a Service Worker that keeps reading whatever is previewed later on the same port (a registration gets a script that unregisters it). A request that a proxy passed on is a shared view even when it is addressed to `127.0.0.1`, so it does not see the account or the files `publish` leaves out. Video and audio play in Safari (the server answers `Range` requests), `--port 80` and a deck at the root of the file system work, an entry file that disappears and comes back reloads by itself, and `--port` rejects a value that is not a whole number.
- `banger unpack` stops rather than write through a symbolic link inside the output folder, keeps `url(&quot;data:...&quot;)` and each data URI of a `srcset` intact, and reports a folder given as the source or a failed write as a usage error.
- `banger publish` refuses a `.banger/deck.json` (or `.banger`) that is a symbolic link and writes the record readable by you only. It uploads only to an `https` address with `PUT` and does not follow a redirect.
- Text that comes from a deck, a file name or banger.page is printed with control characters escaped, so it cannot move the cursor, hide a line or set the clipboard in your terminal.
- A `.bangerignore` rule with many `*` no longer stalls `publish` and the shared preview.
- `banger feedback send` also stops on a banger.page token in the draft. With `--via inbox`, a wrong `BANGER_HOST` is reported as such, and a timeout or an answer without an id says the message may have arrived and to run the same command again.
- `banger theme init` and `theme apply` replace the file in one step, so a failure part way cannot leave the deck empty.
- `banger init --help` and `banger skill --help` print the usage, a browser that is installed but cannot start says why instead of asking you to install one, and a network that cannot reach the npm registry no longer delays every command by the update check.

### Eval harness (@bangerpage/eval, not published)

- A run no longer copies what a symbolic link made by the agent points at (the draft, the snap images) into the results, and transcripts also hide banger.page tokens, AWS keys and private key blocks. Closing the terminal or a SIGTERM stops the agent too, a failed setup marks that run invalid and goes on to the next one, and `Exit code 127` or `143` is no longer counted as a `check` that found problems.

## 0.8.0

### Runtime (`@bangerpage/core`)

- `bang-chart` can reveal the bars of one bar series one step each: `step="1" step-unit="point"` shows the axes and the legend on step 0 and adds one bar per step in category order, while the axis range, the ticks and the bars already shown stay as they are with every bar. A missing value (`null` or `"-"`) keeps its place on the axis and takes no step; 0 and negative values are bars. The point drawing never animates, live or exported.
- `highlight-point` names one category of that chart, and its bar gets the theme's highlight color (a label outside the bar turns large and takes the color too) on the step after the last bar (four bars from `step="1"` appear on steps 1 to 4 and the highlight on step 5; a stop without `steps` runs to step 5). Without `step`, `highlight-point` shows every bar with the highlight from the start. The name must equal the axis category exactly; a number category is compared as written by `String(number)`. A screen reader reads the chart as one image described by the bars on screen and the highlighted one.
- `ready()`, and so `banger check`, warns with the chart's selector when `step-unit` is not `point`, when `step-unit="point"` has no valid `step`, when `highlight-point` sits next to a series `step`, when the chart is not one bar series on a category and a value axis with finite values (several series, `stack`, `dataset`, a value axis bound that cuts a bar and so on), and when `highlight-point` matches no category, several categories or a missing value. The chart then draws as without the attribute; a series `step` keeps working as before. A warning of a chart in another language than the one shown is not reported.
- New element `bang-roadmap`, with `bang-lane`, `bang-plan` and `bang-period`: lanes of plans on a date axis (`2028`, `2028-03`, `2028-03-15`, `2028-Q1`) or a number axis (weeks, sprints), both ends included. `bang-stop` gains `window` (a unit, `a/b`, or the `id` of a `bang-period`): stops on the same frame slide and stretch only the time axis, so the lane names, the text size and the rows of the plans stay while the talk goes from the whole year to a quarter and on to the next. A plan inside a plan is a detail that opens when the window is at most half of the whole range. The axis shows quarters and months (years beyond 366 days), the periods' labels, or `tick="Week {n}"`, in the deck's language. `data-step` and `data-lit` work on lanes and plans; `focus` and `bang-pen` point at the whole roadmap. A move slides live and cuts on export, with `motion="none"`, the `m` key's none, reduced motion and in the presenter window. `ready()`, and so `banger check`, warns about invalid dates, plans outside the range, overlapping periods, a `window` that names nothing or reaches outside the range (naming the stop that supplies it), labels that do not fit a band shown whole, and a roadmap too tall for its space.
- A `bang-chart` label inside a bar (the ECharts default position) without a `color` now gets a colour that reads on the bar; it used to be drawn in the text colour, the same as the bar, and could not be seen.

### Skill

- The table that picks how to show each thing now sends a plan or a schedule to `bang-roadmap` and keeps time and shares on the `bang-free` timeline, and `reference/patterns.md` has a complete roadmap example with a yearly date axis and a 12-week number axis with periods and `tick-en`.

### Eval harness (@bangerpage/eval, not published)

- A new open task, `open-plan`, gives the AI only a 12-week memo of a pilot rollout and names no component, to see whether it picks the roadmap by itself.

## 0.7.1

### Skill

- The skill helps an AI choose how to show each thing: a table goes from what a frame says (a conversation, one line to remember, a trend, a branching flow and so on) to the component to use and a complete example, and there is a new example of one line that fills the frame. It also says that every frame needs its own `at`, names the theme's font variables (`--bang-font-display`, `--bang-font-sans`, `--bang-font-mono`) for use inside `bang-free`, and explains when `banger snap` takes `--out` and when `--out-dir`.

### Eval harness (@bangerpage/eval, not published)

- Two open tasks, `open-talk` and `open-notes`, give the AI only a memo of the talk and name no component, and each result lists the components and attributes the deck uses (`uses`), so a feature that an AI does not find by itself shows.

## 0.7.0

### Runtime (`@bangerpage/core`)

- New element `bang-bubble`: a comic-style balloon that grows to fit the words inside it. `from` names the element that speaks and the tail reaches to it (`from-at="80%,70%"` picks the exact point, such as a mouth), `kind="thought"` draws three small circles instead, `at="x,y"` puts the centre of the balloon anywhere over the frame, and `box="width,height"` sets a smallest size. `shape="round"` draws a box with rounded corners and `shape="shout"` a box whose left and right sides come to a point, in place of the oval. `tail="short"` stops the tail after a short stub that only points at the speaker, so a speaker far away does not pull a long tail across the frame. `ready()`, and so `banger check`, warns when the speaker is not in the frame or appears later than the balloon, when the balloon covers the point the tail should reach, and when the balloon passes the edge of the frame.
- `bang-title` and the value of `bang-stat` gain two sizes for a few words that fill the frame: `size="3xl"` (216px) and `size="4xl"` (324px). The other elements still stop at `2xl` (144px).

## 0.6.0

### Runtime (`@bangerpage/core`)

- A custom theme can use fonts that are not on Google Fonts: `fontFiles` lists woff2 files in the deck's folder, each with its `family`, `src` (a path relative to the HTML file), `weight` (or `[lowest, highest]` for a variable font) and `style`. They work the same in `banger preview` and on banger.page. `ready()`, and so `banger check`, `snap` and PDF export, waits for every file, and a file that cannot be loaded is a problem that names it. The `typography` weights are checked against the files.
- `bang-stop` gains `motion` (`smooth`, `swift`, `none`): it changes only how the camera arrives at that stop, and `none` cuts. The fade of steps and of the focus spotlight stays as `bang-root`'s `motion` sets it, and the `m` key choice and a system's reduced-motion setting still win.
- `data-step` elements gain `data-effect` (`rise`, `slide-left`, `slide-right`, `pop`): the element moves while it fades in, and export, snap, check and PDF show the finished pose. `ready()` warns about an unknown value, a `data-effect` without `data-step`, and a `bang-pen` target or a stop `focus` that is, or sits inside, an element with `data-effect`.
- When a deck opens, the steps that the first stop hides disappear at once instead of fading out (and, with `data-effect`, sliding away) in front of the audience. This mattered most when the runtime loaded late from the CDN.
- Elements that have not appeared yet (`data-step`, and `bang-list` items held back by `step`) no longer take Tab focus, screen-reader reading or selection in a live or presenter view. Their look and the room they take are unchanged, and export, snap, check and PDF are unchanged.
- An `inert` you write on a `bang-frame` stays when the frame is shown. Write it in the HTML before the runtime loads; one added or removed later is not noticed.
- The shortcut help (`?`) takes focus as a modal dialog, keeps Tab inside it, hands focus back when it closes, and no longer lets keys, swipes or flicks move the talk behind it.
- `p` adds `?sync=<id>` to the address, so two pairs of audience and presenter windows in one browser no longer move each other. Windows without an id still follow each other, and `p` inside a deck published on banger.page works as before.
- The labels of frames side by side always end at the same size. Before, a frame that resized or got its web font late could leave its label at a different size from its neighbours' until the next refit.
- In Safari, a centred `bang-title`, `bang-text` or `bang-list` with a `<br>` no longer breaks into one line too many. Safari now wraps these three normally, so a lone character can be left on the last line there; other browsers still avoid it.
- `ReadyReport` gains `notes`: the `warnings` that say a font fell back for a reason outside the deck (a Google Fonts stylesheet that failed or timed out, fonts that did not load in time). The CLI uses it to tell a `note:` from a `warning:` instead of reading the wording. A theme `fontFiles` entry that cannot be loaded is a mistake in the deck, so it is not in `notes`.

### CLI (`@bangerpage/cli`)

- One operation (moving to a state, taking its picture, writing its PDF page) that does not finish in 60 seconds stops `snap`, `check`, `export --pdf`, `snap --sheet` and `snap --diff` with exit code 1. The message names the language, stop, step and the limit, for example `[ja] stop 12 step 2 did not finish rendering within 60000ms (the runtime may be hung)`. A deck that does not answer while it loads stops the same way. Before, a deck whose script looped forever kept the command waiting without any output.
- A deck with more than 10,000 states (the stops plus their steps) is refused before anything is drawn, with exit code 1.
- `export --pdf` joins the pages one by one instead of holding every page's PDF, so a long deck needs less memory. When one language runs out of time, the others already written stay and the message lists them.
- `stop-1000-step-001.png` and other names with four or more digits are found by `snap`'s cleanup and by `snap --diff` reading a snap folder. Names `snap` does not write, such as `stop-0001-step-001.png`, are left alone as your own images.
- `snap`, `snap --sheet` and `snap --diff` finish the new set of images before they replace the earlier one, so a failure part way keeps the earlier set (`--lang all` replaces them only when every language succeeded). `snap --stop N --out file` and `export --pdf` write to a temporary file and then replace the file, and `banger skill install` keeps the earlier install when it cannot replace it.
- `banger check` also warns when a later language has fewer or more stops than the first.
- `banger publish` reads a `.bangerignore` in the deck folder and does not send the files it names. The format is a small part of `.gitignore`: `#` comments, `name` at any depth, `a/b` and `/a` from the deck root, a trailing `/` for folders, `*`, `**` as a whole segment, and a leading `!` to bring a file back (a file inside a folder that is left out does not come back, as in `.gitignore`). Any other syntax is a usage error (exit 2). The files left out are listed on stderr with the rule that left them out, a file that is sent but that nothing in the deck mentions (such as `notes.pdf`) is advised on, and a file left out that the deck mentions gets a `warning:`. None of these changes the exit code, also with `--strict`. `banger publish --dry-run` runs all of it, including the check, without calling the site.
- Behaviour changes: the output of `banger snap` (`stop-NNN-step-NNN.png`, `sheet-NN.png`, `diff-NN.png`) is no longer sent by default; `!snap/**` in `.bangerignore` sends it. `banger publish` no longer silently drops an `index.html` that is a symbolic link; it stops with exit 2. The bytes sent are read once, and if a file changes while the check runs, publish stops with exit 1 before uploading. A deck over the file-count or size limits now fails before any file is read.
- `banger publish` checks `--slug` the way banger.page does: 1 to 64 lower case letters, digits and hyphens, starting and ending with a letter or digit, and `a--b` is fine. The reserved slugs `embed`, `og`, `v`, `versions`, `comments`, `edit` and `settings` are refused with exit 2, and a directory name that gives one counts as giving no slug (a new deck is made without a slug, and `--update` asks for `--slug`).
- `banger publish` sends `.mjs` files, and stops with exit 1 before reading any file for a path of more than 512 characters or with a `\`. Only `index.html` is sent as HTML.
- Updating a deck that has editors: `banger publish` asks the site about the deck once before an update, and sends the version this directory last published as `base_version` when it is still the current one. When someone has published since, when there is no record, or when the current version is unknown, it stops with exit 1 before uploading and names the current version; `--base-version <n>` publishes over it. A 409 `base_version_required` or `publication_conflict` names the current version and `--base-version`, and a 409 `idempotency_conflict` drops the saved retry key and asks you to run the command again. A deck without editors is updated as before.
- `.banger/deck.json` records the account's `id` and the last published `version` per account. A record whose `id` differs from the one the site gives for the account (someone else took the name) is not used, with a warning. An unlisted deck that has no share link yet prints `no share link yet` and the saved link is removed.
- The documentation says what `--strict` covers (the warnings of the local `banger check`, not the site's), that an update replaces the whole set of files including `deck.pdf`, that only `index.html` is sent as HTML, and that `.banger/deck.json` holds the share link of an unlisted deck and the account's `id`.
- Behaviour changes: `--slug ""` and a reserved `--slug` are exit 2 (an empty value used to pass as no slug); a directory name that is a reserved slug no longer sends a slug; `.mjs` files are now sent, so a deck can newly reach the file-count or size limits (`.bangerignore` leaves them out); an update of a deck with editors can stop and ask for `--base-version`; a saved link that the site no longer gives (`url: null`) is removed from the record.
- A slug that `banger publish` made from the directory name can be given to `--slug` as it is; a name cut at 60 characters used to leave a trailing hyphen that `--slug` refused.
- `banger publish` and `banger login` recover from a lost answer, a failed save and two processes at once. If the answer to the last request is lost, publish says the result is unknown (exit 1), and running the same command again returns the same version and URL instead of making a new one: the key of each attempt is kept in `.banger/deck.json` (`pending`) for up to 24 hours, for the same files, `--title`, `--visibility` and `--strict`. A new deck without a slug cannot be matched by the site, so it says to check your decks or pass `--slug`. `published (version N): <url>` is printed before the record is saved, and a record that cannot be saved is a warning (exit 0) that names `banger publish --update --slug <slug>`. Every publish asks `GET /api/v1/me` before uploading and warns when the name differs from the one saved; the deck recorded under the saved name is still the one updated. Answers from the site are checked for the fields the CLI reads, and a malformed one stops the publish instead of failing later.
- A browser login revokes the token it was issued when the account cannot be checked, is another account, or cannot be saved, and logging in again as the same account revokes the previous browser-login token once the new one is saved (not when another saved login holds the same token, and never a `--token` one). `credentials.json` and `.banger/deck.json` are changed under a short lock (`<file>.lock`; 5 seconds, then exit 2), and a file whose top level is not an object is treated as unreadable instead of empty. `BANGER_HOST` is normalised (lower case, no default port, no trailing `/`; a user name, query or fragment is exit 2); records saved under another spelling by an earlier version keep being used under that spelling.
- Behaviour change: `banger logout` with a `credentials.json` that cannot be read now moves it to `credentials.json.corrupt-<UTC time>` (its tokens are not revoked and stay in that file) instead of deleting it. Compatibility: earlier versions do not take the lock and may drop `pending` when they write `.banger/deck.json`; the retry is then lost and nothing else changes.
- Behaviour change: `banger preview` no longer serves a symbolic link whose target is a dotfile or in `node_modules`, and treats `NODE_MODULES` like `node_modules`. A request under a name added with `--allow-host` now gets only the entry file and what `banger publish` would send from the folder (the accepted kinds, minus what `.bangerignore` and the default exclusion of `banger snap` output leave out, never through a symbolic link); each file left out is printed once on stderr as `not shared`, and while `.bangerignore` has an error only the entry file is shared. `.mp4`, `.webm` and `.pdf` files are served as `video/mp4`, `video/webm` and `application/pdf`.
- `banger preview` keeps running without live reload when it cannot watch the folder (it says so on stderr, and the pages stop asking for reloads), closes its port when startup fails after listening, and reloads when a file that was requested and missing is created.
- Behaviour change: `banger publish` sends `strict` to banger.page only when you pass `--strict`; before, every request also carried `strict: false`. banger.page reads a missing `strict` as `false` and treats the two requests as the same, so a retry of a request an earlier version sent keeps returning its saved result. What `--strict` stops is unchanged.

### Skill

- `reference/themes.md` gains "手元のフォント": how to write `fontFiles`, the 10 MB per-file limit of banger.page, that the CLI does not subset fonts, and that only fonts licensed for web delivery belong in a published deck. `bangerize.md` uses the fonts `banger unpack` extracted when they are woff2 and licensed for the web, and `publishing.md` points at `fontFiles`.
- `SKILL.md`, `patterns.md` and `bangerize.md` cover per-stop `motion` and `data-effect` (an HTML deck that wiped or bounced elements can now keep a cut and a slide-in).

### Eval harness (@bangerpage/eval, not published)

- Child processes get an environment built from a per-stage allowlist (setup, generate, grade) instead of a copy of yours, and only `generate` gets credentials.
- In the API key mode only `ANTHROPIC_API_KEY` and `CLAUDE_CODE_OAUTH_TOKEN` are passed on; `ANTHROPIC_BASE_URL` and the other `ANTHROPIC_*` variables no longer reach `claude`.
- The agent's output is processed line by line and limited (256 MiB in total, 8 MiB per line), as is the stdout of `check`, `snap` and npm (32 MiB); a run that goes over is invalid with `output-limit`.
- A command now returns only after its process group is gone; a run that leaves processes behind is invalid with `process-leftover`, and `result.json` records `agent.outputLimit` and `leftoverProcesses`.
- Images and other binaries of a result moved to `local/snap/` and `local/deck/`, apart from the scrubbed text; `local/` is not scrubbed and is not for sharing.

## 0.5.0

### Runtime (`@bangerpage/core`)

- The `m` key switches the camera motion for the current viewing, in the order smooth, swift, none, and shows the new value at the bottom. It does not change the `motion` attribute, and a viewer whose system asks for reduced motion still gets no motion (the message says so). The `?` help lists it.
- A live talk opened with a mouse or trackpad shows "Press ? for keyboard shortcuts" at the bottom right for 8 seconds, then fades it out (it disappears without the fade under reduced motion). Clicking it opens the help. It does not show on a touch-only screen, in the presenter window, or in export, snap, check and PDF.

### CLI (`@bangerpage/cli`)

- `banger unpack <source.html> <dir> [--min-bytes N] [--force]` is the first step of converting an HTML slide deck made elsewhere. It does not make a deck: it pulls the embedded images, fonts and media (`data:` URIs of at least 2 KB) out of the source into `images/`, `fonts/` and `media/` (other types into `assets/`), one file per distinct content, and writes `source.stripped.html`, a readable copy that points at them. It leaves the source alone and does not overwrite existing files without `--force`. Its last lines say that the copy is not a deck yet and that the next step is to ask the agent to rebuild it with the skill.
- `banger whoami [--profile <name>]` asks banger.page which account the next publish would use and prints the site, where the token comes from (`profile <name>` or `BANGER_TOKEN`) and the account. `banger profiles` lists the saved logins (site, name, account) without the network or any token.
- `banger login --profile <name>` (with or without `--token`), `banger logout --profile <name>` and `banger publish --profile <name>` keep several accounts in `~/.config/banger/credentials.json` as named profiles; without `--profile` the login is the `default` profile, so an existing credentials file works unchanged. `BANGER_PROFILE` picks a profile like `--profile` does (`--profile` wins). A chosen profile together with `BANGER_TOKEN` is a usage error (exit 2), and so is a profile that is not saved: it never falls back to `default`.
- `banger publish` prints the account it publishes to as its first line (also with `--dry-run`, which stays offline): `publishing to <site> as @<username> (profile <name>)`, or `with BANGER_TOKEN (account not checked; run banger whoami)`.
- Behaviour changes: logging in to a saved profile as a different account is refused until you `banger logout --profile <name>` (the default login too), and the new token from a browser login is revoked. A token saved with `--token` is no longer revoked by `banger logout`, and neither is a token another saved login also holds, since the site revokes by token. Publishing the same directory to another account now creates a separate deck there instead of trying to update the first account's deck: `.banger/deck.json` records the deck per account (`accounts`, next to the existing `slug` and `url`, whose owner is read from the url), and a record is used for an update only when its owner is the account publishing. When the account is not saved (`BANGER_TOKEN`, or a profile saved without a username), `publish` asks the site who it is before it sends anything. `--dry-run` now stops with exit 2 on an invalid `BANGER_HOST` or an unreadable credentials file.
- `banger publish --update [--slug <slug>]` updates the deck with that slug (default: the recorded slug, then the directory name) among the account's own decks and records it, whether or not this directory has a record; it never creates a deck. If you published one directory to two accounts in turn with 0.4.x, run it once for the account whose record was lost. When a name is already taken the message shows the same command.
- Mixing versions: once you use profiles, run `banger` 0.5.0 or later everywhere (other installs, the `npx` cache, CI images). An older `banger login` or `banger logout` replaces or removes the whole entry for the site and with it every named profile, and an older `banger publish` rewrites `.banger/deck.json` without `accounts`.

### Skill

- The skill converts an HTML slide deck made elsewhere into a Banger deck: `reference/bangerize.md` gives the steps (agree on scenes, steps and colours with the person, map the colours to a custom theme, one frame and stop per scene, components first and `bang-free overlay` for the rest, `data-step` in the original order, list what cannot be kept, then `check` and `snap`). It starts with `banger unpack`, which pulls the embedded files out so the source can be read.
- The skill teaches how to draw diagrams as HTML and CSS inside `bang-free`: boxes, connecting lines, a hexagonal decision box, and bands whose length follows time (grid `fr` units), coloured from the theme. `patterns.md` gains "分岐を図で見せる" and "時間に比例した帯で見せる". There is no diagram library; HTML and CSS keep the layout, colours and text size under the author's control.
- `themes.md` gains a table of what each `var(--bang-color-*)` holds inside `tone="accent"` and `tone="inverse"` frames (on accent, `paper` is the signal colour, `ink` and `signal` are the text colour and `on-signal` is dark), and says the theme's `onSignal` becomes `ink` there. It also suggests Google Fonts stand-ins when a source deck's typeface is not on Google Fonts.
- The escape hatch section says that an element hidden by `data-step` keeps its space, that a child with `data-step` appears at the later of its own and its parent's step, that the overflow check measures each element against the `bang-free` box even when an inner `overflow: hidden` clips it (draw such decorations as a `background`), and that a full-scene `overlay` is fine, including text larger than the 144px `2xl` size.

## 0.4.0

### Runtime (`@bangerpage/core`)

- A link (`<a href>`) in a frame takes the colour of the text around it, with an underline, instead of the browser's blue, which could not be read on an accent or inverse ground.
- `ready()` returns `diagnostics`: structured findings about the current stop (text that reads under 24px on a 1920x1080 screen, too many child frames, empty cells of a parent), each with `measured` values and candidate `fixes`. The message of a `warning` diagnostic is also in `warnings`. `Diagnostic`, `Fix` and `FixEdit` are exported as types.
- An element's id is escaped in the selectors the runtime reports, so an id such as `a.b` or `1x` finds its element.
- `data-lit="n"` / `data-lit="n-m"` on any element shows it faded (opacity 0.5) outside the range of steps and at full strength inside it, so a talk can dim everything but the part being explained. The last step it names counts toward the frame's steps, `ready().warnings` reports an invalid value, and an element with both `data-step` and `data-lit` stays hidden until its step.
- `bang-list` takes `pending="fade"`: items not yet reached show faintly instead of hidden. A list now marks unreached items with `data-bang-later` / `data-bang-ahead` and no longer writes `data-bang-hidden`, so `data-step` on an `li` and the list's `step` no longer override each other.
- `bang-pen` lays a hand-drawn circle, underline or arrow over the element named by `target`, placed by the runtime from the element's position (no coordinates). It takes `kind` (`circle`, `underline`, `arrow`), `tone` and `data-step`, takes no room in the layout, and follows the target through camera zoom, stops, fonts, language switches and late images. An arrow leaves from the side with the most room to the frame edge, and the same `target` and `kind` always draw the same shape. `<b>`, `<i>`, `<mark>` and `<span>` may carry an `id` so a mark can point at one word.
- `bang-free[overlay]` and `bang-pen` share one definition of "sits over the frame": the title pin and the centring of the body, the "does not fit" check and the overlay placement check ignore both, and the margin rules that used to count children by position now skip them.
- A focus stop's `id` is looked up the same way as a `bang-pen` target: elements hidden by another language are skipped, so the stop aims at the element of the language on screen. `ready().warnings` (and so `banger check`) warns when a `bang-pen` has no target, points into a child frame, is not directly under a `bang-frame`, or appears before its target. `banger check` no longer warns about a focus `id` on a `lang` element that is shown; it warns only when the shown language has no element with that id.
- A one-finger swipe could be taken by the browser partway and end in `pointercancel`, so the talk did not advance. The host's `touch-action` is now `pinch-zoom` at the top level (the presenter window keeps `pan-y pinch-zoom` for scrolling the notes, and a deck embedded in an iframe keeps it so the embedding page still scrolls vertically over the deck). A one-finger vertical pan of a pinch-zoomed screen becomes a two-finger pan, and a second finger down now cancels the swipe in progress so one finger of a pinch is never a swipe.
- Tapping the left or right quarter of the screen goes to the previous or next stop or step, on a touch screen opened at the top level (not in an iframe). It does nothing over links, buttons, form controls, `bang-chart`, in the overview, or in the presenter window.
- `bang-code` shows code in the theme's colors (Shiki, loaded as a lazy chunk only when `syntax` is not `text`). Write the code in a `<script type="text/plain">` child and pick the language with `syntax` (`typescript`, `javascript`, `json`, `bash`, `html`, `css`, `python`, `go`, `rust`, `sql`, `yaml`, `markdown`, `diff`, and the aliases `ts` `js` `sh` `py` `md` `yml`). `focus="1-2|4|6-8"` lists the lines to look at per stage, `step` is the step of the first stage, `pending` is `hide` or `fade` like `bang-list`, `add` / `del` mark lines, and `numbers` shows line numbers. `ready().warnings` reports a wrong `syntax`, a bad `focus`, `lang` used as a syntax name, and a line wider than the box.
- Text on a `tone="accent"` frame is white on the default orange. When a theme does not set `onSignal`, the text colour on `signal` is now whichever of #141414 and #FFFFFF has the higher APCA contrast, which follows how text reads on saturated orange and red (the WCAG 2 ratio chose near-black there). A bright signal such as yellow still gets #141414. `onSignal` overrides it as before.
- The build finds license files whatever their case, so a package that ships `license` no longer fails the build on Linux.

### CLI (`@bangerpage/cli`)

- `banger snap --sheet` shrinks every stop (every step with `--steps all`) onto `sheet-NN.png` pages of 4x5 cells in the out dir, each cell labelled with the stop number, frame id, step and language, so a deck can be reviewed in a few images. A cell with a failed component gets a red frame and the command exits 1.
- `banger snap --diff <baseline>` re-renders the deck and lists the stops that look different from a baseline (another HTML file, a `snap` folder, or `git:<rev>`), matched by frame id so an inserted stop does not shift the rest. It prints changed, added and removed stops with the changed area, writes before | after | changed-area images to `diff-NN.png`, and with `--json` prints `items`, `summary`, `matchedBy`, `failed`, `images`, `baselineFailed` and `baselineMissingLanguages`. A difference does not change the exit code.
- `banger time [--slot <minutes>]` estimates how long the talk runs, per language, from the stops, steps and speaker notes, lists the stops without notes and the 5 longest, and compares the estimate with a slot. It is a rule of thumb and always exits 0.
- `banger check` warns when a heading (`bang-title`, or the value of `bang-stat`) reads under 24px on a 1920x1080 screen at a stop, measured from the rendered page, so it follows the camera zoom and any transform. Other small text, too many child frames and empty cells are reported only in `--json` as `diagnostics` with `severity: "info"`; they do not change the output lines or the exit code.
- `check --json` adds `diagnostics` only when there is at least one. Each has candidate `fixes`; `raise-size` carries `edits` that can be applied mechanically, the others are manual.
- When a skill written by `banger skill install` (`~/.claude/skills/banger`, or `.claude/skills/banger` in the working directory) is older than the CLI, a command run in a terminal asks to update it (Enter updates; a no is remembered until the CLI changes version). Without a terminal, such as in an AI agent's shell, it prints one line with the update command instead. `BANGER_NO_UPDATE_CHECK=1` and `CI` turn it off.

### Skill

- `SKILL.md`, `reference/patterns.md` and `reference/components.md` describe `bang-code`.
- `SKILL.md` and `reference/patterns.md` describe `banger snap --sheet` (review the whole deck on a few shrunk images; text and coordinates still come from `snap --stop N`).
- `SKILL.md` describes `banger snap --diff` (check that a fix changed only what it should, and what the comparison cannot see).
- `SKILL.md` describes `banger time` (estimate the length against a slot; what the estimate cannot know).
- `SKILL.md` and `reference/patterns.md` describe `bang-pen` (a new "対象を指して丸囲みと矢印を重ねる" recipe), allow an `id` on `mark` / `b` / `i` / `span` for it, and say `bang-free overlay` is only for shapes it cannot draw.
- `SKILL.md` and `reference/patterns.md` describe `data-lit` and `pending="fade"` (a new "段に合わせて濃くする" recipe), and `reference/components.md` lists them.
- The nesting section explains how small a parent's own content reads on its stop, how to make the children's cells visible from the parent (`tone` or a `bang-card grow`), what to do with more than six children (group them and nest grandchildren, or split the parent), and what `overview` shows in a deck with nested frames.
- The nesting section gives the measured zoom of a parent's stop (0.290 for `span="3,3"`, 0.229 for `4,3`) and says `banger check` warns about headings under 24px; the nested-map recipe in `reference/patterns.md` uses `span="3,2"` and a larger heading.
- `reference/components.md` gives the px of each size (`xs` to `2xl`) for text and `bang-shape`, and `reference/patterns.md` says how to write a link in running text.

## 0.3.0

### Runtime (`@bangerpage/core`)

- A `bang-frame` can sit inside another `bang-frame`. The child's `at` and `span` count the cells of the parent's `span`, it stays 16:9, and it works as an ordinary frame for stops, steps, `region`, `focus` and `show`. Children of the same parent slide at the same size instead of pulling back. A deck with nested frames needs runtime 0.3.0 or later.
- `banger check` warns when a child frame is outside its parent, when an element sits between a child and its parent, and when the parent's own content is under a child frame, where it would be hidden.
- A frame that holds child frames packs its own content at the top, whether or not it opens with a `bang-title`.
- `banger check` warns when two stops in a row show the same picture, such as a stop without `steps` (which reveals every step) followed by a stop on the same frame with the last step.
- Nested frames and a frame's `label` are beta: they are checked and supported, but how a parent lays out its own content and how a label is sized may still change in a minor release. `format="map"` stays experimental.
- A frame's `label` is no longer described as made for `format="map"`: it also names a child frame when the camera is on its parent.
- A frame's `label` shrinks (to 60% at most) until each part between spaces fits on a line, with a wider margin at the sides, and breaks only at spaces and punctuation. Labelled frames with the same parent share the smallest of their sizes. A label still too long breaks inside instead of widening the frame, which shifted the frame's content and was reported as content that does not fit. The frame's `crumb` fades with its content while the label shows.

### Examples and docs

- `examples/nested` is a deck in English and Japanese that shows a whole picture on a parent frame, zooms into each child and comes back. The README describes nested frames, with a picture.

### Skill

- The skill describes when and how to nest frames, with a full example in `reference/patterns.md`.
- The skill tells the agent to prefer a square `span` for a parent (but not to leave cells empty to get one), and `label` to name a child seen from its parent.
- The skill asks about other-language audiences while agreeing on the outline, adds a language to the same deck instead of copying it, and tells the author how viewers switch languages (`?lang=`, the browser language, the `l` key, `--lang`).

## 0.2.4

### Runtime (`@bangerpage/core`)

- `bang-chart` ignores `link`, `sublink`, `target` and `subtarget` in a `title`, which ECharts would turn into a click that opens a window, and fails with `chart: unsupported option key "baseOption"` (also `options`, `media`, `timeline`) for the option shapes that the series check and theme defaults cannot see.
- A leading `@import` or `@charset` in the `<style>` of `bang-free` stays in front of the `@scope` block, so a web font import works.
- Export and the presenter window no longer catch the focus spotlight mid-fade, and rebuilding the path (a language switch, for example) clears the spotlight.
- Enter and Space on a link or button inside a frame do what they do on the page instead of moving to the next stop.
- An in-frame link to `#section` no longer sends the deck back to the first stop, and a stop typed in the address bar reaches the presenter window.
- A `bang-root` moved in the page keeps following the window size, and a pending `goto()` settles when it is removed. Presenter sync messages of the wrong shape are ignored.

### CLI (`@bangerpage/cli`)

- `banger feedback new` writes a draft of your experience with Banger in a temporary directory, and `banger feedback send <file>` shows the final text and sends it as a public GitHub issue (`--via gh`, or `--via web` to submit by hand) or anonymously to the banger.page feedback inbox (`--via inbox`). It stops when the draft holds a token or key (including a banger.page token for any host, and one split over lines), an absolute path, an email address, this computer's account name, or a control character that could hide part of a line from the person checking it.
- `snap`, `check` and `export` start the browser with its sandbox on (it was off before), so a deck's scripts stay inside it. `BANGER_NO_SANDBOX=1` turns it off where it cannot start, such as as root in a container.
- `banger preview` no longer serves a file through a symbolic link that points outside the deck's folder.
- `snap` and `export` check the languages and step counts the page reports before using them in file names, so a script on the page cannot make them write outside the output folder.
- `banger preview` answers only requests addressed to `127.0.0.1` or `localhost`, so another website cannot read the deck folder through DNS rebinding. `--allow-host <name>` adds a name, for viewing through a proxy such as `tailscale serve`. A refused name is printed once with the `--allow-host` option to add it. It no longer serves dotfiles or `node_modules`.
- `BANGER_HOST` must be an https URL (http only for this machine), since the token goes with every request. Logging in, logging out and uploads have time limits and report a network failure in one line.
- `banger logout` removes a credentials file that cannot be read, and the file is written atomically.
- A failed write in `snap`, `export`, `init`, `theme apply` and `skill` exits 2 with the path instead of a stack trace. `skill install --force` replaces only a skill folder, and keeps the earlier install when the copy fails.
- `banger publish` lists symbolic links among the files it does not send, and does not read a file over the size limit into memory.
- `banger preview` keeps running when a file cannot be read or the folder watch fails, and inserts its reload script correctly after characters whose lower case is longer, such as `İ`.
- `banger login` and `banger feedback --via web` open URLs that contain `&` correctly on Windows.

### Skill

- The skill describes what to do after a deck is finished: write a feedback draft, have the person check it for confidential information, and send it only when they ask.

## 0.2.3

### Runtime (`@bangerpage/core`)

- `bang-root` takes `motion="smooth|swift|none"`. `smooth` (the default) keeps the current camera moves. `swift` moves quickly and does not pull back on long moves. `none` switches stops with no motion, like turning pages, and also stops the fades of steps and spotlights. When the viewer's system asks for reduced motion, every deck switches without motion.
- The presenter window has a Reset button next to the elapsed time.
- In `banger preview`, the presenter window shows the banger.page account you are logged in with and, for `index.html`, the deck's visibility, version and URL there.
- A value that the author writes inline on `bang-root` for `--bang-duration-fast` or `--bang-duration-slow` comes back when motion is turned on again.
- A resize during a camera move no longer leaves `goto()` and `next()` waiting.

### CLI (`@bangerpage/cli`)

- `banger preview` looks up the account and the deck status for the presenter window. It uses the stored token on the server side, so the token never reaches the browser.
- Calls to the banger.page API time out after 60 seconds. A response that is not JSON is reported as an error from the site.
- `banger preview` no longer stops when a file it is serving is removed.

### Skill

- The skill describes `motion`.

## 0.2.2

### Runtime (`@bangerpage/core`)

- Card shadows (`cardShadow: "soft"` and `"lift"`) are drawn without blur, so they print correctly in exported PDFs. Before, macOS Preview and some other viewers showed them as solid grey boxes around the cards.

### Skill

- The skill tells the agent not to write blurred shadows in `bang-free`, since they print as grey boxes in PDFs.

## 0.2.1

### Runtime (`@bangerpage/core`)

- `dist/standalone.js` is the runtime in one file, with the chart library inlined. Use it to inline the runtime into a deck's HTML or to open a saved copy offline. `dist/index.js` stays the usual entry.

### CLI (`@bangerpage/cli`)

- `banger check` no longer fails when web fonts cannot be loaded (for example on a network that blocks Google Fonts). It prints them as `note:` lines and checks the layout with the fallback fonts; `--json` lists them under `notes`.
- `banger skill pack` writes the skill as `banger-skill.zip`, which you can upload in the Claude app (claude.ai or Claude Desktop).
- `banger preview` and `banger check` treat a deck that loads `dist/standalone.js` like one that loads `dist/index.js`.

### Skill

- The repository is a Claude Code plugin marketplace. Install the skill with `/plugin marketplace add bangerpage/banger` and `/plugin install banger@bangerpage`.
- `reference/publishing.md` lists what a deck published on banger.page may load and do.
- Side-by-side cards stay top-aligned in stretched columns.

## 0.2.0

### Runtime (`@bangerpage/core`)

- Multilingual decks: list the languages on `bang-root` (`languages="ja en"`) and mark elements and notes with `lang`. Elements without `lang` show in every language. The language comes from `?lang=`, then the `l` key (synced with the presenter view), then the browser's languages, then the first listed language.
- The runtime warns about translation mistakes, such as a list that has fewer items in one language.

### CLI (`@bangerpage/cli`)

- `banger check` renders every language and names the language in each warning.
- `banger snap` and `banger export --pdf` take `--lang <language>|all`.
- `banger skill install` ends with what the skill can do and how to start.

### Skill

- The skill describes how to write and translate multilingual decks.
