/*
Package fdb provides functions to operate the default foreign database
with the center system.*/
package fdb

import (
	"context"
	"errors"

	"github.com/Vinggui/gofirebase/authentication"

	"github.com/Vinggui/gofirebase/functions"
	"github.com/Vinggui/iaut-center/internal/msgs"
	log "github.com/sirupsen/logrus"
)

//Error types
var (
	ErrDbNotFound              = errors.New("database could not opened")
	ErrCredentialsNotFound     = errors.New("serial number could not opened")
	ErrFailedLogin             = errors.New("failed to login into owner's account")
	ErrCredentialsNotEmpty     = errors.New("credential already existent")
	ErrCredentialsNotAvailable = errors.New("credential not existent")
	ErrNoUser                  = errors.New("user not configured before using functions")
	ErrFailedRefreshToken      = errors.New("refresh token failed to exchange")
	ErrCreatingDoc             = errors.New("Could not create document")
)

//private variables
var (
	client        *authentication.FireUser
	fireFunc      *functions.FireFunctions
	credential    *Credentials
	foreignConfig *ForeignDbConfigs
	runFunction   func(*msgs.Action) error
	disableButton context.CancelFunc
)

//Private consts
const (
	deviceOutputsCollection string = "outputs"
)

//Start initiates the foreign database module.
func Start(run func(*msgs.Action) error) {
	//Set our runner function for future commands coming from the external users
	runFunction = run

	//For the foreign db, we need to recouver our configurations
	foreignConfig = getForeignDbConfig()

	// Sanity test
	if credential == nil {
		// foreign db not connected!
		credential = &Credentials{
			Serial:     foreignConfig.Serial,
			LoginToken: foreignConfig.Token,
		}
	} else {
		log.Fatal(ErrCredentialsNotEmpty)
	}

	//initialize clients
	client = authentication.New(APIKey, foreignConfig.OwnerRefreshToken, 0)
	fireFunc = functions.New(client, FunctionsURL)

	if foreignConfig.IsActive {
		enable()
	}
	log.Info("Foreign database started")
}

/*GetForeignUserCommands allows other modules to get changes happening in this Db.
 */
func GetForeignUserCommands() <-chan interface{} {
	if userCommandsChannels != nil {
		close(userCommandsChannels)
	}
	userCommandsChannels = make(chan interface{})
	return userCommandsChannels
}

func dbOpenHandler() {
	if err := recover(); err != nil {
		log.Error(ErrDbNotFound)
	}
}

func dbCreateDocHandler() {
	if err := recover(); err != nil {
		log.Error(err)
	}
}

func dbServerErrorHandler() {
	if err := recover(); err != nil {
		log.Error(err)
	}
}
