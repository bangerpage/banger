# /api/v1 contract cases (format 1)

This directory holds examples of the `/api/v1` HTTP contract as JSON cases. A case is a short, ordered list of requests with the responses a server gives. The server runs every case against a real worker; a client checks that it builds the same requests and can read the same responses. This file is the only description of the format.

Files in this directory:

- `FORMAT.md`: this file.
- `actors.json`: the fixed accounts a case can act as.
- `compare.mjs`: the matching rules, plain ESM with no imports and no network access. `compare.d.mts` declares its types.
- `cases/<area>/<id>.json`: one case per file. `<area>` is lowercase letters (`me`, `uploads`, `decks`, `list`, `failures`, and so on), `<id>` is lowercase words joined by `-`.

Nothing else may live here. Hidden files and folders are refused too.

## Case file

```json
{ "format": 1, "id": "me-get-me", "title": "...", "spec_ref": "...", "client": "any", "steps": [ ... ] }
```

- `format`: always `1`. Changing the vocabulary below means a new format `2`; format 1 cases and rules stay.
- `id`: the file name without `.json`, unique across all cases.
- `title`: one line saying what the case shows.
- `spec_ref`: where the example comes from, as a spec name and the row it was taken from. It is for people; nothing reads it.
- `client`: who sends the requests.
  - `any`: a case the CLI client can run with its own operations. Every client runs it.
  - `cli-<n>.<n>`: the same, and it freezes the requests that version of the CLI sends (for example `cli-0.6`). Never rewrite the requests of such a case.
  - `server`: only the server's own test runs it. A CLI counts these cases and reports the number but does not run them.
- `steps`: a non-empty list of steps.

A case that is not `server` may only contain `request` steps the CLI client can make, plus steps marked `observe` (see below). The operations of the CLI client are:

- `GET /api/v1/me`
- `GET /api/v1/decks/<slug>`
- `POST /api/v1/uploads` with a body that has only `files`
- `POST /api/v1/decks` and `PUT /api/v1/decks/<slug>` with a body that has `upload_id` and `idempotency_key`, and otherwise only `slug`, `title`, `visibility`, `strict`. They are sent as an actor (`as`) and never carry inline `html`.

## Steps

Each step is exactly one of `request`, `upload`, `parallel`.

### request

```json
{ "request": { "as": "owner", "method": "GET", "path": "/api/v1/me" },
  "response": { "status": 200, "body": { }, "headers": { }, "vary": { }, "capture": { } } }
```

- `request.as` names an actor; the request carries that actor's bearer token. Without `as` there is no `authorization` header.
- `request.method` is one of `GET`, `POST`, `PUT`, `PATCH`, `DELETE`. `path` starts with `/` and may include a query. `body` is JSON and is sent with `content-type: application/json`. `headers` may only name `accept` and `content-type`.
- `response.status` is an integer. `response.headers` lists only the headers that are part of the contract (`www-authenticate` and `allow`); other headers are not compared. `response.body` is the whole JSON body.
- `observe: true` (a sibling of `request` and `response`, only on a top-level step) marks a step that checks state with an operation the CLI client does not have, such as listing decks. The server runs it like any other step. A CLI does not drive its client for it; it only takes the `capture` values from the example response.
- `response.lost: true` replaces `status`: the response is thrown away and nothing is checked. The server has still finished the work. A CLI injects a network error at that step.

### upload

```json
{ "upload": { "as": "owner", "id": "u1", "files": { "index.html": "<!doctype html>..." } } }
```

A macro for the three-part upload. It builds a manifest `[{ path, sha256, size }]` from `files` (UTF-8, lowercase hex SHA-256), sends it to `POST /api/v1/uploads` as `as`, then PUTs each file's text to the URL the response gives for its path (no token; the URL carries its own), and stores the response's `upload_id` in the variable `id`. Later steps use it as `{{u1}}`.

### parallel

```json
{ "parallel": [ { "request": {}, "response": {} }, { "request": {}, "response": {} } ] }
```

All requests are sent at the same time. Once every response is in, they are checked in array order, and captures happen in that order. Write expectations that do not depend on which request wins. A case whose outcome depends on the winner does not belong here.

## Placeholders and capture

- `{{name}}` in a step's `request` or `response` is replaced just before the step runs, using the variables captured so far. A string that is exactly one placeholder becomes the variable's value with its type (a number stays a number); a placeholder inside a longer string becomes text. An unknown name is an error.
- `response.capture` maps a JSON Pointer in the response body to a variable name. Captures from a step are available to later steps, not to the same step's own request. Variables belong to one case only.

## Vary types

A response is compared strictly. `response.vary` maps a JSON Pointer in the body to a type for the values that differ between runs; the example value in `body` is then ignored and only the type is checked:

- `"string"`: any string.
- `"int"`: an integer.
- `"iso8601"`: a timestamp such as `2026-01-01T00:00:00.000Z`.
- `{ "regex": "^...$" }`: a string that matches the expression. Write `^` and `$` yourself.

A pointer follows RFC 6901 (`~0` for `~`, `~1` for `/`; array indexes are numbers). The example value at a pointer must itself fit the type.

## Matching

- The server checks status, the listed headers, and the body exactly. Every key must be present, no extra key may appear, arrays must have the same length, and every value must be equal unless `vary` covers it. A change that only adds a field to a response therefore turns the case red until the case is updated.
- A client reads leniently. It only has to read what it needs from the example response; extra fields in the example do not matter to it.
- Requests are compared on method, path, the query (as a set of key/value pairs), the headers a case lists, and the JSON body. `authorization` is never compared; a client checks that the request has an actor if the step has `as`. Against its own era (and for `any`) the body must be equal in every key. Against a case frozen for another era (`cli-<n>.<n>` that is not its own) it only needs to contain every key and value of the example, so newer clients may add keys.
- A CLI runs every case that is not `server` (`runsOn`), including cases of other eras. It validates each case with `validateCase` first. For `observe` steps it does not use its client and takes `capture` values from the example response; for other `request` steps it makes its client perform the operation, compares the request it sent (`diffRequest` with `requestMode`), answers with the example response, and checks what the client returned. It fails if no case can be run.

## Actors and environment

Actors are the keys of `actors.json`: `owner` (pro plan, scopes `publish read`), `reader` (free plan, scope `read` only), `other` (pro, `publish read`), `free` (free, `publish read`). An actor's id, username and display name equal its key. Tokens look like `bgr_contract_<name>_EXAMPLE...` and work only against the test server.

The server answers at `https://banger.page`, with content on `bangerusercontent.com`, and the runtime `0.1.0` as the default. Each case starts from an empty database that contains only the actors.

The standard sample deck is this HTML, 201 bytes in UTF-8. To change the title only, replace the text inside `<title>`:

```html
<!doctype html><html><head><title>Sample</title><script type="module" src="https://cdn.jsdelivr.net/npm/@bangerpage/core@0.1.0/dist/index.js"></script></head><body><bang-root></bang-root></body></html>
```

Example ids are zero-padded ULIDs such as `00000000000000000000000001`. Example secrets are the word `EXAMPLE` repeated to the length of a real value (43 characters).

## Writing cases

- Add cases; do not rewrite old ones. A change to the contract edits the cases it affects in the same commit, and the cases of the old CLI (`cli-<n>.<n>`) keep their requests and keep every response field that CLI reads.
- Never put a real token, email address, production id, or secret URL in a case. Emails use `example.com`; URL hosts are `banger.page`, `bangerusercontent.com` and its subdomains, `cdn.jsdelivr.net`, `example.com`.
- Write only what an HTTP client can observe: status, listed headers, body, and later reads. Do not describe database rows.
- Do not depend on the order of rows created at the same moment. A list case holds one deck only.
- Message texts are part of the contract and are fixed exactly as served.
- Keep the vocabulary small: three step kinds, `observe`, `lost`, four vary types, placeholders, JSON Pointer. A case is at most 16 KiB. Anything that needs more (counters, forced races, a moving clock, long pagination) belongs in an ordinary test, not here.
- Mark a case `server` when the CLI client cannot make a request of it. In other cases mark steps that only check state as `observe`.

## Syncing a copy

A client keeps a copy of this directory pinned to one commit SHA of the server repository. The SHA is the version of the contract: the directory at that commit describes what the server at that commit does.

1. Export the directory from a checkout of the server repository: `git -C <checkout> archive <sha> contract/api-v1 | tar -x -C <destination>`.
2. Copy the whole set of files listed at the top, nothing more, and record the SHA-256 of each file together with the SHA in one file of the client repository. A check compares the copy with that record without network access.
3. Do not edit the copy by hand. To change it, take another SHA.

The server a client is compared against is the one that runs in production, not the newest commit. The server's maintainers tell you the commit SHA that production runs; use the copy from that SHA to check that the client can read what the older server answers.
