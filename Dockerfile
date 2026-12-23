# Try FalseGreen without keys: docker compose run --rm try-it
FROM node:22-bookworm-slim

# Day.js at the head of our draft PR #1, which adds the test for case duration-151.
WORKDIR /demo
ADD --chown=node:node https://github.com/vinayaksonthalia/dayjs.git#6c2abfbdef201702feb30186346e9c8d957c3a3f dayjs
RUN npm install --ignore-scripts --no-audit --no-fund --no-package-lock \
    jest@22.4.4 babel-jest@22.4.4 babel-core@7.0.0-bridge.0 @babel/core@7.29.21 @babel/preset-env@7.29.20 mockdate@2.0.5

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
COPY scripts scripts
COPY --chown=node:node runs runs
# The recovery demo refuses a run folder that other users can write to.
RUN chmod -R go-w runs

USER node
CMD ["node", "scripts/try-it.mjs", "/demo/dayjs", "/demo/node_modules/jest/bin/jest.js"]
