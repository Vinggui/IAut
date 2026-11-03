$(info "Installing vault...")
ifeq ($(OS),Windows_NT)
	$(error "todo windows vault install")
else
	SYSTEM := linux
	MACHINE := $(shell uname -m)
	LAST_VAULT_VERSION := $(shell curl --silent https://www.vaultproject.io/downloads --stderr - |\
							grep -Eo 'Current Version:[^a]*a' |\
							grep -m 1 -Eo '[[:digit:]]+\.[[:digit:]]+\.[[:digit:]]+')
	
endif

ifeq ($(MACHINE),x86_64)
	PROC = amd64
endif
ifeq ($(MACHINE),i386)
	PROC = 386
endif
ifeq ($(MACHINE),armv6l)
	PROC = arm
endif
ifeq ($(MACHINE),armv7l)
	PROC = arm
endif
VAULT_ZIP_NAME = vault_$(LAST_VAULT_VERSION)_$(SYSTEM)_$(PROC).zip

.PHONY: vault
vault:
ifeq (,$(shell ls | grep "$(VAULT_ZIP_NAME)"))
	wget https://releases.hashicorp.com/vault/$(LAST_VAULT_VERSION)/$(VAULT_ZIP_NAME)
endif
ifeq (,$(shell ls | grep "^vault$$"))
	unzip $(VAULT_ZIP_NAME)
	rm $(VAULT_ZIP_NAME)
endif
	sudo mv vault /usr/bin