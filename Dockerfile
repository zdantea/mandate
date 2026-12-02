# Mandate web dashboard — static build served by nginx.
# Build:  docker build -t mandate-web .
# Run:    docker run -p 8080:80 mandate-web
# The deployed contract addresses are baked in at build time:
#   docker build --build-arg VITE_VAULT_ADDRESS=0x… --build-arg VITE_CHECKOUT_ADDRESS=0x… \
#                --build-arg VITE_DEPLOY_BLOCK=123 --build-arg VITE_DEMO_OWNER=0x… -t mandate-web .
FROM node:22-alpine AS build
WORKDIR /app
RUN corepack enable
COPY web/package.json web/pnpm-lock.yaml* ./
RUN pnpm install --frozen-lockfile || pnpm install
COPY web/ ./
ARG VITE_VAULT_ADDRESS
ARG VITE_CHECKOUT_ADDRESS
ARG VITE_DEPLOY_BLOCK
ARG VITE_DEMO_OWNER
ENV VITE_VAULT_ADDRESS=$VITE_VAULT_ADDRESS \
    VITE_CHECKOUT_ADDRESS=$VITE_CHECKOUT_ADDRESS \
    VITE_DEPLOY_BLOCK=$VITE_DEPLOY_BLOCK \
    VITE_DEMO_OWNER=$VITE_DEMO_OWNER
RUN pnpm build

FROM nginx:alpine
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 80
