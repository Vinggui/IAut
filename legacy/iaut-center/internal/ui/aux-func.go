package ui

import (
	"errors"

	"github.com/Vinggui/iaut-center/internal/db"
	"github.com/Vinggui/iaut-center/internal/fdb"
	"github.com/Vinggui/iaut-center/internal/msgs"
	"github.com/Vinggui/iaut-center/internal/runner"
	"github.com/Vinggui/iaut-center/internal/signals"
	"github.com/mitchellh/mapstructure"
	log "github.com/sirupsen/logrus"
)

//Error types
var (
	ErrCommandTypeMissing   = errors.New("Command type undefined in a foreign update")
	ErrUnexpectedCommand    = errors.New("Command type was unexpected in a foreign update")
	ErrCommandMissingFields = errors.New("Command has missing fields in a foreign update")
)

func receiveCommands() {
	ctx := signals.GetContext()
	localReceiver := db.GetUserCommandsChanges()
	foreignReceiver := fdb.GetForeignUserCommands()
loop:
	for {
		select {
		case <-ctx.Done():
			break loop
		case <-localReceiver:
			docsList := []*CommandField{}
			db.GetAllDocs(db.UserCommands, func(rows db.DocList) {
				for rows.Next() {
					command := &CommandField{}
					if err := rows.ScanDoc(command); err != nil {
						log.Fatal(err)
					}
					docsList = append(docsList, command)
				}
			})
			for _, command := range docsList {
				parseCommands("Local Network", command)
				db.DeleteDoc(db.UserCommands, command)
			}
		case vessel := <-foreignReceiver:
			command := &CommandField{}
			err := mapstructure.Decode(vessel, command)
			if err != nil {
				log.Fatal(err)
			}
			parseCommands("Foreign Network", command)
		}
	}

	log.Info("User interface finished. No commands will be parsed anymore.")
}

func parseDeviceInput(command *CommandField, caller string) {
	// Everything seems fine, call Runner to execute this
	action := &msgs.Action{
		Caller: caller,
		DeviceInput: &msgs.DeviceInput{
			DriverID:     command.DeviceInput.DriverID,
			DeviceAddres: command.DeviceInput.DeviceAddress,
			DeviceCode:   command.DeviceInput.DeviceCode,
			InputCode:    command.DeviceInput.InputCode,
			Value:        command.DeviceInput.Value,
			UserName:     command.UserName,
		},
	}

	err := runner.SetInput(action)
	if err != nil {
		panic(err)
	}
}

func parseCommands(source string, command *CommandField) {
	// Try to parse the possible commands
	switch command.CommandType {
	case CommandToDeviceInput:
		parseDeviceInput(command, source)
	default:
		log.Warn(ErrUnexpectedCommand)
	}
}
