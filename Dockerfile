# For tests and builds without installing anything: docker build -t web-core . && docker run --rm -v "$PWD/../docs:/docs:ro" web-core
FROM node:24-alpine
WORKDIR /app
RUN apk add --no-cache git
# The sources come first: installing runs the build (prepare), and fetching the design system builds that too.
COPY . .
RUN npm install
CMD ["sh", "-c", "npm run typecheck && npm test && npm run build"]
