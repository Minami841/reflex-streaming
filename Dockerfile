FROM node:24-alpine

WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund
COPY server.mjs ./
COPY public ./public

ENV NODE_ENV=production
EXPOSE 4173
CMD ["node", "server.mjs"]
