# Backlink Placement Checker

Check whether a published page links to the URL it should. For each placement, give the page that should contain the link and the URL it should point to. The Actor reports whether the link is there, its anchor text, href, rel values and nofollow status, plus the page's HTTP status, redirects and declared canonical.

I use it after a guest post, directory listing or link exchange goes live, and again a few weeks later to see whether the link is still there.

## Input

- `placements`: 1 to 10 items. Each item has a `publishedPageURL` and an `expectedDestinationURL`. Both must be public HTTPS URLs.

```json
{
  "placements": [
    {
      "publishedPageURL": "https://getlinkbunny.com/sandbox/chatgpt/reviewer-1/resources/",
      "expectedDestinationURL": "https://getlinkbunny.com/sandbox/chatgpt/partner-1/"
    }
  ]
}
```

## Output

The Actor writes one dataset item per placement:

- `publishedPageURL` and `expectedDestinationURL`: the input pair
- `outcome`: `found`, `not_found`, `indeterminate`, `not_checked` or `error`
- `result`: the checker's full response when the check ran, with `matches` (anchor text, href, resolved URL, rel tokens and `nofollow` for each matching link), `source` and `destination` (HTTP status, final URL and redirects), the source's `declaredCanonical` and a `summary`
- `error`: the error code and message when the check couldn't run

The check compares links with the expected URL and with the redirects it observes for that URL. A `found` result can have an empty `matches` list when the matching links are too large to return.

## Cost

The Actor charges no developer fee. Each run uses Apify platform usage on your Apify account, like any pay-per-usage Actor. It runs with 256 MB of memory and spends most of its time waiting for each check.

## Limits

- It reads the HTML the server returns. Links added by JavaScript, or pages behind a bot challenge, can come back `indeterminate` or `not_found`.
- It checks placements you already know about. It doesn't discover unknown backlinks, and it says nothing about indexing or rankings.
- It checks one placement at a time, at least 12 seconds apart. The checker service allows 10 checks a minute across all its callers. When the service is busy, the Actor waits for the time the service asks for and retries the same placement up to two times. If the service stays busy, the Actor marks the remaining placements `not_checked` and finishes.

## Data

The Actor sends each pair of URLs to the hosted checker I run at mcp.getlinkbunny.com. The checker fetches the published page and the expected URL from its own server. Results stay in your run's dataset, under your Apify account's storage and sharing settings. Only send URLs meant to be public, and keep tokens and private details out of them.

## Same check elsewhere

- Web tool: https://getlinkbunny.com/tools/backlink-placement-checker?ref=apify
- Hosted MCP server, no sign-in: https://mcp.getlinkbunny.com/mcp
- HTTP API: https://getlinkbunny.com/docs/placement-checker.md
