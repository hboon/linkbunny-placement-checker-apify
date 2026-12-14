# Backlink Placement Checker

Check a backlink you already know about. Give the page that should link to you and the URL the link should point to. You get `found`, `not_found` or `indeterminate`, plus the link's anchor text, rel values and nofollow status.

Run it after a guest post, directory listing or link exchange goes live. Run it again later to see whether the link is still there.

## Try one check

Open **Input**, keep the prefilled example and select **Start**. The example checks a LinkBunny test page that links to its partner page with `rel="nofollow"`. In example runs on November 30, 2026, it returned `found` in 2–3 seconds.

Then replace the two URLs with your own page and destination. One run takes up to 10 placements.

## Input

- `placements`: 1 to 10 items. Each item has a `publishedPageURL`, the page that should contain the link, and an `expectedDestinationURL`, the URL the link should point to. Both must be public HTTPS URLs.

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

The Actor writes one dataset item per placement, in input order. Here is the item from an example run of the prefilled input, shortened:

```json
{
  "publishedPageURL": "https://getlinkbunny.com/sandbox/chatgpt/reviewer-1/resources/",
  "expectedDestinationURL": "https://getlinkbunny.com/sandbox/chatgpt/partner-1/",
  "outcome": "found",
  "httpStatus": 200,
  "result": {
    "source": { "httpStatus": 200, "redirects": [], "declaredCanonical": null },
    "matches": [
      {
        "href": "https://getlinkbunny.com/sandbox/chatgpt/partner-1/",
        "anchorText": "ChatGPT synthetic partner 1",
        "relTokens": ["nofollow"],
        "nofollow": true
      }
    ],
    "summary": {
      "message": "1 matching nofollow link was found, and the backlink URL responded successfully. Ready to verify or report."
    }
  }
}
```

- `outcome`: `found` when the page links to the expected URL, or to a redirect the checker saw for it. `not_found` when the checker read the page's HTML and saw no matching link. `indeterminate` when it couldn't read the whole page and saw no match. `not_checked` and `error` mean the check didn't run or didn't finish, and `error` says why.
- `anchorText`, `nofollow`, `pageHTTPStatus` and `summary`: the first matching link's anchor text and nofollow flag, the page's HTTP status and the summary message, copied out of `result` so the Overview table shows them.
- `httpStatus`: the checker service's response status. The page's own status is `result.source.httpStatus`.
- `result`: the checker's full response, with each matching link (`href`, resolved URL, anchor text, rel tokens and `nofollow`), the HTTP status, final URL and redirects of both URLs, the page's `declaredCanonical` and a `summary`.

A `found` result can have an empty `matches` list when the matching links are too large to return.

## Cost

The Actor charges no developer fee. Each run uses Apify platform usage on your Apify account, like any pay-per-usage Actor. It runs with 256 MB of memory. In example runs on November 30, 2026, a one-placement run took 2–3 seconds and the Console showed $0.000 (under $0.0005). Your usage depends on your plan and the pages you check. Checks are spaced at least 12 seconds apart, so a 10-placement run takes nearly two minutes or longer.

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
