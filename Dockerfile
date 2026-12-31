FROM node:22.22.3-bookworm-slim@sha256:e21fc383b50d5347dc7a9f1cae45b8f4e2f0d39f7ade28e4eef7d2934522b752 AS web
WORKDIR /src/web
COPY web/package.json web/package-lock.json ./
RUN npm ci --force
COPY web/ ./
RUN npm run test:i18n && npx ng build --configuration production

FROM golang:1.27.5-bookworm@sha256:d545147393d9f53226bb60624f0f53a6173493c9d3eb456ec800e15b9152036e AS kernel
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY api/ api/
COPY cmd/ cmd/
COPY internal/ internal/
COPY pkg/ pkg/
COPY drivers/ drivers/
RUN CGO_ENABLED=0 go build -trimpath -o /out/iaut ./cmd/iaut \
    && CGO_ENABLED=0 go build -trimpath -o /out/dummy ./drivers/dummy \
    && CGO_ENABLED=0 go build -trimpath -o /out/systeminfo ./drivers/systeminfo \
    && CGO_ENABLED=0 go build -trimpath -o /out/mqtt ./drivers/mqtt

FROM debian:bookworm-slim@sha256:734a72b3d6142a71993b4bc580ca01d8ca687f77a2c422d96a961d3376b179bc AS iaut
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl tini ffmpeg \
    && rm -rf /var/lib/apt/lists/* \
    && mkdir -p /var/lib/iaut && chown 10001:10001 /var/lib/iaut
WORKDIR /opt/iaut
COPY --from=kernel /out/iaut /out/dummy /out/systeminfo /out/mqtt /usr/local/bin/
COPY --from=web /src/web/dist/local-frontend/browser/ /opt/iaut/web/
USER 10001:10001
EXPOSE 8080
ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/iaut"]
CMD ["-config", "/etc/iaut/iaut.json"]
# The commit this was built from, so that the updater can tell whether a release is newer.
ARG IAUT_REVISION=""
LABEL org.opencontainers.image.revision=$IAUT_REVISION

FROM iaut AS iaut-cloudflared
COPY --from=cloudflare/cloudflared:2026.12.2@sha256:1984c699f48667554b8249e4f4953bf3d217ec20a9f6974a3770fb79712087e4 /usr/local/bin/cloudflared /usr/local/bin/cloudflared
ARG IAUT_REVISION=""
LABEL org.opencontainers.image.revision=$IAUT_REVISION

FROM iaut AS iaut-default
