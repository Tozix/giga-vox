# Multi-stage production build for Giga-Vox Frontend.
# Artifacts are exposed at /app/dist for build-frontend.sh (docker cp <container>:/app/dist/. <output_dir>).
FROM node:24-alpine AS builder

WORKDIR /app

COPY package*.json ./
RUN npm ci

COPY . .
RUN npm run build

FROM alpine:3.21 AS artifacts

WORKDIR /app
COPY --from=builder /app/dist /app/dist
RUN chown -R nobody:nobody /app/dist

USER nobody
CMD ["true"]
