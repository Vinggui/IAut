package fdb

import (
	"bytes"
	"encoding/json"

	log "github.com/sirupsen/logrus"
)

/*
RegisterSerial registers the provided local serial into the foreign
database. This function first needs an authentication process provided
by the LoginFirebase(), otherwise it returns an error.

In case of success, it returns the login token provided by the foreign
service.
*/
func RegisterSerial(serial string) error {
	if client == nil {
		return ErrNoUser
	}

	err := requestNewSerial()
	if err == ErrCredentialsNotEmpty {
		log.Warn("Using previously created serial")
	} else if err != nil {
		return err
	}
	err = claimNewSerial()
	if err != nil {
		return err
	}

	return nil
}

/*
requestNewSerial initiates the foreign service process to acquire
a new foreign database serial based on a local stored serial.

This function requires an authentication process provided by LoginFirebase().
*/
func requestNewSerial() error {
	requestJSON, err := json.Marshal(credential)
	if err != nil {
		log.Debug(err)
		return err
	}

	defer firebaseFunctionsErrorHandler()
	response := fireFunc.Call("registerNewSerial", true,
		bytes.NewBuffer(requestJSON))

	//If everything was ok, We shold have the id of our serial
	var serialToken Credentials
	errUnMarshal := json.Unmarshal(response, &serialToken)
	if errUnMarshal != nil {
		log.Debug(errUnMarshal)
		return errUnMarshal
	}

	credential.LoginToken = serialToken.LoginToken

	return nil
}

/*
claimNewSerial finalizes the process to acquire a new foreign database serial
with the foreign service.
*/
func claimNewSerial() error {
	if credential == nil {
		return ErrCredentialsNotAvailable
	}
	// delete client data,  not necessary anymore
	// defer func() { client = nil }()

	requestJSON, err := json.Marshal(credential)
	if err != nil {
		log.Println(err)
		return err
	}

	defer firebaseFunctionsErrorHandler()
	fireFunc.Call("claimSerial", true,
		bytes.NewBuffer(requestJSON))

	return nil
}

func firebaseFunctionsErrorHandler() {
	if err := recover(); err != nil {
		log.Debug(err)
	}
}
