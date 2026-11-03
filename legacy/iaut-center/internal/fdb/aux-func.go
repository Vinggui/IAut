package fdb

import (
	"context"
	"time"

	"cloud.google.com/go/firestore"
	"github.com/Vinggui/iaut-center/internal/db"
	"github.com/Vinggui/iaut-center/internal/settings"
	"github.com/Vinggui/iaut-center/internal/signals"
	log "github.com/sirupsen/logrus"
	"google.golang.org/api/iterator"
)

/*
GetForeignDbConfig retrieves the configuration for a foreign database stored in
the local database.
*/
func getForeignDbConfig() *ForeignDbConfigs {
	//Try to get the foreign config doc
	foreignDbConfig := &ForeignDbConfigs{}
	err := db.GetDoc(db.CenterDB, "foreignDbConfig", foreignDbConfig)
	if err != nil {
		log.Warn("Foreign database synchronization is not active!")

		// Document does not exist. Let`s create it!
		foreignDbConfig.ID = "foreignDbConfig"
		foreignDbConfig.Serial = db.CreateRandomStringToken(serialNumberSize)
		foreignDbConfig.Token = ""
		foreignDbConfig.IsActive = false
		foreignDbConfig.LastSynch = time.Now()
		foreignDbConfig.SignRegistry("System")

		err = db.SetDoc(db.CenterDB, "foreignDbConfig", foreignDbConfig)
		if err != nil {
			log.Fatal(ErrCreatingDoc)
		}
		// foreignDbConfig.Rev = rev
		log.Info("New foreign database configuration created!")
	}
	return foreignDbConfig
}

/*
SaveForeignConfiguration stores back into database the information to access
the foreign database.
*/
func saveForeignConfiguration() error {
	//Try to set the foreign config doc
	foreignConfig.UpdateRegistry("System")
	err := db.SetDoc(db.CenterDB, "foreignDbConfig", foreignConfig)
	if err != nil {
		log.Fatal(ErrCreatingDoc)
	}
	// log.Debug("Foreign database configuration updated!")
	return nil
}

/*deleteCollection deletes a single collection in the Foreign database
 */
func deleteCollection(ctx context.Context, fireFStore *firestore.Client, docIter *firestore.DocumentIterator) {
	numDeleted := 0
	// Iterate through the documents, adding
	// a delete operation for each one to a
	// WriteBatch.
	batch := fireFStore.Batch()
	for {
		doc, err := docIter.Next()
		if err == iterator.Done {
			break
		}
		if err != nil {
			panic(err)
		}

		batch.Delete(doc.Ref)
		numDeleted++
	}

	// If there are no documents to delete,
	// the process is over.
	if numDeleted == 0 {
		// log.Debug("Drivers collection was empty")
		return
	}

	_, err := batch.Commit(ctx)
	if err != nil {
		panic(err)
	}
	// log.Debug("Drivers collection erased")
}

func disable() {
	//Press the disable button
	disableButton()

	foreignConfig.IsActive = false
	saveForeignConfiguration()
	settings.UsingForeignDb = false
	db.FormatDB(db.UpdatesDB)
}

func enable() {
	connectClient()

	go keepAuthHandler()
	//todo update foreign db with local db...

	if len(foreignConfig.Token) <= 0 {
		//We don't have a login token...
		err := RegisterSerial(foreignConfig.Serial)
		if err != nil {
			log.Error(err)
			return
		}

		//Save new credentials into local DB
		foreignConfig.Token = credential.LoginToken
	}
	settings.UsingForeignDb = true
	saveForeignConfiguration()

	var localCtx context.Context
	localCtx, disableButton = context.WithCancel(signals.GetContext())

	go commandsReceiverHandler(localCtx)
	go updatesHandler(localCtx)
	go storedUpdatesHandler(localCtx)
}
