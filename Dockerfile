# The label finds the images left by earlier builds:
#   docker image prune --filter label=org.opencontainers.image.title=lorawan-analyzer
FROM node:22.23.4-alpine AS build
LABEL org.opencontainers.image.title=lorawan-analyzer
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
RUN npm run check && npm run build

FROM node:22.23.4-alpine
LABEL org.opencontainers.image.title=lorawan-analyzer
WORKDIR /app
ENV NODE_ENV=production
COPY package*.json ./
RUN npm ci --omit=dev
COPY --from=build /app/dist ./dist
COPY public ./public
CMD ["node", "dist/index.js"]
