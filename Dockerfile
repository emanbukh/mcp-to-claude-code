FROM node:22-alpine

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --production=false

COPY tsconfig.json ./
COPY src/ ./src/
RUN npm run build

# Remove dev dependencies after build
RUN npm prune --production

EXPOSE 3000

ENV MCP_PORT=3000
ENV RUNTIME_DIR=/app/runtime
ENV NODE_ENV=production
ENV BIND_HOST=0.0.0.0

VOLUME /app/runtime

CMD ["node", "dist/index.js"]
