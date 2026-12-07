# Kliva: one container serves the landing page (website/) and the licensing app (app/).
FROM node:22-slim
ENV NODE_ENV=production PORT=8080 DATA_DIR=/data
WORKDIR /srv/app
COPY app/package.json app/package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY app/ ./
COPY website/ /srv/website/
COPY grok-search/catalog.json /srv/grok-search/catalog.json
RUN mkdir -p /data
EXPOSE 8080
CMD ["node", "--no-warnings", "server.mjs"]
