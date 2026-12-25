# Multi-stage build for Express.js Backend
FROM node:24-alpine AS base

# Install dependencies stage
FROM base AS deps
RUN apk add --no-cache libc6-compat
WORKDIR /app

# Copy package files
COPY package.json package-lock.json ./

# The in-memory MongoDB is a development tool with no Alpine build; skip its download
ENV MONGOMS_DISABLE_POSTINSTALL=1

# Install dependencies
RUN npm ci

# Development stage
FROM base AS dev
WORKDIR /app

# Install curl for healthcheck
RUN apk add --no-cache curl

# Copy dependencies from deps stage
COPY --from=deps /app/node_modules ./node_modules
COPY . .

# Expose port 5000
EXPOSE 5000

# Set environment to development
ENV NODE_ENV=development

# Enable nodemon for hot reload
CMD ["npm", "run", "dev"]

# Builder stage for production
FROM base AS builder
WORKDIR /app

ARG NODE_ENV=production
ENV NODE_ENV=${NODE_ENV}

# Copy dependencies
COPY --from=deps /app/node_modules ./node_modules
COPY . .

# Build TypeScript
RUN npm run build

# Production stage
FROM base AS runner
WORKDIR /app

ENV NODE_ENV=production

# Install curl for healthcheck
RUN apk add --no-cache curl

# Create non-root user
RUN addgroup --system --gid 1001 nodejs
RUN adduser --system --uid 1001 expressjs

# Copy built application or source files
COPY --from=builder /app/package.json ./
COPY --from=builder /app/node_modules ./node_modules

# Copy built files (dist folder created by TypeScript compilation)
COPY --from=builder /app/dist ./dist

# Create the writable directories, which are also volume mount points
RUN mkdir -p /app/logs /app/uploads /app/backups && chown -R expressjs:nodejs /app

# Switch to non-root user
USER expressjs

EXPOSE 5000

ENV PORT=5000

# Start the application (directly, so that it receives SIGTERM for a graceful shutdown)
CMD ["node", "dist/server.js"]
