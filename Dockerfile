# Pocket: the Angular app embedded in the Go server (server/), one container for Railway.

FROM node:24-alpine AS web
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
# public/samples is excluded (.dockerignore): tabs on the deployed site come from the private
# library, so the samples list is empty.
RUN mkdir -p public/samples && npm run generate:samples && npm run build

FROM golang:1-alpine AS server
WORKDIR /src
COPY server/go.mod ./
RUN go mod download
COPY server/ ./
COPY --from=web /app/dist/pocket/browser ./web
RUN CGO_ENABLED=0 go test ./... && CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /pocket .

# Root, not :nonroot, because Railway volumes are owned by root.
FROM gcr.io/distroless/static-debian12
COPY --from=server /pocket /pocket
ENV DATA_DIR=/data
EXPOSE 8080
ENTRYPOINT ["/pocket"]
