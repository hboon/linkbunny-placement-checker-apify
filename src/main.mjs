// @ts-check
import { setTimeout as sleep } from "node:timers/promises"
import { Actor, log } from "apify"
import { runActor } from "./checker.mjs"

await Actor.main(async () => {
  await runActor({
    actor: Actor,
    fetchImpl: fetch,
    sleep: async (ms) => {
      await sleep(ms)
    },
    now: () => Date.now(),
    log: (message) => log.info(message),
  })
})
