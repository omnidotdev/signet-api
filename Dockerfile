FROM oven/bun:1.4.5@sha256:3aa040e5445efa09d75bb428a64ba50db13e2b3ac9b6b0c7f145615f62b2ee18

# LibreOffice (headless) converts uploaded DOCX documents to PDF before signing.
# The Writer component alone is far smaller than the full suite, and the
# Liberation fonts give the conversion metric-compatible typography so a
# converted document keeps its layout. Installed before the app is copied so the
# layer is cached across code changes.
RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    libreoffice-writer \
    fonts-liberation \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production

COPY . .

ENV NODE_ENV=production
EXPOSE 3000

CMD ["bun", "run", "src/server.ts"]
