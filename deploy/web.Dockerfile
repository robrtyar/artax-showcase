# Сборка одного из фронтов (мини-апп или админка).
# docker build --build-arg APP=miniapp -f deploy/web.Dockerfile .
FROM node:22-alpine AS build
ARG APP=miniapp
ARG VITE_API_URL=/
WORKDIR /app

COPY package.json package-lock.json* tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/${APP}/package.json apps/${APP}/
RUN npm ci --workspaces --include-workspace-root

COPY packages/shared packages/shared
COPY apps/${APP} apps/${APP}

ENV VITE_API_URL=${VITE_API_URL}
RUN npm run build -w @artax/${APP}

FROM nginx:1.27-alpine AS runtime
ARG APP=miniapp
COPY --from=build /app/apps/${APP}/dist /usr/share/nginx/html
COPY deploy/nginx-spa.conf /etc/nginx/conf.d/default.conf
EXPOSE 80
