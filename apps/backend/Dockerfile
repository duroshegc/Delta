FROM oven/bun:1
WORKDIR /app
ENV APP_ENV=production
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production
COPY . .
EXPOSE 3000
CMD ["bun", "src/index.ts"]
