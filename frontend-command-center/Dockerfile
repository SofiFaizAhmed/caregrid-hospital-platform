# Stage 1: Build static Vite bundle
FROM node:22-alpine AS builder

WORKDIR /app

# Build-time configuration baked into the static JS bundle by Vite.
ARG VITE_API_BASE_URL=http://localhost:8000
ARG VITE_IDLE_TIMEOUT_MS=300000
ARG VITE_IDLE_WARNING_MS=60000
ENV VITE_API_BASE_URL=$VITE_API_BASE_URL \
    VITE_IDLE_TIMEOUT_MS=$VITE_IDLE_TIMEOUT_MS \
    VITE_IDLE_WARNING_MS=$VITE_IDLE_WARNING_MS

COPY package.json package-lock.json ./
RUN npm ci

COPY . .
RUN npm run build

# Stage 2: Serve static files via minimal Nginx image
FROM nginx:1.27-alpine

COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=builder /app/dist /usr/share/nginx/html

EXPOSE 80
