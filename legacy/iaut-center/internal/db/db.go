/*
Package db provides all database functions to store information into
the local database.*/
package db

import (
	"context"
	"errors"

	"github.com/Vinggui/iaut-center/internal/settings" // The CouchDB driver
	"github.com/Vinggui/iaut-center/internal/signals"
	"github.com/go-kivik/kivik/v4"
	log "github.com/sirupsen/logrus"
)

//Public variables

//DocChangeType Type os documents
type DocChangeType byte

//The possible values of Database names and other const
const (
	UsersDB         string = "_users"
	replicatorDB    string = "_replicator"
	globalChangesDB string = "_global_changes"
	CenterDB        string = "center"
	DriversDB       string = "drivers"
	AppointmentsDB  string = "appointments"
	UpdatesDB       string = "updates"
	DevicesDB       string = "devices"
	UserCommands    string = "user_commands"
	OutputDBPrefix  string = "outputs_"

	DeleteSignal       DocChangeType = 1
	CreateDocSignal    DocChangeType = 2
	UpdateDocSignal    DocChangeType = 3
	ReportOutputSignal DocChangeType = 4
	UserCommandSignal  DocChangeType = 5
)

//Private variables
var (
	client                   *kivik.Client
	databaseClients          map[string]*kivik.DB
	foreignDBUpdateChannel   chan *DocumentChange
	localUserCommandsChannel chan string
)

//Error types
var (
	ErrDatabaseName     = errors.New("Database name does not exist")
	ErrDbNotFound       = errors.New("Database could not opened")
	ErrCreatingDoc      = errors.New("Could not create document")
	ErrUpdateDoc        = errors.New("Could not updated document, invalid ID")
	ErrDocWOutInnerStct = errors.New("Document does not have local inner information")
)

//Start initiates the local database, in this case couchDB.
func Start() {
	// Connect to local db
	defer dbErrorHandler("connecting to couch")
	var dataSourceName string = "http://" + settings.DbAccount + "@" + settings.DbAddress + "/"

	var err error // client is a global variable, but err is not...
	client, err = kivik.New("couch", dataSourceName)
	if err != nil {
		log.Error(ErrDbNotFound)
		log.Fatal(err)
	}

	//Check the existence of mandatory databases
	log.Info("Verifying databases")
	databaseClients = make(map[string]*kivik.DB)

	//Try to initialize the three fundamental DBs
	createDB(UsersDB, defaultSecurity, nil)
	createDB(replicatorDB, defaultSecurity, nil)
	createDB(globalChangesDB, defaultSecurity, nil)

	createDB(CenterDB, ownerSecurity, readOnlyDesign)
	createDB(DriversDB, managerSecurity, readOnlyDesign)
	createDB(AppointmentsDB, defaultSecurity, readOnlyDesign)
	createDB(UpdatesDB, managerSecurity, readOnlyDesign)
	createDB(DevicesDB, defaultSecurity, readOnlyDesign)
	createDB(UserCommands, defaultSecurity, userCommandsDesign)

	// If _users needed to be created, then we need to change its permission
	// as soon as the first users registers itself.
	go verifyOwnerUsers()

	// Watcher routine for user commands interface
	go userCommandWatcher()

	log.Info("Local database started")
}

/*GetForeignDBChannel allows the FDB module to get changes happening in this Db.
 */
func GetForeignDBChannel() <-chan *DocumentChange {
	if foreignDBUpdateChannel != nil {
		close(foreignDBUpdateChannel)
	}
	foreignDBUpdateChannel = make(chan *DocumentChange)
	return foreignDBUpdateChannel
}

/*GetUserCommandsChanges provides a signal when the local db has changes.
 */
func GetUserCommandsChanges() <-chan string {
	if localUserCommandsChannel != nil {
		close(localUserCommandsChannel)
	}
	localUserCommandsChannel = make(chan string)
	return localUserCommandsChannel
}

/*
GetDoc return the requested document or an error when getting it
*/
func GetDoc(database string, docPath string, vessel interface{}) error {
	//Retrieve database pointer or update it
	clientDB := retrieveDatabase(database)
	if clientDB == nil {
		return ErrDatabaseName
	}

	// Define a cancellation after _s in the context
	localCtx, cancel := context.WithTimeout(signals.GetContext(), localDBTimeout)
	defer cancel()

	row := clientDB.Get(localCtx, docPath)
	if row.Err != nil {
		return row.Err
	}

	err := row.ScanDoc(vessel)
	if err != nil {
		log.Fatal(err)
	}
	return nil
}

/*
GetAllDocs retrieves all the coumentos of the local database.
*/
func GetAllDocs(database string, save func(DocList)) {
	// Define a cancellation after _s in the context
	localCtx, cancel := context.WithTimeout(signals.GetContext(), localDBTimeout)
	defer cancel()

	defer dbErrorHandler("fetching " + database)
	localDB := client.DB(localCtx, database)

	//Try to get the doc
	allDocs, err := localDB.AllDocs(localCtx,
		kivik.Options{"include_docs": true})
	if err != nil {
		panic(err)
	}
	defer allDocs.Close()

	save(allDocs)

	if allDocs.Err() != nil {
		log.Fatal(allDocs.Err())
	}
}

/*
SetDoc insert the requested document or an error when setting it
*/
func SetDoc(database string, docID string, vessel interface{}) error {
	isGenericVessel := false

	//Retrieve database pointer or update it
	clientDB := retrieveDatabase(database)
	if clientDB == nil {
		return ErrDatabaseName
	}

	// Define a cancellation after _s in the context
	localCtx, cancel := context.WithTimeout(signals.GetContext(), localDBTimeout)
	defer cancel()

	// Get its doc local struct
	docLocalInfo, err := retrieveDBInfo(vessel)
	if err != nil {
		isGenericVessel = true
	}

	docRev, err := clientDB.Put(localCtx, docID, vessel)
	if err != nil {
		return err
	}

	if !isGenericVessel {
		docLocalInfo.LocalID = docID
		docLocalInfo.Rev = docRev
	}

	//non-block channel send
	sendChangeSignal(database, docID, UpdateDocSignal, vessel)
	return nil
}

/*
UpdateDoc insert the requested document or an error when setting it
*/
func UpdateDoc(database string, vessel interface{}) error {
	docLocalInfo, err := retrieveDBInfo(vessel)
	if err != nil {
		return err
	}

	if docLocalInfo.LocalID == "" {
		return ErrUpdateDoc
	}
	return SetDoc(database, docLocalInfo.LocalID, vessel)
}

/*Find is used to query doc into the database. The save functions is used to
read the results
*/
func Find(database string, query interface{}, save func(DocList)) {
	// Define a cancellation after _s in the context
	localCtx, cancel := context.WithTimeout(signals.GetContext(), localDBTimeout)
	defer cancel()

	defer dbErrorHandler("finding " + database)
	localDB := client.DB(localCtx, database)

	//Try to get the doc
	foundDocs, err := localDB.Find(localCtx, query,
		kivik.Options{"include_docs": true})
	if err != nil {
		panic(err)
	}
	defer foundDocs.Close()

	save(foundDocs)

	if foundDocs.Err() != nil {
		log.Fatal(foundDocs.Err())
	}
}

/*
FindDelete deletes every document found with the given query
*/
func FindDelete(database string, query interface{}) error {
	var err error
	Find(database, query, func(docs DocList) {
		for docs.Next() {
			doc := &LocalDBFields{}
			if err = docs.ScanDoc(doc); err != nil {
				log.Fatal(err)
			}
			if err = DeleteDoc(database, doc); err != nil {
				break
			}
		}
	})
	return err
}

/*
CreateDoc insert the requested document or returns an error when setting it
*/
func CreateDoc(database string, vessel interface{}) (string, error) {
	//Retrieve database pointer or update it
	clientDB := retrieveDatabase(database)
	if clientDB == nil {
		return "", ErrDatabaseName
	}

	docID, err := createDoc(clientDB, vessel)
	if err != nil {
		return "", err
	}

	//non-block channel send
	sendChangeSignal(database, docID, CreateDocSignal, vessel)

	return docID, nil
}

/*
ReportOutput insert the output in its correct database
*/
func ReportOutput(deviceID string, vessel interface{}) (string, error) {
	//Retrieve database pointer or update it
	clientDB := retrieveDatabase(OutputDBPrefix + deviceID)
	if clientDB == nil {
		return "", ErrDatabaseName
	}

	docID, err := createDoc(clientDB, vessel)
	if err != nil {
		return "", err
	}

	//non-block channel send
	sendChangeSignal(deviceID, docID, ReportOutputSignal, vessel)
	return docID, nil
}

/*
DeleteDoc deletes the requested document and returns possible errors
*/
func DeleteDoc(database string, vessel interface{}) error {
	//Retrieve database pointer or update it
	clientDB := retrieveDatabase(database)
	if clientDB == nil {
		return ErrDatabaseName
	}

	// Define a cancellation after _s in the context
	localCtx, cancel := context.WithTimeout(signals.GetContext(), localDBTimeout)
	defer cancel()

	// Get its doc local struct
	docLocalInfo, err := retrieveDBInfo(vessel)
	if err != nil {
		return err
	}

	docRev, err := clientDB.Delete(localCtx, docLocalInfo.LocalID, docLocalInfo.Rev)
	if err != nil {
		return err
	}

	docLocalInfo.Rev = docRev

	//non-block channel send
	sendChangeSignal(database, docLocalInfo.LocalID, DeleteSignal, vessel)
	return nil
}

/*CreateQueryObj create a query object to be used in the Find functions
 */
func CreateQueryObj(selector interface{}, fields []string) interface{} {
	query := Query{}

	query.Fields = append(query.Fields, fields...)
	query.Selector = selector

	return query
}

/*CompareDocs return true if docs of any type use in the system are equal
 */
func CompareDocs(doc1 interface{}, doc2 interface{}) bool {
	var map1, map2 map[string]interface{}
	var id1, id2, rev1, rev2 string
	var ok bool

	//Tranform into maps
	info1, err := retrieveDBInfo(doc1)
	if err != nil {
		map1, ok = doc1.(map[string]interface{})
		if !ok {
			panic("Document 1 comparison failed. Not a struct nor a map")
		}
		id1, ok = (map1["_id"]).(string)
		if !ok {
			panic("Document 1 comparison failed. No ID")
		}
		rev1, ok = (map1["_rev"]).(string)
		if !ok {
			panic("Document 1 comparison failed. No Rev")
		}
	} else {
		id1 = info1.LocalID
		rev1 = info1.Rev
	}
	info2, err := retrieveDBInfo(doc2)
	if err != nil {
		map2, ok = doc2.(map[string]interface{})
		if !ok {
			panic("Document 2 comparison failed. Not a struct nor a map")
		}
		id2, ok = (map2["_id"]).(string)
		if !ok {
			panic("Document 2 comparison failed. No ID")
		}
		rev2, ok = (map2["_rev"]).(string)
		if !ok {
			panic("Document 1 comparison failed. No Rev")
		}
	} else {
		id2 = info2.LocalID
		rev2 = info2.Rev
	}

	//Compare
	if id1 != id2 {
		return false
	}
	return rev1 == rev2
}

/*destroyDB destroys the database and return its security plan for further recovery.
 */
func destroyDB(database string) *kivik.Security {
	//Retrieve database pointer or update it
	clientDB := retrieveDatabase(database)
	if clientDB == nil {
		return nil
	}

	prevSecurity, err := clientDB.Security(signals.GetContext())
	if err != nil {
		panic(err)
	}

	// Define a cancellation after _s in the context
	localCtx, cancel := context.WithTimeout(signals.GetContext(), localDBTimeout)
	defer cancel()

	err = client.DestroyDB(localCtx, database)
	if err != nil {
		panic(err)
	}
	return prevSecurity
}

/*FormatDB recreate a database
 */
func FormatDB(database string) {
	if database == UserCommands {
		panic("Cannot format users commands")
	}
	security := destroyDB(database)
	createDB(database, security, readOnlyDesign)
}

/*Exists recreate a database
 */
func Exists(database string) bool {
	//Retrieve database pointer or update it
	if nil == retrieveDatabase(database) {
		return false
	}
	return true
}
