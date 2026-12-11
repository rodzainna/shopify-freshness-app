FROM node:26-alpine
RUN apk add --no-cache openssl

EXPOSE 3000

WORKDIR /app

ENV NODE_ENV=production

COPY package.json package-lock.json* ./

RUN npm ci --omit=dev && npm cache clean --force

COPY . .

# The build bakes the app's host into the allowed action origins, so it must be set
ARG SHOPIFY_APP_URL
RUN test -n "$SHOPIFY_APP_URL" || { echo "Build with --build-arg SHOPIFY_APP_URL=https://<app host>" >&2; exit 1; }
RUN npm run build

CMD ["npm", "run", "docker-start"]
