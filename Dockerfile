# Runtime image for the hosted relay. dist/ is built on the Mac by
# deploy/deploy.sh before the sync, so this image needs no dev dependencies.
FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production PORT=8080 LOG_DIR=/app/logs
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY dist dist
COPY relay relay
COPY server server
RUN mkdir -p /app/logs && chown node:node /app/logs
USER node
EXPOSE 8080
CMD ["node", "server/serve.ts"]
