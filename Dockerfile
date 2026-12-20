# For tests and builds without installing anything: docker build -t web-core . && docker run --rm -v "$PWD/../docs:/docs:ro" web-core
FROM node:24-alpine
WORKDIR /app
RUN apk add --no-cache git
COPY package.json package-lock.json* ./
RUN npm install --ignore-scripts
COPY . .
CMD ["sh", "-c", "npm run typecheck && npm test && npm run build"]
