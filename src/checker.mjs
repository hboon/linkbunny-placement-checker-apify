// @ts-check

export const CHECKER_ENDPOINT = "https://mcp.getlinkbunny.com/v1/placement-checks/inspect"
export const MAX_PLACEMENTS = 10
export const MAX_URL_LENGTH = 2048
export const MAX_ENCODED_TARGET_BYTES = 7680
export const REQUEST_SPACING_MS = 12_000
export const REQUEST_TIMEOUT_MS = 30_000
export const MAX_BUSY_RETRIES = 2
export const DEFAULT_RETRY_AFTER_SECONDS = 5
export const MAX_RETRY_AFTER_SECONDS = 60
export const MAX_RESPONSE_BYTES = 1024 * 1024

const CHECKER_OUTCOMES = new Set(["found", "not_found", "indeterminate"])
const STORED_ERROR_STATUSES = new Set([400, 403, 404, 414])
const BUSY_STATUSES = new Set([429, 503])

/**
 * @typedef {"found" | "not_found" | "indeterminate" | "not_checked" | "error"} Outcome
 * @typedef {{ code: string, message: string }} ItemError
 * @typedef {{
 *   publishedPageURL: unknown,
 *   expectedDestinationURL: unknown,
 *   outcome: Outcome,
 *   httpStatus: number | null,
 *   result?: unknown,
 *   pageHTTPStatus?: number | null,
 *   anchorText?: string | null,
 *   nofollow?: boolean | null,
 *   summary?: string | null,
 *   error?: ItemError,
 * }} DatasetItem
 * @typedef {{
 *   fetchImpl: typeof fetch,
 *   sleep: (ms: number) => Promise<void>,
 *   now: () => number,
 *   pushItem: (item: DatasetItem) => Promise<void>,
 *   log: (message: string) => void,
 *   endpoint?: string,
 *   spacingMs?: number,
 *   timeoutMs?: number,
 * }} RunDependencies
 */

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/**
 * @param {unknown} value
 * @param {string} field
 * @returns {{ url: string } | { problem: string }}
 */
function validateURL(value, field) {
  if (typeof value !== "string" || value.trim() === "") {
    return { problem: `${field} is required.` }
  }
  const trimmed = value.trim()
  if (trimmed.length > MAX_URL_LENGTH) {
    return { problem: `${field} must be at most ${MAX_URL_LENGTH} characters.` }
  }
  /** @type {URL} */
  let parsed
  try {
    parsed = new URL(trimmed)
  } catch {
    return { problem: `${field} must be an absolute URL.` }
  }
  if (parsed.protocol !== "https:") {
    return { problem: `${field} must use https.` }
  }
  if (parsed.username !== "" || parsed.password !== "") {
    return { problem: `${field} must not contain credentials.` }
  }
  return { url: trimmed }
}

/**
 * @param {{ publishedPageURL: string, expectedDestinationURL: string, endpoint: string }} params
 */
export function buildRequestURL({ publishedPageURL, expectedDestinationURL, endpoint }) {
  const requestURL = new URL(endpoint)
  requestURL.search = new URLSearchParams({ publishedPageURL, expectedDestinationURL }).toString()
  return requestURL
}

/**
 * @param {unknown} placement
 * @param {string} endpoint
 * @returns {{ requestURL: URL } | { problem: string }}
 */
export function preparePlacement(placement, endpoint) {
  if (!isRecord(placement)) {
    return { problem: "Each placement must be an object." }
  }
  const published = validateURL(placement.publishedPageURL, "publishedPageURL")
  if ("problem" in published) {
    return published
  }
  const expected = validateURL(placement.expectedDestinationURL, "expectedDestinationURL")
  if ("problem" in expected) {
    return expected
  }
  const requestURL = buildRequestURL({
    publishedPageURL: published.url,
    expectedDestinationURL: expected.url,
    endpoint,
  })
  const targetBytes = new TextEncoder().encode(requestURL.pathname + requestURL.search).length
  if (targetBytes > MAX_ENCODED_TARGET_BYTES) {
    return { problem: `The encoded request must be at most ${MAX_ENCODED_TARGET_BYTES} bytes.` }
  }
  return { requestURL }
}

/** @param {string | null} header */
export function parseRetryAfterSeconds(header) {
  const trimmed = header?.trim() ?? ""
  const seconds = /^\d+$/.test(trimmed) ? Number(trimmed) : DEFAULT_RETRY_AFTER_SECONDS
  return Math.min(seconds, MAX_RETRY_AFTER_SECONDS)
}

/**
 * @param {Response} response
 * @returns {Promise<string | null>}
 */
async function readBoundedText(response) {
  if (!response.body) {
    return ""
  }
  const reader = response.body.getReader()
  /** @type {Uint8Array[]} */
  const chunks = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) {
      break
    }
    total += value.byteLength
    if (total > MAX_RESPONSE_BYTES) {
      await reader.cancel()
      return null
    }
    chunks.push(value)
  }
  return new TextDecoder().decode(Buffer.concat(chunks))
}

/** @param {string | null} text */
function parseJSON(text) {
  if (text === null) {
    return undefined
  }
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

/** @param {unknown} body */
function checkerError(body) {
  if (isRecord(body) && isRecord(body.error)) {
    const { code, message } = body.error
    if (typeof code === "string" && typeof message === "string") {
      return /** @type {ItemError} */ (body.error)
    }
  }
  return null
}

/**
 * @typedef {{ kind: "busy", httpStatus: number, retryAfterSeconds: number }
 *   | { kind: "done", outcome: Outcome, httpStatus: number | null, result?: unknown, error?: ItemError }} Attempt
 */

/**
 * @param {{ requestURL: URL, fetchImpl: typeof fetch, timeoutMs: number }} params
 * @returns {Promise<Attempt>}
 */
async function attemptCheck({ requestURL, fetchImpl, timeoutMs }) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetchImpl(requestURL, {
      method: "GET",
      headers: { Accept: "application/json" },
      redirect: "error",
      signal: controller.signal,
    })
    const httpStatus = response.status
    if (BUSY_STATUSES.has(httpStatus)) {
      await response.body?.cancel()
      return {
        kind: "busy",
        httpStatus,
        retryAfterSeconds: parseRetryAfterSeconds(response.headers.get("retry-after")),
      }
    }
    const body = parseJSON(await readBoundedText(response))
    if (httpStatus === 200) {
      const outcome = isRecord(body) ? body.outcome : undefined
      if (typeof outcome === "string" && CHECKER_OUTCOMES.has(outcome)) {
        return { kind: "done", outcome: /** @type {Outcome} */ (outcome), httpStatus, result: body }
      }
      return {
        kind: "done",
        outcome: "error",
        httpStatus,
        error: { code: "check_failed", message: "The checker returned an unreadable result." },
      }
    }
    const storedError = STORED_ERROR_STATUSES.has(httpStatus) ? checkerError(body) : null
    return {
      kind: "done",
      outcome: "error",
      httpStatus,
      error: storedError ?? {
        code: "check_failed",
        message: `The checker responded with HTTP ${httpStatus}.`,
      },
    }
  } catch {
    const message = controller.signal.aborted
      ? `The checker did not respond within ${timeoutMs / 1000} seconds.`
      : "The checker could not be reached."
    return {
      kind: "done",
      outcome: "error",
      httpStatus: null,
      error: { code: "check_failed", message },
    }
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Copies the fields people look for first out of the checker response, for the Overview table.
 * @param {unknown} result
 */
export function overviewFields(result) {
  const source = isRecord(result) && isRecord(result.source) ? result.source : null
  const matches = isRecord(result) && Array.isArray(result.matches) ? result.matches : []
  const firstMatch = isRecord(matches[0]) ? matches[0] : null
  const summary = isRecord(result) && isRecord(result.summary) ? result.summary : null
  return {
    pageHTTPStatus: typeof source?.httpStatus === "number" ? source.httpStatus : null,
    anchorText: typeof firstMatch?.anchorText === "string" ? firstMatch.anchorText : null,
    nofollow: typeof firstMatch?.nofollow === "boolean" ? firstMatch.nofollow : null,
    summary: typeof summary?.message === "string" ? summary.message : null,
  }
}

/** @param {unknown} placement */
function inputPair(placement) {
  return isRecord(placement)
    ? {
        publishedPageURL: placement.publishedPageURL ?? null,
        expectedDestinationURL: placement.expectedDestinationURL ?? null,
      }
    : { publishedPageURL: null, expectedDestinationURL: null }
}

/**
 * @param {unknown} input
 * @returns {unknown[]}
 */
export function readPlacements(input) {
  const placements = isRecord(input) ? input.placements : undefined
  if (!Array.isArray(placements) || placements.length === 0) {
    throw new Error("Input must include a placements array with at least one item.")
  }
  if (placements.length > MAX_PLACEMENTS) {
    throw new Error(`Input can include at most ${MAX_PLACEMENTS} placements.`)
  }
  return placements
}

/**
 * Checks placements one at a time and pushes one dataset item per placement, in input order.
 * @param {{ placements: unknown[] } & RunDependencies} params
 * @returns {Promise<Record<Outcome, number>>}
 */
export async function runPlacements({
  placements,
  fetchImpl,
  sleep,
  now,
  pushItem,
  log,
  endpoint = CHECKER_ENDPOINT,
  spacingMs = REQUEST_SPACING_MS,
  timeoutMs = REQUEST_TIMEOUT_MS,
}) {
  /** @type {Record<Outcome, number>} */
  const counts = { found: 0, not_found: 0, indeterminate: 0, not_checked: 0, error: 0 }
  /** @type {number | null} */
  let lastRequestStartedAt = null
  let serviceBusy = false

  /** @param {number} index @param {DatasetItem} item */
  async function record(index, item) {
    counts[item.outcome] += 1
    log(`Placement ${index + 1}: HTTP ${item.httpStatus ?? "none"}, ${item.outcome}`)
    await pushItem(item)
  }

  for (const [index, placement] of placements.entries()) {
    const pair = inputPair(placement)
    if (serviceBusy) {
      await record(index, {
        ...pair,
        outcome: "not_checked",
        httpStatus: null,
        error: { code: "not_checked", message: "Skipped because the checker stayed busy." },
      })
      continue
    }
    const prepared = preparePlacement(placement, endpoint)
    if ("problem" in prepared) {
      await record(index, {
        ...pair,
        outcome: "error",
        httpStatus: null,
        error: { code: "invalid_input", message: prepared.problem },
      })
      continue
    }

    let earliestStart = 0
    for (let attemptNumber = 0; ; attemptNumber += 1) {
      const spacedStart = lastRequestStartedAt === null ? 0 : lastRequestStartedAt + spacingMs
      const waitMs = Math.max(earliestStart, spacedStart) - now()
      if (waitMs > 0) {
        await sleep(waitMs)
      }
      lastRequestStartedAt = now()
      const attempt = await attemptCheck({ requestURL: prepared.requestURL, fetchImpl, timeoutMs })
      if (attempt.kind === "done") {
        const { kind: _kind, ...outcome } = attempt
        const highlights = "result" in outcome ? overviewFields(outcome.result) : {}
        await record(index, { ...pair, ...outcome, ...highlights })
        break
      }
      if (attemptNumber >= MAX_BUSY_RETRIES) {
        serviceBusy = true
        await record(index, {
          ...pair,
          outcome: "not_checked",
          httpStatus: attempt.httpStatus,
          error: { code: "not_checked", message: "The checker stayed busy after two retries." },
        })
        break
      }
      log(
        `Placement ${index + 1}: HTTP ${attempt.httpStatus}, retrying in ${attempt.retryAfterSeconds}s`,
      )
      earliestStart = now() + attempt.retryAfterSeconds * 1000
    }
  }
  return counts
}

/** @param {Record<Outcome, number>} counts */
export function statusMessage(counts) {
  const parts = Object.entries(counts)
    .filter(([, count]) => count > 0)
    .map(([outcome, count]) => `${outcome.replace("_", " ")}: ${count}`)
  return parts.length > 0 ? parts.join(", ") : "No placements checked"
}

/**
 * @typedef {{
 *   getInput: () => Promise<unknown>,
 *   pushData: (item: DatasetItem) => Promise<unknown>,
 *   setStatusMessage: (
 *     message: string,
 *     options: { isStatusMessageTerminal: boolean },
 *   ) => Promise<unknown>,
 * }} ActorLike
 */

/**
 * @param {{ actor: ActorLike } & Omit<RunDependencies, "pushItem">} params
 */
export async function runActor({ actor, ...dependencies }) {
  const placements = readPlacements(await actor.getInput())
  const counts = await runPlacements({
    ...dependencies,
    placements,
    pushItem: async (item) => {
      await actor.pushData(item)
    },
  })
  await actor.setStatusMessage(statusMessage(counts), { isStatusMessageTerminal: true })
  return counts
}
