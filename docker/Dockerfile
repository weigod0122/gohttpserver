# syntax=docker/dockerfile:1
FROM --platform=$BUILDPLATFORM golang:1.26.10-alpine AS builder
ARG GOPROXY=https://proxy.golang.org,direct
ENV GOPROXY=$GOPROXY
WORKDIR /src
COPY go.mod go.sum ./
RUN --mount=type=cache,target=/go/pkg/mod go mod download
COPY cmd ./cmd
COPY pkg ./pkg
ARG TARGETARCH
ARG VERSION=dev
ARG GITCOMMIT=unknown
ARG BUILDTIME=unknown
RUN --mount=type=cache,target=/go/pkg/mod --mount=type=cache,target=/root/.cache/go-build \
    CGO_ENABLED=0 GOOS=linux GOARCH=$TARGETARCH GOARM=7 go build -trimpath -mod=readonly \
    -ldflags "-s -w -X main.VERSION=$VERSION -X main.GITCOMMIT=$GITCOMMIT -X main.BUILDTIME=$BUILDTIME" \
    -o /out/gohttpserver ./cmd/gohttpserver

FROM alpine:3.23
WORKDIR /app
COPY --from=builder /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
COPY --from=builder /out/gohttpserver .
VOLUME /app/public
EXPOSE 8000
ENTRYPOINT ["/app/gohttpserver", "--root=/app/public"]
