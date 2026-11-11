FROM node:22.23.4-alpine

WORKDIR /app

# Install dependencies
COPY package*.json ./
RUN npm ci --only=production

# Copy source and build
COPY tsconfig.json ./
COPY src ./src
COPY public ./public

# Install dev dependencies for build, then build, then remove dev deps
RUN npm install && npm run build && npm prune --production

# Run
ENV NODE_ENV=production
CMD ["node", "dist/index.js"]
