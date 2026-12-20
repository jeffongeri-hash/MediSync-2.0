# Production image. Build stage compiles Next.js; the runtime stage runs as a non-root user.
FROM node:22-bookworm-slim AS deps
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@10.28.0 --activate
COPY package.json pnpm-lock.yaml prisma.config.ts ./
COPY prisma ./prisma
RUN pnpm install --frozen-lockfile

FROM deps AS build
COPY . .
RUN pnpm exec prisma generate && pnpm build

FROM node:22-bookworm-slim AS run
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@10.28.0 --activate \
  && useradd --system --uid 1001 --create-home medisync
COPY --from=build --chown=medisync:medisync /app /app
USER medisync
ENV NODE_ENV=production
EXPOSE 3000
CMD ["pnpm", "exec", "next", "start", "-H", "0.0.0.0", "-p", "3000"]
