FROM node:22-slim AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
# Next.js writes these into the pages, so a change needs a new build.
ARG NEXT_PUBLIC_API_URL
ARG NEXT_PUBLIC_REQUIRE_MFA=false
ENV NEXT_PUBLIC_API_URL=$NEXT_PUBLIC_API_URL \
    NEXT_PUBLIC_REQUIRE_MFA=$NEXT_PUBLIC_REQUIRE_MFA \
    NEXT_PUBLIC_USE_MOCKS=false
RUN test -n "$NEXT_PUBLIC_API_URL" && npm run build && npm prune --omit=dev

FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1
COPY --from=build --chown=node:node /app/package.json /app/next.config.mjs ./
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/.next ./.next
USER node
EXPOSE 3001
CMD ["node_modules/.bin/next", "start", "-p", "3001"]
