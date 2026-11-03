package scheduler

import (
	"github.com/Vinggui/iaut-center/internal/db"
	"github.com/Vinggui/iaut-center/internal/fdb"
)

/*
Appointment stores an appointment from scheduler into the local database.
*/
type Appointment struct {
	db.LocalDBFields
	fdb.ForeignDBFields
	Name        string   `json:"name"`
	ID          string   `json:"identification,omitempty"`
	DriverID    string   `json:"driverID"`
	DeviceID    string   `json:"deviceID"`
	DeviceCode  string   `json:"deviceCode"`
	InputCode   string   `json:"inputCode"`
	ValueStart  string   `json:"valueStart"`
	ValueFinish string   `json:"valueFinish"`
	Spec        string   `json:"spec"`     //S   pecs are cron string format
	Duration    string   `json:"duration"` //in seconds
	Period      string   `json:"period"`
	SpecType    crontype `json:"SpecType"`
	IsEnable    bool     `json:"isEnable"`
}
