# glibc, а не alpine: нативні модулі LiveKit (rtc-node) збирають під неї
FROM node:24-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/* \
  && corepack enable && corepack prepare pnpm@12.4.1 --activate
WORKDIR /repo
COPY pnpm-workspace.yaml package.json pnpm-lock.yaml tsconfig.base.json ./
COPY apps/assistant/package.json apps/assistant/
COPY packages/shared/package.json packages/shared/
RUN pnpm install --frozen-lockfile --prod --ignore-scripts --filter "@deye/assistant..."
COPY packages/shared ./packages/shared
COPY apps/assistant ./apps/assistant
WORKDIR /repo/apps/assistant
USER node
CMD ["node", "--experimental-strip-types", "src/agent.ts", "start"]
