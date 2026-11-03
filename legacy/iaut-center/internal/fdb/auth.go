package fdb

import (
	"time"

	"github.com/Vinggui/iaut-center/internal/signals"
	log "github.com/sirupsen/logrus"
)

func connectClient() {
	//Try to get a new token
	defer dbServerErrorHandler()
	newRToken := client.RefreshToken()
	if newRToken == "" {
		log.Fatal(ErrFailedRefreshToken)
	}

	foreignConfig.OwnerRefreshToken = newRToken
	foreignConfig.IsActive = true
}

func keepAuthHandler() {
	for {
		select {
		case <-signals.GetContext().Done():
			log.Info("Closing foreign authenticator routine")
			return
		case <-time.After(client.ValidFor()):
			log.Info("refreshing token")
			connectClient()
			saveForeignConfiguration()
		}
	}
}
