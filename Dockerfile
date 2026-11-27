FROM node:26-alpine

RUN apk add --no-cache git

WORKDIR /app
RUN git clone --depth 1 https://github.com/zKillboard/zhealthcheck.git .

USER node
CMD ["node", "app.js"]

HEALTHCHECK --interval=30s --timeout=5s \
  CMD pgrep -f "node app.js" >/dev/null || exit 1
