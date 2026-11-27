FROM node:26-alpine

WORKDIR /app
COPY --chown=node:node package.json app.js ./
COPY --chown=node:node lib ./lib

USER node
CMD ["node", "app.js"]
