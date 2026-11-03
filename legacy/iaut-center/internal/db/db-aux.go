package db

import (
	"context"
	"math/rand"
	"strings"
	"time"

	"github.com/Vinggui/iaut-center/internal/settings"
	"github.com/Vinggui/iaut-center/internal/signals"
	_ "github.com/go-kivik/couchdb/v4" // The CouchDB driver
	"github.com/go-kivik/kivik/v4"
	"github.com/mitchellh/mapstructure"
	log "github.com/sirupsen/logrus"
)

func dbErrorHandler(str string) {
	if err := recover(); err != nil {
		log.Error(err)
		log.Fatal("Failed " + str)
	}
}

//DocList wraps functions for the database in use
type DocList interface {
	Next() bool
	ScanDoc(dest interface{}) error
	ScanKey(dest interface{}) error
	TotalRows() int64
}

//DocVessel wraps the document struct to extract its inner information
type DocVessel interface {
	GetLocalParams() *LocalDBFields
}

func retrieveDBInfo(vessel interface{}) (*LocalDBFields, error) {
	infoRetriever, ok := vessel.(DocVessel)
	if !ok {
		//Try to field the map with information
		info := &LocalDBFields{}
		err := mapstructure.Decode(vessel, info)
		if err != nil {
			return nil, ErrDocWOutInnerStct
		}

		if info.LocalID == "" || info.Rev == "" {
			return nil, ErrDocWOutInnerStct
		}
		return info, nil
	}
	return infoRetriever.GetLocalParams(), nil
}

/*
CreateRandomStringToken provides a fast method to generate our local Serial number.
*/
func CreateRandomStringToken(n int) string {
	var src = rand.NewSource(time.Now().UnixNano())
	sb := strings.Builder{}
	sb.Grow(n)
	// A src.Int63() generates 63 random bits, enough for letterIdxMax characters!
	for i, cache, remain := n-1, src.Int63(), letterIdxMax; i >= 0; {
		if remain == 0 {
			cache, remain = src.Int63(), letterIdxMax
		}
		if idx := int(cache & letterIdxMask); idx < len(letterBytes) {
			sb.WriteByte(letterBytes[idx])
			i--
		}
		cache >>= letterIdxBits
		remain--
	}

	return sb.String()
}

func retrieveDatabase(name string) *kivik.DB {
	clientDB, ok := databaseClients[name]
	if ok {
		return clientDB
	}
	//Try to access it in couch

	// Define a cancellation after _s in the context
	localCtx, cancel := context.WithTimeout(signals.GetContext(), localDBTimeout)
	defer cancel()

	db := client.DB(localCtx, name)
	if db == nil {
		return nil
	}

	databaseClients[name] = db
	return db
}

func createDoc(db *kivik.DB, vessel interface{}) (string, error) {
	// Define a cancellation after _s in the context
	localCtx, cancel := context.WithTimeout(signals.GetContext(), localDBTimeout)
	defer cancel()

	// Get its doc local struct
	isGenericVessel := false
	docLocalInfo, err := retrieveDBInfo(vessel)
	if err != nil {
		isGenericVessel = true
	}

	docID, docRev, err := db.CreateDoc(localCtx, vessel)

	if !isGenericVessel {
		docLocalInfo.LocalID = docID
		docLocalInfo.Rev = docRev
	}
	return docID, err
}

/*createDB creates a local database with given name and returns true if the
database needed to be crated or false if it did already exist. Panics for erros.
*/
func createDB(name string, sec *kivik.Security, designFunc *DesignDoc) bool {
	dbWasCreated := false

	// Define a cancellation after _s in the context
	localCtx, cancel := context.WithTimeout(signals.GetContext(), localDBTimeout)
	defer cancel()

	if ok, _ := client.DBExists(localCtx, name); !ok {
		// if name == UsersDB {
		// 	//This database have to be created before this call
		// 	log.Fatal(err)
		// }
		err := client.CreateDB(localCtx, name)
		if err != nil {
			log.Fatal(err)
		}
		// log.Info("database " + name + " created.")
		dbWasCreated = true
	}

	//save the client
	clientDB := client.DB(localCtx, name)
	databaseClients[name] = clientDB

	// Does this new DB needs security?
	if sec != nil {
		clientDB.SetSecurity(localCtx, sec)
	} else {
		clientDB.SetSecurity(localCtx, defaultSecurity)
	}

	if designFunc != nil {
		SetDoc(name, "_design/access", designFunc)
	}
	return dbWasCreated
}

func sendChangeSignal(database, docID string, changeType DocChangeType, vessel interface{}) {
	if !settings.UsingForeignDb {
		return
	}

	//non-block channel send
	thisUpdate := &DocumentChange{
		Collection: database,
		ID:         docID,
		ChangeType: changeType,
		Document:   vessel,
	}

	select {
	case foreignDBUpdateChannel <- thisUpdate:
		// log.Debug("Message sent to driver")
	default:
		log.Warn("Local database change was ignored")
	}
}
