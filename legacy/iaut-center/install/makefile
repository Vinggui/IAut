BIN_DIR := $(GOPATH)/bin
GOMETALINTER := $(BIN_DIR)/golangci-lint


# $(GOCILINTER):
#     go get -u github.com/golangci/golangci-lint

# .PHONY: lint
# lint: $(GOCILINTER)
#     golangci-lint ./... --vendor

BINARY := iaut-center
VERSION ?= vlatest
PLATFORMS := windows linux
os = $(word 1, $@)

.PHONY: $(PLATFORMS)
$(PLATFORMS):
	# cd certificates && ./create-certificates.sh
    #mkdir -p release
    #GOOS=$(os) GOARCH=amd64 go build -o release/$(BINARY)-$(VERSION)-$(os)-amd64

.PHONY: release
release: windows linux


# This will install the necessary tools for development
.PHONY: install
install:
	@$(MAKE) --no-print-directory -f install-dep.mk all
	# @$(MAKE) --no-print-directory -f create-certs.mk all