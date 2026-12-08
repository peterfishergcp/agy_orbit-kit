FROM node:24-slim

WORKDIR /app

# Copy only runtime files (zero dev tests, zero local state, zero .env files)
COPY package.json ./
COPY src ./src
COPY public ./public

RUN mkdir -p /app/data && chown -R node:node /app

USER node

# Cloud Run expects container ingress on PORT (default 8080); Node defaults to 127.0.0.1 outside containers.
ENV NODE_ENV=production \
    BIND_HOST=0.0.0.0 \
    PORT=8080 \
    TELEMETRY_MODE=unconfigured

EXPOSE 8080

CMD ["node", "src/server.mjs"]
