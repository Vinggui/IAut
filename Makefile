GO ?= go

.PHONY: all build proto lint test legacy-note
all: build

build:
	$(GO) build -o bin/iaut ./cmd/iaut
	$(GO) build -o bin/dummy ./drivers/dummy
	$(GO) build -o bin/systeminfo ./drivers/systeminfo
	$(GO) build -o bin/mqtt ./drivers/mqtt
	$(GO) build -o bin/iaut-driver-check ./cmd/iaut-driver-check

# Regenerate gRPC code (needs buf, protoc-gen-go, protoc-gen-go-grpc on PATH)
proto:
	buf lint
	buf generate

lint:
	$(GO) vet ./cmd/... ./internal/... ./pkg/... ./drivers/...
	buf lint

test:
	$(GO) test -race -cover ./cmd/... ./internal/... ./pkg/... ./drivers/...

# Cross builds: Raspberry Pi (arm64) and Linux/WSL (amd64)
dist:
	GOOS=linux GOARCH=arm64 CGO_ENABLED=0 $(GO) build -o dist/iaut-linux-arm64 ./cmd/iaut
	GOOS=linux GOARCH=amd64 CGO_ENABLED=0 $(GO) build -o dist/iaut-linux-amd64 ./cmd/iaut
