# dsh-everything-search

Local file search for DSH through the [Everything](https://www.voidtools.com/)
index. Registers one Host tool, `everything_search`, which the agent can call
instead of walking the filesystem with Glob or `dir`.

## Install

```powershell
# from a DSH session in this profile
plugin_manager install_bundle  <absolute path to this directory>
```

The bundle inserts one row into the profile's patch layer and records itself in
`profile/package.json` (`dsh.profile.bundles`), so it takes effect for every
session in that profile and survives a restart.

## Tool

| | |
| :-- | :-- |
| Name | `everything_search` |
| Returns | Absolute paths, newest first (default `sort: date-modified`, `descending: true`) |
| Cap | `max` 1–200, default 50; one extra match is requested so truncation is detected |
| Totals | The exact match count is always reported — for a capped result it is probed with `-get-result-count` |

| Parameter | Default | Meaning |
| :-- | :-- | :-- |
| `query` | *required* | Everything search text (`ext:py;yaml`, `path:src`, `dm:today`, `\|`, `!`, wildcards) |
| `path` | — | Restrict to a directory and its subdirectories |
| `max` | 50 | Paths to return, 1–200 |
| `sort` | `date-modified` | `name`, `path`, `size`, `extension`, `date-modified`, `date-created`, `date-accessed`, `run-count` |
| `descending` | `true` | Newest first |
| `kind` | `any` | `any`, `files`, `folders` |
| `match_path` | `false` | Match the full path, not just the file name |
| `case_sensitive` | `false` | Match case |
| `regex` | `false` | Everything regular expression |
| `details` | `false` | Add each match's size and modified time, one aligned row per path |
| `count_only` | `false` | Return only the number of matches, transferring no paths |

## How DSH calls it

No port is opened and nothing has to be started besides Everything itself:

```
user asks for a file
  → DSH sends the tool catalogue with every model step; everything_search's
    schema is part of it
  → the model picks the tool and emits a call: everything_search { query, ... }
  → index.js execute() runs inside the DSH Host process
  → it builds an argv vector and spawns es.exe (hidden window)
  → es.exe asks the running Everything over IPC
  → Everything answers from its in-memory index
  → index.js decodes CP936/UTF-8 bytes, shapes the result, returns it to the model
```

The calling convention is therefore *tool selection by the model*, not a command
anyone types. Three layers decide whether this tool gets picked:

1. **The tool description**, shipped with the schema on every request — the main
   reason it is preferred over `glob` for locating a file by name.
2. **A prompt-routing section** (`tool:everything-search`, order 1390) that
   states the preference in the system prompt itself, just ahead of the shipped
   `glob` guidance at 1400, and renders only while the tool is visible. It names
   the triggers: an unknown location, a target that may sit outside the session
   workspace, a name given without a path, and something discovered mid-task
   that must exist somewhere.
3. **A reactive redirect** on `tools/post-execute`. When `glob` answers
   "No files found", or a shell call whose command was itself a filesystem
   search answers nothing, one line is *appended* to that result naming
   `everything_search`. That is the moment "not in the workspace" would
   otherwise be read as "does not exist". The listener only appends — it never
   substitutes content — and swallows its own failures, so a nudge can never
   break a tool call. A quiet unrelated command (`git status`) draws nothing.

`verify.mjs` covers layers 2 and 3 as wiring plus behaviour assertions against a
stub context: the section's name, order, and text, and the listener appending on
a miss while leaving a hit alone.

The legacy `everything-bridge` HTTP service on port 54322 is **not** on this
path — this bundle talks to `es.exe` directly and needs no listener.

## Configuration

The bundle row accepts an optional `config`:

```yaml
- insert:
    - id: everything-search
      name: '@local/dsh-everything-search'
      config:
        esPath: 'E:\Program Files\Everything\es.exe'
        ansiEncoding: gbk
        timeoutMs: 8000
```

| Key | Default | Meaning |
| :-- | :-- | :-- |
| `esPath` | `E:\Program Files\Everything\es.exe` | Everything command-line client |
| `ansiEncoding` | `gbk` | Fallback decoder for `es.exe` stdout |
| `timeoutMs` | `8000` | IPC wait passed to `-timeout`, and the outer kill deadline |

## Behaviour verified against the host

Measured with `es.exe` 1.1.0.28 and Everything 1.4.1.1032 on this machine; run
`node verify.mjs` to re-check all 21 assertions.

- **stdout is the ANSI code page, not UTF-8.** A Chinese path is returned as
  CP936 bytes; UTF-8 decoding yields `U+FFFD`. `-utf8-bom` does *not* change
  stdout — it only affects exported files. The tool therefore tries strict
  UTF-8 first and falls back to `ansiEncoding`.
- **`file:`/`folder:` bind only when glued to the term.** `file:.md` works;
  `file: .md` matches nothing. `kind` prefixes the query accordingly.
- **No matches exit with code 0 and no output**, so an empty result is reported
  as an empty result, never as a failure.
- **Detail columns are parseable.** With `-no-digit-grouping -size-format 1`,
  `-size -date-modified` prints `<bytes> <yyyy/mm/dd hh:mm> <path>`; a line that
  does not match that layout degrades to a path-only row instead of being
  dropped.

## Host-specific notes

Everything answers quickly only from an index it maintains; anything else must
be read from disk, match by match. On this host the relevant property indexes
are enabled, so all eight sorts and the `size:`/`dc:`/`da:` filters answer in
about a second.

- **Enabled indexes** (`Everything.ini`; exit Everything before editing it, or
  the running instance overwrites the file on exit): `index_size=1`,
  `index_date_created=1`, `index_date_accessed=1`, with `index_date_modified=1`
  already on. The original file is kept as `Everything.ini.bak-index-20261001`.
  Without the size index, `size:>100mb` and `-sort size` read every match from
  disk — measured at **over 120 s without ever returning** — so the plugin still
  carries the stall diagnostic as the honest failure mode.
- **`es.exe`'s own `-timeout` does not cover query evaluation.** While
  Everything rebuilds its database it does not respond at all (`-timeout 3000`
  still hung past 60 s), so the plugin's outer kill deadline is the only thing
  that turns a stall into a diagnostic instead of a hung tool call.
- **Indexed scope on this host**: 15,489,684 entries — 13,005,980 files and
  2,483,704 folders. `ext:md` alone is ~441,000, and 3,205 files exceed 100 MB.
- **The database is not currently persisted.** `db_location=D:\`, yet
  `D:\Everything.db` is absent: an earlier forced restart lost the save, so the
  index lives in memory and `D:\Everything.db.tmp` is stale residue. Until
  Everything writes a real `.db`, each start rebuilds from scratch.

See [Indexes](https://www.voidtools.com/support/everything/indexes/).

## Prior art

This is not the first attempt — the following already exist and were worth
reading before writing a line:

| Project | Approach | Why this bundle differs |
| :-- | :-- | :-- |
| [Josephur/everything-mcp](https://github.com/Josephur/everything-mcp) | MCP server over Everything's built-in HTTP server | Needs the HTTP server enabled and an MCP client; this is a native DSH tool with no extra process or port |
| [essovius/mcp-everything-search](https://mcpservers.org/servers/essovius/mcp-everything-search) | MCP server for Claude Desktop | Same MCP plumbing, Python runtime |
| [lin-ycv/EverythingPowerToys](https://github.com/lin-ycv/EverythingPowerToys) | PowerToys Run plugin | A launcher UI, not an agent tool |
| [wuykjl/everything-cli-anything](https://github.com/HKUDS/CLI-Anything/issues/353) | CLI wrapping `es.exe` + the HTTP API | Its feature split (count, large-files, recent, duplicates) informed `count_only`, `details`, and `sort` |

Everything's own [HTTP Server](https://www.voidtools.com/support/everything/http/)
exposes a JSON API (`?json=1&count=&sort=&size_column=1&date_modified_column=1`)
whose defaults differ from the HTML view — `count` defaults to unlimited in the
JSON view. It is a cleaner data path than parsing console columns (UTF-8 JSON,
no ANSI decoding), but it requires enabling a listener that by default also
serves **file downloads for every indexed file**, so this bundle keeps `es.exe`
as the only transport and needs no open port.

## Requirements

- Everything must be running with a loaded index; `es.exe` talks to it over
  IPC. If Everything is wedged (for example a spinning GUI process), calls time
  out and the tool raises a diagnostic instead of hanging.
- No npm dependencies: `node:child_process` and a global `TextDecoder` only.
