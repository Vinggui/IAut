package ui

import "github.com/Vinggui/iaut-center/internal/db"

/*CommandField holds many fields that can be used to receive commands from
the server side, as a user command, an environment update, etc.
*/
type CommandField struct {
	db.LocalDBFields

	CommandType string             `mapstructure:"commandType"`
	DeviceInput DeviceInputCommand `mapstructure:"deviceInput,omitempty"`

	ID       string `mapstructure:"identification"`
	UserName string `mapstructure:"displayName"`
}

/*
DeviceInputCommand hold the field of an extern command of a user.
*/
type DeviceInputCommand struct {
	DriverID      string `mapstructure:"driverID"`
	DeviceAddress string `mapstructure:"deviceAddress"`
	DeviceCode    string `mapstructure:"deviceCode"`
	InputCode     string `mapstructure:"inputCode"`
	Value         string `mapstructure:"value"`
}
