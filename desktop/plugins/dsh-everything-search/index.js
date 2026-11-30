/**
 * `everything_search`: find local files and folders by NAME through the
 * Everything (voidtools) index, registered as a native DSH Host tool.
 *
 * `es.exe` answers from Everything's in-memory index of every indexed drive in
 * milliseconds, which is why this tool replaces a filesystem walk whenever the
 * target may live outside the current workspace. The bundle is deliberately
 * dependency-free (node builtins only) and registers a RAW JSON-Schema tool
 * definition: an out-of-tree bundle cannot resolve `@deepseek-ai/dsh-tools`,
 * because the profile's `node_modules` contains no `@deepseek-ai` scope. It
 * therefore owns its own argument validation before building argv.
 *
 * Behaviours measured on the host before being written down:
 *   - stdout is emitted in the system ANSI code page, not UTF-8 — `-utf8-bom`
 *     only affects exported files. A Chinese path returns as CP936 bytes, so
 *     the decoder tries strict UTF-8 first and then falls back to the
 *     configured ANSI encoding.
 *   - the `file:`/`folder:` filters bind only when glued to the term
 *     (`file:.md`); the spaced form matches nothing. `kind` therefore prefixes
 *     the query rather than becoming a separate argv element.
 *   - `-sort size`, `-sort date-created`, `-sort date-accessed`, and any
 *     `size:`/`dc:`/`da:` query stall until Everything's matching property
 *     index is enabled (Tools -> Options -> Indexes). With `index_size=1`,
 *     `index_date_created=1`, and `index_date_accessed=1` on this host they
 *     answer in about a second instead of never returning, so they are offered
 *     and the stall path below stays as the honest failure mode.
 *   - the outer kill deadline is what makes those hangs survivable: es.exe's
 *     own `-timeout` does not cover query evaluation, so a wedged Everything
 *     would otherwise hang the tool call forever.
 *   - with `-no-digit-grouping -size-format 1`, `-size -date-modified` prints
 *     `<bytes> <yyyy/mm/dd hh:mm> <path>`, so the detail columns stay parseable
 *     and sizes arrive as plain integers.
 */
import { spawn } from 'node:child_process'

/** Absolute path to the Everything CLI client; the bundle config can repoint it. */
const DEFAULT_ES_PATH = 'E:\\Program Files\\Everything\\es.exe'
/** ANSI fallback for `es.exe` stdout, matching the host's CP936 code page. */
const DEFAULT_ANSI_ENCODING = 'gbk'
/** Default and hard caps on the number of returned paths. */
const DEFAULT_MAX_RESULTS = 50
const MAX_MAX_RESULTS = 200
/** Cooperative budget for one es.exe call, bounded by what the CLI accepts. */
const DEFAULT_TIMEOUT_MS = 8000
const MIN_TIMEOUT_MS = 500
const MAX_TIMEOUT_MS = 60000
/** Margin between the CLI's own IPC wait and the outer kill deadline. */
const KILL_GRACE_MS = 1500
/**
 * Sort keys Everything accepts. A property sort only answers quickly once the
 * matching Everything index is enabled (Tools -> Options -> Indexes); without
 * it es.exe reads every match from disk, which the kill deadline turns into the
 * stall diagnostic instead of a hung tool call.
 */
const SORTS = ['name', 'path', 'size', 'extension', 'date-modified', 'date-created', 'date-accessed', 'run-count']
const KINDS = ['any', 'files', 'folders']
/** Newest first: the most useful default when an agent hunts for a file. */
const DEFAULT_SORT = 'date-modified'
/** Sentinel in `exact` when the match count could not be read. */
const COUNT_UNKNOWN = -1
/** Search modifiers that need an Everything index, so a stall is worth explaining. */
const INDEXED_MODIFIER = /\b(size|dc|da|datecreated|dateaccessed|parentsize|parentdm):/i

/** Strict decoder used to detect genuinely UTF-8 output before the ANSI fallback. */
const STRICT_UTF8 = new TextDecoder('utf-8', { fatal: true })
/** One `<bytes> <date> <path>` row of es.exe's column output. */
const DETAIL_ROW = /^\s*(\d+)\s+(\d{4}[-/]\d{2}[-/]\d{2}[ T]\d{2}:\d{2}(?::\d{2})?)\s+(\S.*)$/

export const name = 'everything-search'
export const inject = ['tools', 'systemPrompt']

/** Raise a plain `Error` — an ordinary tool argument error the model can retry. */
function argError(message) {
  throw new Error(`everything_search: ${message}`)
}

function readOptionalString(args, key) {
  const value = args[key]
  if (value === undefined) return undefined
  if (typeof value !== 'string') argError(`${key} must be a string`)
  return value
}

function readOptionalBoolean(args, key) {
  const value = args[key]
  if (value === undefined) return undefined
  if (typeof value !== 'boolean') argError(`${key} must be a boolean`)
  return value
}

/**
 * Validate raw model arguments into the internal input shape. A raw
 * registration bypasses the schema DSL's own validation, so every constraint
 * the model can violate is checked here.
 *
 * @param raw - untrusted tool arguments.
 * @returns the accepted input, with defaults applied.
 */
export function parseArgs(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) argError('arguments must be an object')
  const query = readOptionalString(raw, 'query')
  if (query === undefined || query.trim().length === 0) argError('query must be a non-empty string')
  const path = readOptionalString(raw, 'path')
  if (path !== undefined && path.trim().length === 0) argError('path must be a non-empty string when given')
  let limit = DEFAULT_MAX_RESULTS
  if (raw.max !== undefined) {
    if (typeof raw.max !== 'number' || !Number.isInteger(raw.max)) argError('max must be an integer')
    if (raw.max < 1 || raw.max > MAX_MAX_RESULTS) argError(`max must be between 1 and ${MAX_MAX_RESULTS}`)
    limit = raw.max
  }
  const sort = readOptionalString(raw, 'sort') ?? DEFAULT_SORT
  if (!SORTS.includes(sort)) argError(`sort must be one of ${SORTS.join(', ')}`)
  const kind = readOptionalString(raw, 'kind') ?? 'any'
  if (!KINDS.includes(kind)) argError(`kind must be one of ${KINDS.join(', ')}`)
  return {
    query,
    limit,
    sort,
    kind,
    descending: readOptionalBoolean(raw, 'descending') ?? true,
    matchPath: readOptionalBoolean(raw, 'match_path') ?? false,
    caseSensitive: readOptionalBoolean(raw, 'case_sensitive') ?? false,
    regex: readOptionalBoolean(raw, 'regex') ?? false,
    details: readOptionalBoolean(raw, 'details') ?? false,
    countOnly: readOptionalBoolean(raw, 'count_only') ?? false,
    ...(path !== undefined ? { path } : {}),
  }
}

/**
 * Build the search text. `kind` must prefix the term because the spaced
 * `file:` form matches nothing.
 *
 * @param input - validated arguments.
 * @returns the Everything search string.
 */
export function composeQuery(input) {
  const term = input.query.trim()
  if (input.kind === 'files') return `file:${term}`
  if (input.kind === 'folders') return `folder:${term}`
  return term
}

/** Append the filters shared by a search and a bare count. */
function pushFilters(argv, input) {
  if (input.path !== undefined) argv.push('-path', input.path)
  if (input.matchPath) argv.push('-match-path')
  if (input.caseSensitive) argv.push('-case')
  if (input.regex) argv.push('-regex')
  return argv
}

/**
 * Build the complete argv vector for one search. Every model-controlled value
 * is a separate argv element, so no quoting layer exists and a query beginning
 * with `-` cannot be read as a flag.
 *
 * @param input - validated arguments.
 * @param timeoutMs - the CLI's own IPC wait budget.
 * @returns the es.exe argument vector, excluding the executable.
 */
export function buildArgv(input, timeoutMs) {
  // One extra result tells us whether the cap actually cut the match set.
  const argv = ['-n', String(input.limit + 1), '-timeout', String(timeoutMs)]
  // The detail columns must stay in this order: DETAIL_ROW parses them back.
  if (input.details) argv.push('-no-header', '-size', '-date-modified', '-no-digit-grouping', '-size-format', '1')
  argv.push('-sort', `${input.sort}-${input.descending ? 'descending' : 'ascending'}`)
  pushFilters(argv, input)
  argv.push(composeQuery(input))
  return argv
}

/**
 * Build the argv vector for a match count. Everything answers this from the
 * index, so it costs one more process but no extra result transfer.
 *
 * @param input - validated arguments.
 * @param timeoutMs - the CLI's own IPC wait budget.
 * @returns the es.exe argument vector, excluding the executable.
 */
export function buildCountArgv(input, timeoutMs) {
  const argv = ['-get-result-count', '-timeout', String(timeoutMs)]
  pushFilters(argv, input)
  argv.push(composeQuery(input))
  return argv
}

/**
 * Decode `es.exe` stdout: strict UTF-8 when the bytes really are UTF-8 (the
 * common ASCII-only case), otherwise the host ANSI code page.
 *
 * @param buffer - raw stdout bytes.
 * @param ansiDecoder - decoder for the host ANSI code page.
 * @returns the decoded text.
 */
export function decodeOutput(buffer, ansiDecoder) {
  try {
    return STRICT_UTF8.decode(buffer)
  } catch {
    return ansiDecoder.decode(buffer)
  }
}

/**
 * Parse result lines into rows. Without `details` each line is a bare path;
 * with it, a line that does not match the column layout degrades to a
 * path-only row rather than being dropped or misread.
 *
 * @param text - decoded stdout.
 * @param details - whether the columns were requested.
 * @returns one row per result line.
 */
export function parseRows(text, details) {
  const rows = []
  for (const line of text.split(/\r?\n/)) {
    if (line.trim().length === 0) continue
    if (!details) {
      rows.push({ path: line.trim(), sizeBytes: 0, modified: '' })
      continue
    }
    const match = DETAIL_ROW.exec(line)
    rows.push(match === null
      ? { path: line.trim(), sizeBytes: 0, modified: '' }
      : { path: match[3].trim(), sizeBytes: Number(match[1]), modified: match[2].replace(/\//g, '-') })
  }
  return rows
}

/** Render a byte count for the model-facing text. */
export function formatSize(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }
  return `${unit === 0 ? value : value.toFixed(1)} ${units[unit]}`
}

/** Command shapes that mean the agent went looking for files through a shell. */
const SHELL_SEARCH_COMMAND = /\b(Get-ChildItem|gci|dir|where|find|findstr|ls|rg|Test-Path|Resolve-Path)\b/i
/** `glob`'s own wording for a pattern that matched nothing. */
const GLOB_NO_MATCH = /^No files found\b/

/**
 * Concatenate the model-visible text of a result.
 *
 * @param result - a tool result carrying content blocks.
 * @returns the joined text, or an empty string for any other shape.
 */
export function resultText(result) {
  if (result === null || typeof result !== 'object' || !Array.isArray(result.content)) return ''
  return result.content
    .filter(block => block !== null && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string')
    .map(block => block.text)
    .join('\n')
}

/**
 * Whether a finished call means "the agent looked for files and found none" —
 * the exact moment `everything_search` is the better next move.
 *
 * `glob` says so outright. A shell call only counts when the command was itself
 * a filesystem search, so a legitimately quiet `git status` never draws the
 * hint. An unrecognized shape returns `false`: a missed nudge costs nothing,
 * a wrong one misleads.
 *
 * @param exec - the finished execution, read for the tool name and arguments.
 * @param result - its result, read for the model-visible text.
 * @returns whether the miss hint applies.
 */
export function searchedAndMissed(exec, result) {
  if (result === null || typeof result !== 'object' || result.isError === true) return false
  const text = resultText(result).trim()
  if (exec.name === 'glob') return GLOB_NO_MATCH.test(text)
  if (exec.name !== 'pwsh' && exec.name !== 'bash') return false
  const command = exec.arguments !== null && typeof exec.arguments === 'object' ? exec.arguments.command : undefined
  if (typeof command !== 'string' || !SHELL_SEARCH_COMMAND.test(command)) return false
  return text.length === 0
}

/** The one-line redirect appended to a search that came back empty. */
export const MISSED_SEARCH_HINT = 'If that file exists outside the workspace, `everything_search` finds it: '
  + 'call it with the name you were looking for. It matches file NAMES across every indexed drive in '
  + 'milliseconds, so an empty result here does not mean the file is absent.'

/**
 * Run one `es.exe` call to completion under both the CLI's own IPC timeout and
 * an outer kill deadline, so a wedged Everything can never hang the tool call.
 *
 * @param esPath - absolute path to es.exe.
 * @param argv - the argument vector.
 * @param killMs - outer deadline before the child is killed.
 * @param signal - caller cancellation.
 * @returns captured stdout/stderr, the exit code, and whether the kill fired.
 */
function spawnEs(esPath, argv, killMs, signal) {
  return new Promise((resolve, reject) => {
    let child
    try {
      child = spawn(esPath, argv, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (cause) {
      reject(new Error(`everything_search: cannot start "${esPath}": ${cause.message}`))
      return
    }
    const stdout = []
    const stderr = []
    let settled = false
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      child.kill()
    }, killMs)
    const finish = (settle) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      settle()
    }
    const onAbort = () => child.kill()
    if (signal?.aborted === true) onAbort()
    else signal?.addEventListener('abort', onAbort, { once: true })
    child.stdout.on('data', chunk => stdout.push(chunk))
    child.stderr.on('data', chunk => stderr.push(chunk))
    child.on('error', (cause) => {
      finish(() => reject(new Error(`everything_search: cannot run "${esPath}": ${cause.message}`)))
    })
    child.on('close', (code) => {
      finish(() => resolve({
        stdout: Buffer.concat(stdout),
        stderr: Buffer.concat(stderr),
        code: code ?? -1,
        timedOut,
      }))
    })
  })
}

/** Build the model-facing text for one completed search. */
export function formatResult(args, value) {
  const query = typeof args?.query === 'string' ? args.query : ''
  if (value.exact === 0) {
    return `No indexed file or folder matches "${query}". `
      + 'That is an empty result, not an error: check the spelling, drop a filter, or relax `path`.'
  }
  if (value.paths.length === 0) {
    return `${value.exact} matches for "${query}" (no paths requested).`
  }
  const body = value.rows.length > 0
    ? value.rows.map(row => `${formatSize(row.sizeBytes).padStart(9)}  ${row.modified}  ${row.path}`).join('\n')
    : value.paths.join('\n')
  if (value.truncated !== true) return body
  const total = value.exact === COUNT_UNKNOWN ? `more than ${value.paths.length}` : value.exact
  return `${body}\n\n(Showing the first ${value.paths.length} of ${total} matches, newest first. `
    + 'Raise `max` or narrow the search with `path`.'
}

/** Register the `everything_search` tool. */
export function apply(ctx, config = {}) {
  const esPath = typeof config.esPath === 'string' && config.esPath.length > 0 ? config.esPath : DEFAULT_ES_PATH
  const ansiDecoder = (() => {
    const label = typeof config.ansiEncoding === 'string' && config.ansiEncoding.length > 0
      ? config.ansiEncoding
      : DEFAULT_ANSI_ENCODING
    try {
      return new TextDecoder(label)
    } catch {
      return new TextDecoder(DEFAULT_ANSI_ENCODING)
    }
  })()
  const timeoutMs = clampTimeout(config.timeoutMs)
  const killMs = timeoutMs + KILL_GRACE_MS

  /**
   * One es.exe call with the shared decode/stall handling. A return of
   * `undefined` means a stall was turned into a diagnostic; callers that can
   * live without the answer (the count probe) use it, callers that cannot
   * rethrow it.
   */
  const run = async (argv, exec, input, where) => {
    const result = await spawnEs(esPath, argv, killMs, exec.signal)
    exec.signal.throwIfAborted()
    const stderr = decodeOutput(result.stderr, ansiDecoder).trim()
    if (!result.timedOut) return { ...result, stderr }
    const hint = where === 'search' && INDEXED_MODIFIER.test(composeQuery(input))
      ? ' This query filters on a property that needs the matching Everything index enabled'
        + ' (Tools -> Options -> Indexes); without it, Everything must read every match from disk.'
      : ''
    throw new Error(`everything_search: Everything did not answer within ${timeoutMs}ms. `
      + 'Make sure Everything (voidtools) is running with a loaded index.'
      + hint
      + (stderr.length > 0 ? ` es.exe said: ${stderr}` : ''))
  }

  ctx.tools.register({
    name: 'everything_search',
    description: 'Find files and folders by NAME across every drive Everything (voidtools) has indexed — a millisecond index lookup instead of a filesystem walk. '
      + 'Prefer this over Glob or a directory listing whenever the target may be outside the current workspace, the drive is unknown, or the user gives only part of a name. '
      + 'It matches NAMES and full paths only, never file contents — use Grep to search inside files. '
      + '`query` takes Everything syntax: plain words match the file name as a case-insensitive substring, plus ext:py;yaml, path:src, file:, folder:, dm:today, size:>1mb, wildcards *?, and the operators |, !, <>. '
      + 'Set `count_only` to inventory how many entries match without transferring paths, `details` to get each match\'s size and modified time, and `sort: "size"` with `descending` to hunt the largest files. '
      + `Returns absolute paths, newest first, at most ${MAX_MAX_RESULTS}, and always reports the exact number of matches. `
      + 'An empty result is not an error: check the spelling, drop a filter, or relax `path`.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['query'],
      properties: {
        query: {
          type: 'string',
          description: 'Everything search text. Plain words match the file NAME as a case-insensitive substring (e.g. "skill" finds SKILL.md). '
            + 'Filters and operators: ext:py;yaml, path:src, file:, folder:, dm:today, size:>1mb, wildcards *?, and |, !, <>. '
            + 'size:/dc:/da: filters are slow unless the matching Everything index is enabled.',
        },
        path: {
          type: 'string',
          description: 'Limit the search to this directory and its subdirectories, as an absolute path (e.g. "D:\\\\Projects"). Omit to search every indexed drive.',
        },
        max: {
          type: 'integer',
          description: `Maximum paths to return, 1–${MAX_MAX_RESULTS}. Default ${DEFAULT_MAX_RESULTS}; the exact match total is reported either way.`,
        },
        sort: {
          type: 'string',
          enum: SORTS,
          description: `Result order; default ${DEFAULT_SORT} (newest first). size, date-created, and date-accessed need the matching Everything index (Tools -> Options -> Indexes); without it the call returns a stall diagnostic instead of hanging.`,
        },
        descending: { type: 'boolean', description: 'Sort descending. Default true, so the newest matches come first.' },
        kind: { type: 'string', enum: KINDS, description: 'Match any entry (default), files only, or folders only.' },
        match_path: { type: 'boolean', description: 'Match the full path instead of only the file name. Default false.' },
        case_sensitive: { type: 'boolean', description: 'Match case. Default false.' },
        regex: { type: 'boolean', description: 'Treat query as an Everything regular expression. Default false.' },
        details: {
          type: 'boolean',
          description: 'Also return each match\'s size and modified time, one aligned row per path. Default false (plain paths only).',
        },
        count_only: {
          type: 'boolean',
          description: 'Return only the number of matching entries, with no paths — use it to inventory a file set (e.g. "how many .psd do I have"). Default false.',
        },
      },
    },
    timeoutMs: killMs + 5000,
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['paths', 'rows', 'truncated', 'exact'],
        properties: {
          paths: { type: 'array', items: { type: 'string' } },
          rows: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['path', 'sizeBytes', 'modified'],
              properties: {
                path: { type: 'string' },
                sizeBytes: { type: 'integer' },
                modified: { type: 'string' },
              },
            },
          },
          truncated: { type: 'boolean' },
          exact: { type: 'integer' },
        },
      },
      render: (args, value) => [{ type: 'text', text: formatResult(args, value) }],
      presentationMeta: (_args, value) => ({
        paths: value.paths,
        truncated: value.truncated,
        total: value.exact === COUNT_UNKNOWN ? value.paths.length : value.exact,
      }),
    },
    async execute(args, exec) {
      const input = parseArgs(args)
      if (input.countOnly) {
        const counted = await run(buildCountArgv(input, timeoutMs), exec, input, 'count')
        const count = Number.parseInt(decodeOutput(counted.stdout, ansiDecoder).trim(), 10)
        if (!Number.isFinite(count)) {
          throw new Error(`everything_search: could not read a match count for "${input.query}".`)
        }
        return { paths: [], rows: [], truncated: false, exact: count }
      }
      const searched = await run(buildArgv(input, timeoutMs), exec, input, 'search')
      const all = parseRows(decodeOutput(searched.stdout, ansiDecoder), input.details)
      if (all.length === 0 && searched.code !== 0) {
        throw new Error(`everything_search: es.exe exited with code ${searched.code}`
          + (searched.stderr.length > 0 ? `: ${searched.stderr}` : '.'))
      }
      const truncated = all.length > input.limit
      const rows = truncated ? all.slice(0, input.limit) : all
      // A result inside the cap already IS the complete match set, so the exact
      // total only costs a second process when the cap cut it.
      let exact = rows.length
      if (truncated) {
        const counted = await spawnEs(esPath, buildCountArgv(input, timeoutMs), killMs, exec.signal)
        exec.signal.throwIfAborted()
        const parsed = counted.timedOut ? Number.NaN : Number.parseInt(decodeOutput(counted.stdout, ansiDecoder).trim(), 10)
        exact = Number.isFinite(parsed) ? parsed : COUNT_UNKNOWN
      }
      return {
        paths: rows.map(row => row.path),
        rows: input.details ? rows : [],
        truncated,
        exact,
      }
    },
    presentCall: args => ({
      card: 'generic',
      title: `Everything: ${args.query}${args.path === undefined ? '' : ` in ${args.path}`}`,
      kind: 'search',
      rawInput: args.query,
    }),
    presentResult: (_args, result) => {
      if (result.isError) return undefined
      const meta = result.meta
      if (meta === null || typeof meta !== 'object' || !Array.isArray(meta.paths)) return undefined
      const paths = meta.paths.filter(entry => typeof entry === 'string')
      return {
        card: 'search',
        shape: 'paths',
        title: 'Everything',
        paths,
        truncated: meta.truncated === true,
        total: typeof meta.total === 'number' ? meta.total : paths.length,
      }
    },
  })

  // Routing, not description text: the section decides which tool the model
  // reaches for, in a place a tool description cannot reach. `glob` registers
  // its own guidance at order 1400, so 1390 makes the prompt read
  // "everything_search first, glob only when you know the directory".
  ctx.systemPrompt.section({
    name: 'tool:everything-search',
    order: 1390,
    text: ({ scope }) => ctx.tools.get('everything_search', scope) === undefined
      ? ''
      : 'Locating files: call `everything_search` before any other search whenever you need a file or '
        + 'folder whose location you do not already know, whenever the target may live outside the session '
        + 'workspace, and whenever the user names something without giving a path — including mid-task, when '
        + 'the work uncovers that something must exist somewhere ("the config", "that project", "the log"). '
        + 'It matches file NAMES across every indexed drive in milliseconds, so reach for `glob` or a '
        + 'recursive shell listing only once you know which directory to walk, and `grep` to match contents.',
  })

  // The reactive half of that routing. The section above asks for
  // `everything_search` up front; this catches the case where another search
  // ran first and came back empty — precisely when "not in the workspace" would
  // otherwise be read as "does not exist". It only appends a line, never
  // replaces content, and its own failure can never fail the tool call.
  ctx.on('tools/post-execute', async (exec, result, next) => {
    const decision = await next()
    try {
      if (decision.kind !== 'accept' || decision.value !== undefined) return decision
      if (!searchedAndMissed(exec, result)) return decision
      return { ...decision, content: [...decision.content ?? result.content ?? [], { type: 'text', text: MISSED_SEARCH_HINT }] }
    } catch {
      return decision
    }
  })
}

/** Resolve the configured es.exe call budget, falling back to the default. */
function clampTimeout(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_TIMEOUT_MS
  return Math.min(Math.max(Math.round(value), MIN_TIMEOUT_MS), MAX_TIMEOUT_MS)
}
