# One image for the web app AND the background workers (different CMD). Build: docker build -t aether .
FROM node:22-slim AS base
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1

FROM base AS deps
COPY package.json package-lock.json ./
COPY prisma ./prisma
COPY prisma.config.ts ./
RUN npm ci

FROM deps AS build
COPY . .
# Next.js loads every route module while building, so it needs *syntactically valid* settings. These throwaway values exist only
# inside this build stage and are NOT part of the final runtime configuration (supply the real ones at runtime).
ARG BUILD_DATABASE_URL=postgresql://build:build@localhost:5432/build
RUN DATABASE_URL="$BUILD_DATABASE_URL" \
    SESSION_SECRET="build-only-session-secret-0123456789abcdef0123456789" \
    ENCRYPTION_KEY="MDEyMzQ1Njc4OTAxMjM0NTY3ODkwMTIzNDU2Nzg5MDE=" \
    npm run build

FROM base AS runtime
ENV NODE_ENV=production
COPY --from=build --chown=node:node /app /app
# Workers run TypeScript through tsx, so dev dependencies stay in the image on purpose.
USER node
EXPOSE 3000
# Web: npm start      Workers: bash scripts/start-workers.sh      Migrations: npx prisma migrate deploy
CMD ["npm", "start"]
