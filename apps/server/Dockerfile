FROM node:26-alpine
WORKDIR /app

COPY package.json tsconfig.base.json ./
COPY packages/protocol ./packages/protocol
COPY packages/mcp-server ./packages/mcp-server
COPY apps/server ./apps/server

ENV HOST=0.0.0.0
ENV PORT=4310
ENV ROSSY_DB_PATH=/data/rossy.sqlite
VOLUME ["/data"]
EXPOSE 4310

CMD ["node", "apps/server/src/index.ts"]
