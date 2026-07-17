# syntax=docker/dockerfile:1
FROM golang:1.26-alpine AS builder
ARG GOPROXY=https://goproxy.cn,direct
ENV GOPROXY=$GOPROXY
WORKDIR /src
COPY go.mod go.sum ./
RUN --mount=type=cache,target=/go/pkg/mod go mod download
COPY cmd ./cmd
COPY pkg ./pkg
RUN --mount=type=cache,target=/go/pkg/mod CGO_ENABLED=0 GOOS=linux go build \
    -ldflags '-s -w -X main.VERSION=docker' \
    -o /out/gohttpserver ./cmd/gohttpserver

FROM alpine:3.23
WORKDIR /app
RUN apk add --no-cache ca-certificates && mkdir -p /app/public
VOLUME /app/public
COPY --from=builder /out/gohttpserver .
EXPOSE 8000
ENTRYPOINT ["/app/gohttpserver", "--root=/app/public"]
CMD []
