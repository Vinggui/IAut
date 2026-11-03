$(info "Installing couchDB...")
COUCHDB_VERSION=2.3.1

ifeq ($(OS),Windows_NT)
	$(error "todo windows vault install")
else
	SYSTEM := linux
	MACHINE := $(shell uname -m)
	OS_NAME = $(shell cat /etc/os-release | sed -n 's/^ID=//p')
	VERSION := $(shell cat /etc/os-release | sed -n 's/^VERSION_ID=//p' | cut -d\" -f2)
	VERSION_CODENAME := $(shell cat /etc/os-release | sed -n 's/^VERSION_CODENAME=//p')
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

ifeq ($(OS_NAME),raspbian)
	ifeq ($(VERSION),9)
		DEP = apt-transport-https gnupg ca-certificates
	endif

	ifeq ($(VERSION),10)
		DEP = gnupg ca-certificates
	endif
endif

ifeq ($(OS_NAME),ubuntu)
	ifeq ($(VERSION),16.04)
		DEP = apt-transport-https gnupg ca-certificates
	endif

	ifeq ($(VERSION),18.04)
		DEP = gnupg ca-certificates
	endif

	ifeq ($(VERSION),20.04)
		DEP = gnupg ca-certificates
	endif
endif

# Auto generate password for the admin
COUCHDB_PASSWORD := $(shell date | md5sum | grep '^\S*' -o)

# NOT WORKING FOR RASPBERRY!!!
#INSTALL_CONFIG = "couchdb couchdb/mode select standalone\
couchdb couchdb/mode seen true\
couchdb couchdb/bindaddress string 127.0.0.1\
couchdb couchdb/bindaddress seen true\
couchdb couchdb/adminpass password ${COUCHDB_PASSWORD}\
couchdb couchdb/adminpass seen true\
couchdb couchdb/adminpass_again password ${COUCHDB_PASSWORD}\
couchdb couchdb/adminpass_again seen true"

.PHONY: couchDB
couchDB:
	mkdir temp
	@cd temp && wget http://packages.erlang-solutions.com/debian/erlang_solutions.asc
	@cd temp && sudo apt-key add erlang_solutions.asc
	sudo apt-get update
	sudo apt-get --no-install-recommends -y install build-essential pkg-config erlang libicu-dev libmozjs185-dev libcurl4-openssl-dev
	sudo useradd -d /home/couchdb couchdb
	sudo mkdir /home/couchdb
	sudo chown couchdb:couchdb /home/couchdb
	@cd temp && wget https://downloads.apache.org/couchdb/source/$(COUCHDB_VERSION)/apache-couchdb-$(COUCHDB_VERSION).tar.gz
	@tar zxvf apache-couchdb-$(COUCHDB_VERSION).tar.gz
	@cd temp/apache-couchdb-$(COUCHDB_VERSION) && ./configure
	@cd temp/apache-couchdb-$(COUCHDB_VERSION) && make release
	@cd temp/apache-couchdb-$(COUCHDB_VERSION)/rel/couchdb/ && sudo cp -Rp * /home/couchdb
	rm -R temp/
	sudo mkdir /var/log/couchdb/
	sudo chown couchdb:couchdb /var/log/couchdb
	sudo cp couchdb-files/linux-services /lib/systemd/system/couchdb.service
	sudo chmod 644 /lib/systemd/system/couchdb.service
	@echo "${COUCHDB_PASSWORD}" > pwd
	cd couchdb-files && cp pre_local.ini local.ini
	cd couchdb-files && echo "admin=$(COUCHDB_PASSWORD)" >> local.ini
	cd couchdb-files && cat append_local.ini >> local.ini
	cd couchdb-files && sudo cp local.ini /home/couchdb/etc/local.ini
	sudo chown -R couchdb:couchdb /home/couchdb
	sudo systemctl daemon-reload
	sudo systemctl enable couchdb.service


# DOES NOT WORK FOR RASPBERRY
couchDB3:
	#@echo "deb https://apache.bintray.com/couchdb-deb $(VERSION_CODENAME) main" | sudo tee /etc/apt/sources.list.d/couchdb.list
	#curl -L https://couchdb.apache.org/repo/bintray-pubkey.asc \ | sudo apt-key add -
	#sudo apt update
	#sudo echo ${INSTALL_CONFIG} | sudo debconf-set-selections
	#sudo DEBIAN_FRONTEND=noninteractive apt-get install couchdb -y && @echo "${COUCHDB_PASSWORD}" > pwd