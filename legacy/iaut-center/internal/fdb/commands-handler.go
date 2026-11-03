package fdb

import (
	// "github.com/Vinggui/gofirebase/firestore"
	"context"

	"cloud.google.com/go/firestore"
	log "github.com/sirupsen/logrus"
	"google.golang.org/api/option"
)

//private variables
var (
	userCommandsChannels chan interface{}
)

func parseCommands(docIter *firestore.DocumentIterator) {
	docs, err := docIter.GetAll()
	if err != nil {
		panic(err)
	}
	for _, doc := range docs {
		docData := doc.Data()
		//Unblocking send
		select {
		case userCommandsChannels <- docData:
			// log.Debug("Message sent to driver")
		default:
			log.Warn("Foreign database change was ignored")
		}
	}
}

func commandsReceiverHandler(disableCtx context.Context) {
	//Get firestore client
	fireFStore, err := firestore.NewClient(disableCtx, ProjectID,
		option.WithTokenSource(client.TokenSource(disableCtx)))
	if err != nil {
		log.Fatal(ErrDbNotFound)
	}

	//environment number is the login.token
	path := "environments/" + credential.LoginToken + "/commands"

	iter := fireFStore.Collection(path).Limit(1).Snapshots(disableCtx)
	defer iter.Stop()

	for {
		docsnap, err := iter.Next()
		if err != nil {
			break
		}

		if docsnap.Size == 0 {
			// Queue is empty, nothing to process
			continue
		}

		// Parse new command
		docs := docsnap.Documents
		parseCommands(docs)

		// //Extract new input
		deleteCollection(disableCtx, fireFStore, docs)
	}

	fireFStore.Close()
}
