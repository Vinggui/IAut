package db

import (
	"context"

	"github.com/Vinggui/iaut-center/internal/signals"
	log "github.com/sirupsen/logrus"
)

func userCommandWatcher() {
	for {
		watcher, err := client.DBUpdates(signals.GetContext())
		if err != nil {
			if err == context.Canceled {
				break
			}
			log.Fatal(err)
		}

		if watcher.Next() {
			//Unblocking send
			select {
			case localUserCommandsChannel <- watcher.DBName():
				// log.Debug("Message sent to driver")
			default:
				log.Warn("Foreign database change was ignored")
			}
		}

		watcher.Close()
		err = watcher.Err()
		if err != nil {
			panic(err)
		}
	}

	log.Debug("Owner founder routine complete")
}
