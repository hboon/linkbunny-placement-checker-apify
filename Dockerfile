FROM apify/actor-node:22

ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0

COPY --chown=myuser:myuser package.json pnpm-lock.yaml ./
RUN corepack pnpm install --prod --frozen-lockfile --ignore-scripts

COPY --chown=myuser:myuser . ./

CMD ["node", "src/main.mjs"]
