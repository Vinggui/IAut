# Necessary executables
#EXECUTABLES = vault
EXECUTABLES = couchDB

.PHONY: all
all: aptTool $(EXECUTABLES)
	$(info "Dependecies installed...")

aptTool:
	$(info "Installing tools with apt get install")
	sudo apt-get update
	sudo apt-get dist-upgrade -y

$(EXECUTABLES):
	$(if $(shell which $@),\
			$(info "$@ already installed"),\
			@$(MAKE) --no-print-directory -f install-$@.mk $@\
			)