package fdb

import (
	"context"
	"errors"
	"time"

	"cloud.google.com/go/firestore"
	"github.com/Vinggui/iaut-center/internal/db"
	"github.com/Vinggui/iaut-center/internal/signals"
	log "github.com/sirupsen/logrus"
	"google.golang.org/api/option"
)

//Error types
var (
	ErrInvalidCollection   = errors.New("collection does not exist or is invalid")
	ErrInvalidUpdateStruct = errors.New("invalid update struct to be executed")
)

func updateEnvironmentFields(ctx context.Context, fireFStore *firestore.Client) {
	path := "environments/" + credential.LoginToken

	envDoc := fireFStore.Doc(path)
	_, err := envDoc.Update(ctx, []firestore.Update{
		{Path: "todo", Value: "in progress"},
		{Path: "todo2", Value: []string{"test1", "test2", "test3"}},
		// {FieldPath: []string{".", "*", "/"}, Value: "odd"},
	})
	if err != nil {
		panic(err)
	}
}

func uploadOutputs(ctx context.Context, fireFStore *firestore.Client, devDoc *firestore.DocumentRef) {
	localOutputs := db.OutputDBPrefix + devDoc.ID
	// Search for this device local outputs
	if !db.Exists(localOutputs) {
		return
	}
	// Db exists...
	subCollection := devDoc.Collection(deviceOutputsCollection)

	db.GetAllDocs(localOutputs, func(docs db.DocList) {
		batch := fireFStore.Batch()
		batchSize := 0

		for docs.Next() {
			var doc interface{}
			var docID string
			if err := docs.ScanDoc(&doc); err != nil {
				log.Fatal(err)
			}
			docs.ScanKey(&docID)
			batch.Set(subCollection.Doc(docID), doc)
			batchSize++

			if batchSize >= maxBatchSize {
				_, err := batch.Commit(ctx)
				if err != nil {
					panic(err)
				}
				batch = fireFStore.Batch()
				batchSize = 0
			}
		}

		if batchSize > 0 {
			_, err := batch.Commit(ctx)
			if err != nil {
				panic(err)
			}
		}
	})
}

func uploadCollection(ctx context.Context, fireFStore *firestore.Client, lDB string) error {
	path := "environments/" + credential.LoginToken + "/" + lDB
	isDevice := false

	//Delete old collection
	collection := fireFStore.Collection(path)
	if collection != nil {
		deleteCollection(ctx, fireFStore, collection.Documents(ctx))
	}

	// Devices may have reported outputs, verify and upload it too
	if lDB == db.DevicesDB {
		isDevice = true
	}

	//Add new collections
	db.GetAllDocs(lDB, func(docs db.DocList) {
		batch := fireFStore.Batch()
		batchSize := 0
		for docs.Next() {
			var doc interface{}
			var docID string
			if err := docs.ScanDoc(&doc); err != nil {
				log.Fatal(err)
			}
			docs.ScanKey(&docID)
			devDoc := collection.Doc(docID)
			batch.Set(devDoc, doc)
			batchSize++

			if batchSize >= maxBatchSize {
				_, err := batch.Commit(ctx)
				if err != nil {
					panic(err)
					// return err
				}
				batch = fireFStore.Batch()
				batchSize = 0
			}

			if isDevice {
				uploadOutputs(ctx, fireFStore, devDoc)
			}
		}

		if batchSize > 0 {
			_, err := batch.Commit(ctx)
			if err != nil {
				panic(err)
				// return err
			}
		}
	})
	return nil
}

func downloadCollection(ctx context.Context, fireFStore *firestore.Client, lDB string) {
	//TODO Download output reports
	path := "environments/" + credential.LoginToken + "/" + lDB

	//Delete local collection
	db.FormatDB(lDB)

	collection := fireFStore.Collection(path)
	if collection == nil {
		return
	}

	docs, err := collection.Documents(ctx).GetAll()
	if err != nil {
		panic(err)
	}

	for _, doc := range docs {
		err = db.SetDoc(lDB, doc.Ref.ID, doc.Data())
		if err != nil {
			panic(err)
		}
	}
}

//synchFullDB synchronizes the local DB to the foreign
func synchCompleteToForeign(ctx context.Context, fireFStore *firestore.Client) {
	// Update the local environment paramters
	updateEnvironmentFields(ctx, fireFStore)
	uploadCollection(ctx, fireFStore, db.DriversDB)
	uploadCollection(ctx, fireFStore, db.DevicesDB)
	uploadCollection(ctx, fireFStore, db.AppointmentsDB)

	log.Info("Local database uploaded.")
}

func downloadCompleteFromForeign(ctx context.Context, fireFStore *firestore.Client) {
	downloadCollection(ctx, fireFStore, db.DriversDB)
	downloadCollection(ctx, fireFStore, db.DevicesDB)
	downloadCollection(ctx, fireFStore, db.AppointmentsDB)
	log.Warn("Database downloaded. Initiate system reboot.")
	signals.Reboot()
}

func compareDB(ctx context.Context, fireFStore *firestore.Client, lDB string) bool {
	path := "environments/" + credential.LoginToken + "/" + lDB
	var foreignDocs []*firestore.DocumentSnapshot
	var err error
	var result bool

	collection := fireFStore.Collection(path)
	if collection != nil {
		foreignDocs, err = collection.Documents(ctx).GetAll()
		if err != nil {
			panic(err)
		}
	}

	numDocsCompared := 0
	db.GetAllDocs(lDB, func(docs db.DocList) {
		for docs.Next() {
			if len(foreignDocs) == 0 {
				//Different sizes
				return
			}
			var doc interface{}
			if err := docs.ScanDoc(&doc); err != nil {
				log.Fatal(err)
			}

			found := false
			i := 0
			var fDocRef *firestore.DocumentSnapshot
			for i, fDocRef = range foreignDocs {
				fDoc := fDocRef.Data()
				if db.CompareDocs(doc, fDoc) {
					found = true
					break
				}
			}
			if found {
				// Remove the element at index i from the list
				foreignDocs = append(foreignDocs[:i], foreignDocs[i+1:]...)
			} else {
				return
			}
			numDocsCompared++
		}
		result = true
	})

	//Does foreignDB have more docs than the local?
	if len(foreignDocs) > 0 {
		log.Warnf("Foreign database has more documents in \"%s\"", lDB)
		return false
	}
	return result
}

//verifySynch checks is foreign DB is up to date with local, return false if not.
func verifySynch(ctx context.Context, fireFStore *firestore.Client) bool {
	//TODO verify reports?
	return true &&
		compareDB(ctx, fireFStore, db.AppointmentsDB) &&
		compareDB(ctx, fireFStore, db.DevicesDB) &&
		compareDB(ctx, fireFStore, db.DriversDB)
}

func createForeignDoc(ctx context.Context, fireFStore *firestore.Client,
	update *db.DocumentChange) error {

	//Create a document can also be a report, which redirects to another path
	var path string
	switch update.ChangeType {
	case db.CreateDocSignal:
		path = "environments/" + credential.LoginToken + "/" + update.Collection
	case db.ReportOutputSignal:
		path = "environments/" + credential.LoginToken + "/" + db.DevicesDB +
			"/" + update.Collection + "/" + deviceOutputsCollection
	}

	foreignDoc := fireFStore.Collection(path).Doc(update.ID)
	wr, err := foreignDoc.Create(ctx, update.Document)
	if err != nil {
		return err
	}

	foreignConfig.LastSynch = wr.UpdateTime
	return saveForeignConfiguration()
}

func setForeignDoc(ctx context.Context, fireFStore *firestore.Client,
	update *db.DocumentChange) error {
	path := "environments/" + credential.LoginToken + "/" + update.Collection

	foreignDoc := fireFStore.Collection(path).Doc(update.ID)
	wr, err := foreignDoc.Set(ctx, update.Document)
	if err != nil {
		return err
	}

	foreignConfig.LastSynch = wr.UpdateTime
	return saveForeignConfiguration()
}

func deleteForeignDoc(ctx context.Context, fireFStore *firestore.Client,
	update *db.DocumentChange) error {
	path := "environments/" + credential.LoginToken + "/" + update.Collection

	foreignDoc := fireFStore.Collection(path).Doc(update.ID)
	wr, err := foreignDoc.Delete(ctx)
	if err != nil {
		return err
	}

	foreignConfig.LastSynch = wr.UpdateTime
	return saveForeignConfiguration()
}

func executeUpdate(ctx context.Context, fireFStore *firestore.Client, update *db.DocumentChange) error {
	switch update.ChangeType {
	case db.CreateDocSignal:
		fallthrough
	case db.ReportOutputSignal:
		return createForeignDoc(ctx, fireFStore, update)
	case db.UpdateDocSignal:
		return setForeignDoc(ctx, fireFStore, update)
	case db.DeleteSignal:
		return deleteForeignDoc(ctx, fireFStore, update)
	}
	return ErrInvalidUpdateStruct
}

func sendUpdatesDB(ctx context.Context, fireFStore *firestore.Client) (err error) {
	db.GetAllDocs(db.UpdatesDB, func(docs db.DocList) {
		for docs.Next() {
			update := &db.DocumentChange{}
			if err = docs.ScanDoc(update); err != nil {
				log.Fatal(err)
			}

			err = executeUpdate(ctx, fireFStore, update)
			if err != nil {
				break
			}

			err = db.DeleteDoc(db.UpdatesDB, update)
			if err != nil {
				panic(err)
			}
		}
	})
	log.Debug("Stored updates synchronized.")
	return err
}

/*Handles the document updates to the foreign database. If it fails, it can
store documents for future attempts to upload.
*/
func updatesHandler(disableCtx context.Context) {
	//Get firestore client
	fireFStore, err := firestore.NewClient(disableCtx, ProjectID,
		option.WithTokenSource(client.TokenSource(disableCtx)))
	if err != nil {
		log.Fatal(ErrDbNotFound)
	}

	ChangesChannel := db.GetForeignDBChannel()

loop:
	for foreignConfig.IsActive {
		select {
		case <-disableCtx.Done():
			break loop
		case docChange := <-ChangesChannel:
			//Update everything once connected
			err = executeUpdate(disableCtx, fireFStore, docChange)
			//treat the error and maybe set disconnected
			if err != nil {
				//Store in the UpdatesDB
				_, err = db.CreateDoc(db.UpdatesDB, docChange)
				if err != nil {
					disable()
					log.Fatal("Failed to save output into update database.")
					break loop
				}
			}
		}
	}

	log.Info("Foreign database update handler closed.")
	fireFStore.Close()
}

/*Periodically attempts to send stored local documents as updates*/
func storedUpdatesHandler(disableCtx context.Context) {
	//Get firestore client
	fireFStore, err := firestore.NewClient(disableCtx, ProjectID,
		option.WithTokenSource(client.TokenSource(disableCtx)))
	if err != nil {
		log.Fatal(ErrDbNotFound)
	}

	// Define a cancellation after _s in the context
	localCtx, cancel := context.WithTimeout(disableCtx, foreignDBUpdateRate)

loop:
	for foreignConfig.IsActive {
		select {
		case <-disableCtx.Done():
			break loop
		case <-localCtx.Done():
			cancel()
			tNow := time.Now()

			err = sendUpdatesDB(disableCtx, fireFStore)
			if err != nil {
				//If database not able to synch for a certain deadline, set disconnected
				testDeadline := foreignConfig.LastSynch.Add(maxDisconnectedPeriod)
				if testDeadline.Before(tNow) {
					disable()
					log.Warn("Foreign database is now deactivated. Deadline reached.")
					break loop
				}
			}

			foreignConfig.LastSynch = tNow
			saveForeignConfiguration()

			localCtx, cancel = context.WithTimeout(disableCtx, foreignDBUpdateRate)
		}
	}
	cancel()
	fireFStore.Close()
}
