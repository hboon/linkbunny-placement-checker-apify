import { describe, expect, test } from "bun:test"
import {
  CHECKER_ENDPOINT,
  parseRetryAfterSeconds,
  readPlacements,
  runActor,
  overviewFields,
  runPlacements,
  statusMessage,
} from "../src/checker.mjs"

const FIXTURE_SOURCE = "https://getlinkbunny.com/sandbox/chatgpt/reviewer-1/resources/"
const FIXTURE_DESTINATION = "https://getlinkbunny.com/sandbox/chatgpt/partner-1/"
const MOCK_ENDPOINT = "https://checker.invalid/v1/placement-checks/inspect"

type Reply = { status: number; body?: string; headers?: Record<string, string> } | Error | "hang"

const foundResult = {
  outcome: "found",
  source: { requestedURL: FIXTURE_SOURCE, outcome: "fetched", httpStatus: 200, redirects: [] },
  destination: {
    requestedURL: FIXTURE_DESTINATION,
    outcome: "fetched",
    httpStatus: 200,
    redirects: [],
  },
  matches: [
    {
      href: "/sandbox/chatgpt/partner-1/",
      resolvedURL: FIXTURE_DESTINATION,
      anchorText: "Partner one",
      relTokens: ["nofollow"],
      nofollow: true,
    },
  ],
  summary: { status: "ok", message: "Found", issues: [] },
  matchesTruncated: false,
  canonicalOmitted: false,
}

function json(status: number, body: unknown, headers: Record<string, string> = {}): Reply {
  return { status, body: JSON.stringify(body), headers }
}

function harness(replies: Reply[]) {
  let clock = 1_000_000
  let inFlight = 0
  const calls: { url: URL; init: RequestInit; startedAt: number }[] = []
  const sleeps: number[] = []
  const items: Record<string, unknown>[] = []
  const logs: string[] = []

  const fetchImpl = (async (input: URL, init: RequestInit) => {
    calls.push({ url: new URL(input), init, startedAt: clock })
    expect(inFlight).toBe(0)
    inFlight += 1
    try {
      const reply = replies.shift()
      if (reply === undefined) {
        throw new Error("Unexpected request")
      }
      if (reply === "hang") {
        return await new Promise<Response>((_, reject) => {
          init.signal?.addEventListener("abort", () => reject(new Error("aborted")))
        })
      }
      if (reply instanceof Error) {
        throw reply
      }
      clock += 1500
      return new Response(reply.body ?? "", { status: reply.status, headers: reply.headers })
    } finally {
      inFlight -= 1
    }
  }) as unknown as typeof fetch

  const dependencies = {
    fetchImpl,
    sleep: async (ms: number) => {
      sleeps.push(ms)
      clock += ms
    },
    now: () => clock,
    pushItem: async (item: Record<string, unknown>) => {
      items.push(item)
    },
    log: (message: string) => logs.push(message),
    endpoint: MOCK_ENDPOINT,
  }
  return { calls, sleeps, items, logs, dependencies, remaining: () => replies.length }
}

const fixturePair = {
  publishedPageURL: FIXTURE_SOURCE,
  expectedDestinationURL: FIXTURE_DESTINATION,
}

describe("local validation", () => {
  test("invalid placements become invalid_input without any request", async () => {
    const h = harness([])
    const placements = [
      { publishedPageURL: "http://example.com/a", expectedDestinationURL: FIXTURE_DESTINATION },
      { publishedPageURL: FIXTURE_SOURCE, expectedDestinationURL: "https://user:pw@example.com/" },
      { publishedPageURL: FIXTURE_SOURCE },
      { publishedPageURL: "   ", expectedDestinationURL: FIXTURE_DESTINATION },
      { publishedPageURL: "not a url", expectedDestinationURL: FIXTURE_DESTINATION },
      {
        publishedPageURL: `https://example.com/${"a".repeat(2048)}`,
        expectedDestinationURL: FIXTURE_DESTINATION,
      },
      {
        publishedPageURL: `https://example.com/${"%".repeat(1900)}`,
        expectedDestinationURL: `https://example.com/${"%".repeat(1900)}`,
      },
      "https://example.com/",
      42,
    ]
    const counts = await runPlacements({ placements, ...h.dependencies })
    expect(h.calls).toHaveLength(0)
    expect(h.sleeps).toHaveLength(0)
    expect(h.items).toHaveLength(placements.length)
    for (const item of h.items) {
      expect(item.outcome).toBe("error")
      expect(item.httpStatus).toBeNull()
      expect((item.error as { code: string }).code).toBe("invalid_input")
      expect(item).not.toHaveProperty("result")
    }
    expect(h.items[2]).toMatchObject({
      publishedPageURL: FIXTURE_SOURCE,
      expectedDestinationURL: null,
    })
    expect(h.items[7]).toMatchObject({ publishedPageURL: null, expectedDestinationURL: null })
    expect(counts.error).toBe(placements.length)
  })

  test("run-level input problems fail before any request", async () => {
    for (const input of [
      null,
      {},
      { placements: [] },
      { placements: "x" },
      { placements: Array(11).fill(fixturePair) },
    ]) {
      const h = harness([])
      const actor = {
        getInput: async () => input,
        pushData: async () => {
          throw new Error("must not push")
        },
        setStatusMessage: async () => {},
      }
      await expect(runActor({ actor, ...h.dependencies })).rejects.toThrow()
      expect(h.calls).toHaveLength(0)
    }
  })

  test("readPlacements accepts 1 to 10 items", () => {
    expect(readPlacements({ placements: [fixturePair] })).toHaveLength(1)
    expect(readPlacements({ placements: Array(10).fill(fixturePair) })).toHaveLength(10)
  })
})

describe("requests", () => {
  test("sends one GET with exactly the two encoded parameters and preserves the result", async () => {
    const h = harness([json(200, foundResult)])
    const published = "https://example.com/a+b?q=%2F&x=1"
    const expected = "https://example.com/c d"
    await runPlacements({
      placements: [{ publishedPageURL: ` ${published} `, expectedDestinationURL: expected }],
      ...h.dependencies,
    })
    expect(h.calls).toHaveLength(1)
    const { url, init } = h.calls[0]
    expect(`${url.origin}${url.pathname}`).toBe(MOCK_ENDPOINT)
    expect([...url.searchParams.keys()].sort()).toEqual([
      "expectedDestinationURL",
      "publishedPageURL",
    ])
    expect(url.search).toContain("a%2Bb")
    expect(url.search).toContain("%252F")
    expect(url.searchParams.get("publishedPageURL")).toBe(published)
    expect(url.searchParams.get("expectedDestinationURL")).toBe(expected)
    expect(init.method).toBe("GET")
    expect(init.redirect).toBe("error")
    expect(new Headers(init.headers).has("origin")).toBe(false)
    expect(h.items).toEqual([
      {
        publishedPageURL: ` ${published} `,
        expectedDestinationURL: expected,
        outcome: "found",
        httpStatus: 200,
        result: foundResult,
        pageHTTPStatus: 200,
        anchorText: "Partner one",
        nofollow: true,
        summary: "Found",
      },
    ])
  })

  test("defaults to the production checker endpoint", () => {
    expect(CHECKER_ENDPOINT).toBe("https://mcp.getlinkbunny.com/v1/placement-checks/inspect")
  })

  test("copies not_found and indeterminate outcomes without reinterpreting", async () => {
    const notFound = { ...foundResult, outcome: "not_found", matches: [] }
    const indeterminate = { ...foundResult, outcome: "indeterminate", matches: [] }
    const h = harness([json(200, notFound), json(200, indeterminate)])
    await runPlacements({ placements: [fixturePair, fixturePair], ...h.dependencies })
    expect(h.items.map((item) => item.outcome)).toEqual(["not_found", "indeterminate"])
    expect(h.items[0].result).toEqual(notFound)
    expect(h.items[1].result).toEqual(indeterminate)
  })

  test("starts requests one at a time at least 12 seconds apart, in input order", async () => {
    const h = harness([json(200, foundResult), json(200, foundResult), json(200, foundResult)])
    await runPlacements({ placements: [fixturePair, fixturePair, fixturePair], ...h.dependencies })
    const starts = h.calls.map((call) => call.startedAt)
    expect(starts[1] - starts[0]).toBeGreaterThanOrEqual(12_000)
    expect(starts[2] - starts[1]).toBeGreaterThanOrEqual(12_000)
    expect(h.items).toHaveLength(3)
  })

  test("invalid items between checks send nothing and keep their position", async () => {
    const h = harness([json(200, foundResult), json(200, foundResult)])
    await runPlacements({
      placements: [
        fixturePair,
        { publishedPageURL: "http://example.com/", expectedDestinationURL: FIXTURE_DESTINATION },
        fixturePair,
      ],
      ...h.dependencies,
    })
    expect(h.calls).toHaveLength(2)
    expect(h.items.map((item) => item.outcome)).toEqual(["found", "error", "found"])
  })
})

describe("busy responses", () => {
  test("429 waits Retry-After, then retries the same placement", async () => {
    const h = harness([
      json(429, { error: { code: "rate_limited", message: "Slow down" } }, { "Retry-After": "20" }),
      json(200, foundResult),
    ])
    await runPlacements({ placements: [fixturePair], ...h.dependencies })
    expect(h.calls).toHaveLength(2)
    expect(h.calls[1].startedAt - h.calls[0].startedAt).toBeGreaterThanOrEqual(20_000)
    expect(h.calls[1].url.href).toBe(h.calls[0].url.href)
    expect(h.items).toEqual([
      {
        ...fixturePair,
        outcome: "found",
        httpStatus: 200,
        result: foundResult,
        pageHTTPStatus: 200,
        anchorText: "Partner one",
        nofollow: true,
        summary: "Found",
      },
    ])
  })

  test("Retry-After is capped at 60 seconds and spacing still applies to short values", async () => {
    const h = harness([
      json(503, { error: { code: "overloaded", message: "Busy" } }, { "Retry-After": "600" }),
      json(503, { error: { code: "overloaded", message: "Busy" } }, { "Retry-After": "1" }),
      json(200, foundResult),
    ])
    await runPlacements({ placements: [fixturePair], ...h.dependencies })
    const gap1 = h.calls[1].startedAt - h.calls[0].startedAt
    const gap2 = h.calls[2].startedAt - h.calls[1].startedAt
    expect(gap1).toBeGreaterThanOrEqual(60_000)
    expect(gap1).toBeLessThan(62_000)
    expect(gap2).toBeGreaterThanOrEqual(12_000)
    expect(gap2).toBeLessThan(13_000)
  })

  test("parses Retry-After with default 5 and cap 60", () => {
    expect(parseRetryAfterSeconds(null)).toBe(5)
    expect(parseRetryAfterSeconds("abc")).toBe(5)
    expect(parseRetryAfterSeconds("Wed, 21 Oct 2026 07:28:00 GMT")).toBe(5)
    expect(parseRetryAfterSeconds(" 7 ")).toBe(7)
    expect(parseRetryAfterSeconds("61")).toBe(60)
  })

  test("a third busy response marks this and every remaining placement not_checked", async () => {
    const busy = json(
      503,
      { error: { code: "overloaded", message: "Busy" } },
      { "Retry-After": "5" },
    )
    const h = harness([json(200, foundResult), busy, busy, busy])
    const counts = await runPlacements({
      placements: [fixturePair, fixturePair, fixturePair, fixturePair],
      ...h.dependencies,
    })
    expect(h.calls).toHaveLength(4)
    expect(h.remaining()).toBe(0)
    expect(h.items.map((item) => [item.outcome, item.httpStatus])).toEqual([
      ["found", 200],
      ["not_checked", 503],
      ["not_checked", null],
      ["not_checked", null],
    ])
    for (const item of h.items.slice(1)) {
      expect((item.error as { code: string }).code).toBe("not_checked")
      expect(item).not.toHaveProperty("result")
    }
    expect(counts).toEqual({ found: 1, not_found: 0, indeterminate: 0, not_checked: 3, error: 0 })
  })

  test("the busy counter resets for each placement", async () => {
    const busy = json(
      429,
      { error: { code: "rate_limited", message: "Slow" } },
      { "Retry-After": "1" },
    )
    const h = harness([busy, busy, json(200, foundResult), busy, busy, json(200, foundResult)])
    await runPlacements({ placements: [fixturePair, fixturePair], ...h.dependencies })
    expect(h.calls).toHaveLength(6)
    expect(h.items.map((item) => item.outcome)).toEqual(["found", "found"])
  })
})

describe("failures", () => {
  test("400, 403, 404 and 414 store the checker error unchanged without retry", async () => {
    const errors = [
      [400, { code: "invalid_request", message: "Bad input" }],
      [403, { code: "invalid_request", message: "Host refused" }],
      [404, { code: "route_not_found", message: "Unknown route" }],
      [414, { code: "uri_too_long", message: "Too long", limitBytes: 7680 }],
    ] as const
    const h = harness(errors.map(([status, error]) => json(status, { error })))
    await runPlacements({ placements: errors.map(() => fixturePair), ...h.dependencies })
    expect(h.calls).toHaveLength(4)
    expect(h.items).toEqual(
      errors.map(([status, error]) => ({
        ...fixturePair,
        outcome: "error",
        httpStatus: status,
        error,
      })),
    )
  })

  test("500, malformed 200, oversized bodies and network failures are check_failed without retry", async () => {
    const h = harness([
      json(500, { error: { code: "check_failed", message: "Boom" } }),
      { status: 200, body: "<html>" },
      json(200, { outcome: "maybe" }),
      { status: 200, body: `{"outcome":"found","pad":"${"x".repeat(1024 * 1024)}"}` },
      new TypeError("fetch failed"),
      { status: 400, body: "not json" },
    ])
    await runPlacements({ placements: Array(6).fill(fixturePair), ...h.dependencies })
    expect(h.calls).toHaveLength(6)
    expect(
      h.items.map((item) => [item.outcome, item.httpStatus, (item.error as { code: string }).code]),
    ).toEqual([
      ["error", 500, "check_failed"],
      ["error", 200, "check_failed"],
      ["error", 200, "check_failed"],
      ["error", 200, "check_failed"],
      ["error", null, "check_failed"],
      ["error", 400, "check_failed"],
    ])
  })

  test("a request that exceeds the client timeout is aborted and not retried", async () => {
    const h = harness(["hang", json(200, foundResult)])
    await runPlacements({ placements: [fixturePair], ...h.dependencies, timeoutMs: 20 })
    expect(h.calls).toHaveLength(1)
    expect(h.calls[0].init.signal?.aborted).toBe(true)
    expect(h.items[0]).toMatchObject({ outcome: "error", httpStatus: null })
    expect((h.items[0].error as { message: string }).message).toContain("did not respond")
  })
})

describe("logging and status", () => {
  test("logs only index, status and outcome, never URLs", async () => {
    const h = harness([
      json(429, { error: { code: "rate_limited", message: "Slow" } }, { "Retry-After": "3" }),
      json(200, foundResult),
    ])
    await runPlacements({
      placements: [
        fixturePair,
        { publishedPageURL: "http://secret.example/", expectedDestinationURL: "x" },
      ],
      ...h.dependencies,
    })
    expect(h.logs.length).toBeGreaterThan(0)
    for (const line of h.logs) {
      expect(line).not.toMatch(/https?:|example|getlinkbunny/i)
    }
  })

  test("runActor pushes items and sets a status message with outcome counts", async () => {
    const h = harness([json(200, foundResult)])
    const pushed: unknown[] = []
    let status = ""
    let terminal = false
    const actor = {
      getInput: async () => ({
        placements: [
          fixturePair,
          { publishedPageURL: "http://x.example/", expectedDestinationURL: "y" },
        ],
      }),
      pushData: async (item: unknown) => {
        pushed.push(item)
      },
      setStatusMessage: async (message: string, options: { isStatusMessageTerminal: boolean }) => {
        status = message
        terminal = options.isStatusMessageTerminal
      },
    }
    await runActor({ actor, ...h.dependencies })
    expect(pushed).toHaveLength(2)
    expect(status).toBe("found: 1, error: 1")
    expect(terminal).toBe(true)
    expect(
      statusMessage({ found: 0, not_found: 2, indeterminate: 0, not_checked: 1, error: 0 }),
    ).toBe("not found: 2, not checked: 1")
  })
})

describe("overview fields", () => {
  test("copies page status, first anchor, nofollow and summary, and leaves gaps null", () => {
    expect(overviewFields(foundResult)).toEqual({
      pageHTTPStatus: 200,
      anchorText: "Partner one",
      nofollow: true,
      summary: "Found",
    })
    expect(overviewFields({ ...foundResult, matches: [] })).toEqual({
      pageHTTPStatus: 200,
      anchorText: null,
      nofollow: null,
      summary: "Found",
    })
    expect(overviewFields(null)).toEqual({
      pageHTTPStatus: null,
      anchorText: null,
      nofollow: null,
      summary: null,
    })
  })

  test("a not_found item carries the page status and nulls for the missing link", async () => {
    const notFoundResult = { ...foundResult, outcome: "not_found", matches: [] }
    const h = harness([json(200, notFoundResult)])
    await runPlacements({ placements: [fixturePair], ...h.dependencies })
    expect(h.items).toEqual([
      {
        ...fixturePair,
        outcome: "not_found",
        httpStatus: 200,
        result: notFoundResult,
        pageHTTPStatus: 200,
        anchorText: null,
        nofollow: null,
        summary: "Found",
      },
    ])
  })

  test("items without a checker result carry no overview fields", async () => {
    const busy = json(
      503,
      { error: { code: "overloaded", message: "Busy" } },
      { "Retry-After": "5" },
    )
    const h = harness([json(500, {}), { status: 200, body: "not json" }, busy, busy, busy])
    await runPlacements({
      placements: [
        fixturePair,
        fixturePair,
        { publishedPageURL: "http://example.com/a", expectedDestinationURL: FIXTURE_DESTINATION },
        fixturePair,
        fixturePair,
      ],
      ...h.dependencies,
    })
    expect(h.items.map((item) => item.outcome)).toEqual([
      "error",
      "error",
      "error",
      "not_checked",
      "not_checked",
    ])
    for (const item of h.items) {
      for (const key of ["pageHTTPStatus", "anchorText", "nofollow", "summary"]) {
        expect(item).not.toHaveProperty(key)
      }
    }
  })
})
