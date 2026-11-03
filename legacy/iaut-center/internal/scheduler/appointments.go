package scheduler

import (
	"errors"
	"time"

	"github.com/Vinggui/agenda"
	"github.com/Vinggui/iaut-center/internal/db"
	log "github.com/sirupsen/logrus"
)

//Error values
var (
	ErrInvalidAppmt   = errors.New("invalid appointment object")
	ErrInvalidAppmtID = errors.New("invalid appointment ID")
	ErrOldAppmt       = errors.New("appoitment occured in the past")
)

type crontype int

//Defines the type of appointments scheduler will have
const (
	SchEvery crontype = iota + 1
	SchWeekly
	SchMonthly
	SchAnnually
	SchAt
)

/*
Save saves an appointments scheme into the local database.
If the appmtID is empty (""), then a new doc is created to store it.
*/
func (a *Appointment) Save() {
	if a.Name == "" ||
		!a.ValidateRegistry() ||
		a.DeviceID == "" ||
		a.Spec == "" {
		//Invalid appointment
		panic(ErrInvalidAppmt)
	}

	if len(a.Duration) > 0 {
		//Invalid appointment
		panic(ErrInvalidAppmt)
	}

	if a.ID == "" {
		docID, err := db.CreateDoc(db.AppointmentsDB, a)
		if err != nil {
			log.Fatal(err)
		}
		a.ID = docID
		return
	}

	// updating an existing appointment
	err := db.UpdateDoc(db.AppointmentsDB, a)
	if err != nil {
		panic(err)
	}
}

/*
Delete deletes an appointments scheme from the local database.
*/
func (a *Appointment) Delete() {
	if a.ID == "" ||
		a.Rev == "" {
		//Invalid appointment
		panic(ErrInvalidAppmt)
	}

	err := db.DeleteDoc(db.AppointmentsDB, a)
	if err != nil {
		panic(err)
	}
}

/*Valid evaluetes if the appointment has valid parameters
 */
func (a *Appointment) Valid() (valid bool, err error) {
	//Check if the specs are well defined
	_, err = agendaService.ParseAgenda(a.Spec)
	if err != nil && err != agenda.ErrPastDate {
		return
	}

	var period, dur time.Duration
	if a.Period != "" {
		//Check if period is bigger than (duration + 1s)
		period, err = time.ParseDuration(a.Period)
		if err != nil {
			return
		}
	}

	if a.Duration != "" {
		dur, err = time.ParseDuration(a.Duration)
		if err != nil &&
			period != 0 &&
			period >= dur+1 {
			return false, ErrShortPeriod
		}
	}
	return true, err
}

/*Enable sets the appointment to be executed as programmed, if possible.
 */
func (a *Appointment) Enable(enable bool) error {
	if ok, err := a.Valid(); !ok {
		return err
	}
	setJob(a, startMark)
	// err != nil {} Already verified
	if a.Duration != "" {
		setJob(a, finishMark)
	}
	a.IsEnable = enable
	return nil
}

func dbErrorHandler(str string) {
	if err := recover(); err != nil {
		log.Error(err)
		log.Fatal("Failed " + str)
	}
}
