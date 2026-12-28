FROM node:22-alpine
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund
COPY server.mjs ./
RUN mkdir /data && chown node:node /data
USER node
ENV DATA_DIR=/data PORT=8790
EXPOSE 8790
CMD ["node", "server.mjs"]
