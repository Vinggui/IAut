.Phony: all
all:
	openssl genrsa -out ../vault/ca.key 4096
	openssl req -new -x509 -key ../vault/ca.key -sha256 -subj "/C=US/ST=CA/O=Iaut" -days 365 -out ../vault/ca.cert
	openssl genrsa -out ../vault/vault.key 4096
	openssl req -new -key ../vault/vault.key -out ../vault/vault.csr -config certificate.conf
	openssl x509 -req -in ../vault/vault.csr -CA ../vault/ca.cert -CAkey ../vault/ca.key -CAcreateserial\
	 -out ../vault/vault.pem -days 365 -sha256 -extfile certificate.conf -extensions req_ext
