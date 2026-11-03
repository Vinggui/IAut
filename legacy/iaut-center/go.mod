module github.com/Vinggui/iaut-center

go 1.14

replace github.com/Vinggui/gofirebase/authentication => /home/vini/temp-projects/gofirebase/authentication

replace github.com/Vinggui/gofirebase/functions => /home/vini/temp-projects/gofirebase/functions

replace github.com/Vinggui/gofirebase/firestore => /home/vini/temp-projects/gofirebase/firestore

replace github.com/Vinggui/gofirebase/internal/auxs => /home/vini/temp-projects/gofirebase/internal/auxs

require (
	cloud.google.com/go/firestore v1.2.0
	github.com/Vinggui/agenda v1.2.1
	github.com/Vinggui/gofirebase/authentication v0.0.0-00010101000000-000000000000
	github.com/Vinggui/gofirebase/firestore v0.0.0-00010101000000-000000000000
	github.com/Vinggui/gofirebase/functions v0.0.0-00010101000000-000000000000
	github.com/dustin/go-humanize v1.0.0
	github.com/flimzy/kivik v2.0.0+incompatible
	github.com/go-kivik/couchdb v2.0.0+incompatible
	github.com/go-kivik/couchdb/v4 v4.0.0-20200329135745-98dc776727c9
	github.com/go-kivik/kivik v2.0.0+incompatible
	github.com/go-kivik/kivik/v4 v4.0.0-20200409143008-7e6851ef4412
	github.com/golang/protobuf v1.4.2
	github.com/google/martian v2.1.0+incompatible
	github.com/imdario/mergo v0.3.9 // indirect
	github.com/konsorten/go-windows-terminal-sequences v1.0.2 // indirect
	github.com/mitchellh/mapstructure v1.3.0
	github.com/pkg/errors v0.9.1 // indirect
	github.com/robfig/cron/v3 v3.0.0 // indirect
	github.com/rogpeppe/godef v1.1.2 // indirect
	github.com/sirupsen/logrus v1.5.0
	github.com/stretchr/objx v0.1.1 // indirect
	golang.org/x/net v0.0.0-20200519113804-d87ec0cfa476 // indirect
	golang.org/x/sys v0.0.0-20200519105757-fe76b779f299 // indirect
	golang.org/x/xerrors v0.0.0-20191204190536-9bdfabe68543 // indirect
	google.golang.org/api v0.22.0
	google.golang.org/genproto v0.0.0-20200519141106-08726f379972 // indirect
	google.golang.org/grpc v1.29.1
	google.golang.org/protobuf v1.23.0
)
