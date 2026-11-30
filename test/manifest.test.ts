import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { MAX_PLACEMENTS } from "../src/checker.mjs"

const root = join(import.meta.dir, "..")
const read = (path: string) => readFileSync(join(root, path), "utf8")

const BANNED_PUBLIC_PHRASES = [
  "owner-authorized",
  "typed tools",
  "existing LinkBunny HTTPS API",
  "data for review",
  "permission to change a site",
  "material URL changes",
  "owner authorization",
  "specific authorization",
  "owner-managed site",
]

describe("Actor definition", () => {
  const actor = JSON.parse(read(".actor/actor.json"))
  const input = JSON.parse(read(".actor/input_schema.json"))

  test("points at the Store README and schemas and fixes memory at 256 MB", () => {
    expect(actor.name).toBe("backlink-placement-checker")
    expect(actor.readme).toBe("./README.md")
    expect(actor.input).toBe("./input_schema.json")
    expect(actor.storages.dataset).toBe("./dataset_schema.json")
    expect(actor.output).toBe("./output_schema.json")
    expect([actor.minMemoryMbytes, actor.maxMemoryMbytes, actor.defaultMemoryMbytes]).toEqual([
      256, 256, 256,
    ])
    expect(actor.usesStandbyMode).toBe(false)
    expect(JSON.parse(read(".actor/dataset_schema.json")).actorSpecification).toBe(1)
  })

  test("output schema opens the default dataset in a view the dataset schema defines", () => {
    const output = JSON.parse(read(join(".actor", actor.output)))
    const datasetViews = JSON.parse(read(".actor/dataset_schema.json")).views
    expect(output.actorOutputSchemaVersion).toBe(1)
    expect(typeof output.title).toBe("string")

    const entries = Object.values(output.properties) as Record<string, unknown>[]
    expect(entries).toHaveLength(1)
    const [results] = entries
    expect(results.type).toBe("string")
    expect(typeof results.title).toBe("string")

    const runLinks: Record<string, string> = {
      "links.apiDefaultDatasetUrl": "https://api.apify.com/v2/datasets/fixtureDatasetID",
    }
    const resolved = String(results.template).replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, name) => {
      expect(runLinks[name]).toBeDefined()
      return runLinks[name]
    })
    const url = new URL(resolved)
    expect(url.origin + url.pathname).toBe(
      "https://api.apify.com/v2/datasets/fixtureDatasetID/items",
    )
    expect(Object.keys(datasetViews)).toContain(url.searchParams.get("view") ?? "")
  })

  test("input limits match the code and the prefill is only the owned fixture", () => {
    const placements = input.properties.placements
    expect(placements.minItems).toBe(1)
    expect(placements.maxItems).toBe(MAX_PLACEMENTS)
    expect(placements.prefill).toEqual([
      {
        publishedPageURL: "https://getlinkbunny.com/sandbox/chatgpt/reviewer-1/resources/",
        expectedDestinationURL: "https://getlinkbunny.com/sandbox/chatgpt/partner-1/",
      },
    ])
  })
})

describe("Store copy", () => {
  const storeReadme = read(".actor/README.md")

  test("has no links off Apify and names the checker host only as plain text", () => {
    expect(storeReadme).not.toMatch(/\]\(|<a\s|https?:\/\/(?!getlinkbunny\.com\/sandbox\/)/i)
    expect(storeReadme).toContain("hosted checker I run at mcp.getlinkbunny.com")
    expect(storeReadme).not.toMatch(/paid|subscription|exchange run/i)
  })

  test("states the fee and usage distinction without free or score claims", () => {
    expect(storeReadme).toContain(
      "The Actor charges no developer fee. Each run uses Apify platform usage on your Apify account, like any pay-per-usage Actor.",
    )
    expect(storeReadme).not.toMatch(/\bfree\b|no api key|domain rating|\bDR\b|ranking score/i)
  })

  test("public copy avoids the banned phrases", () => {
    for (const text of [storeReadme, read("README.md")]) {
      for (const phrase of BANNED_PUBLIC_PHRASES) {
        expect(text.toLowerCase()).not.toContain(phrase.toLowerCase())
      }
    }
  })

  test("GitHub README is the Store copy plus the off-Apify links", () => {
    const githubReadme = read("README.md")
    expect(githubReadme.startsWith(storeReadme)).toBe(true)
    expect(githubReadme).toContain("## Same check elsewhere")
  })
})
