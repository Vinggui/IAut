//Package scheduler controls the appointments that the center has to operate.
package scheduler

import (
	"errors"
	"fmt"

	"github.com/Vinggui/agenda"
	"github.com/Vinggui/iaut-center/internal/db"
	"github.com/Vinggui/iaut-center/internal/msgs"
	"github.com/Vinggui/iaut-center/internal/runner"
	log "github.com/sirupsen/logrus"
)

//global variables
var (
	agendaService *agenda.Cron
	appmtMap      map[string]agenda.EntryID
	debugCounter  int
)

// local constants
type markType bool

const (
	startMark  markType = false
	finishMark markType = true
)

//Error values
var (
	ErrEntryNotFound = errors.New("entryID not found. Internal error")
	ErrShortPeriod   = errors.New("appointment duration is bigger than its period")
	ErrLongPeriod    = errors.New("appointment period is too long")
)

func init() {
	//Configure cron
	agendaService = agenda.New(agenda.WithSeconds())

	appmtMap = make(map[string]agenda.EntryID)
}

/*
Start initiates the scheduler module.
*/
func Start() {
	loadAppointmentsFromDB()
	agendaService.Start()
	log.Info("Scheduler started")
}

func deleteJob(appmt Appointment, mark markType) {
	if appmt.ID == "" {
		panic(ErrEntryNotFound)
	}

	var suffix string
	if mark {
		suffix = "_finish"
	} else {
		suffix = "_start"
	}

	value, ok := appmtMap[appmt.ID+suffix]

	if ok {
		//This entry already exists, remove it
		agendaService.Remove(value)
		delete(appmtMap, appmt.ID+suffix)
		return
	}
	panic(ErrEntryNotFound)
}

/*insertEntry inserts an appointment into the scheduler.
 */
func setJob(appmt *Appointment, mark markType) {
	if appmt.ID == "" {
		panic(ErrEntryNotFound)
	}

	var suffix string
	if mark {
		suffix = "_finish"
	} else {
		suffix = "_start"
	}

	// Remove old entries "startMark" and "finishMark"
	value, ok := appmtMap[appmt.ID+suffix]
	if ok {
		//This entry already exists, remove it
		agendaService.Remove(value)
	}

	// Add new entry, if enabled
	if appmt.IsEnable {
		thisJob := agenda.FuncJob(func() { doAppointment(appmt, mark) })

		specToParse := appmt.Spec
		if mark {
			specToParse = fmt.Sprintf("+%s %s", appmt.Duration, specToParse)
		}

		sch, err := agendaService.ParseAgenda(specToParse)
		if err != nil {
			panic(err)
		}
		entryID := agendaService.Schedule(sch, thisJob)
		appmtMap[appmt.ID+suffix] = entryID
	}
}

//This function is only called by a goroutine
func doAppointment(appmt *Appointment, mark markType) {
	// Create a routine to call the executor service
	action := msgs.Action{
		Caller: "Appointment: " + appmt.Name,
		DeviceInput: &msgs.DeviceInput{
			DriverID:   appmt.DriverID,
			DeviceCode: appmt.DeviceCode,
			InputCode:  appmt.InputCode,
		},
	}
	if mark {
		action.DeviceInput.Value = appmt.ValueFinish
	} else {
		action.DeviceInput.Value = appmt.ValueStart
	}

	err := runner.SetInput(&action)
	if err != nil {
		//Failed :( disable appointment!
		log.Error(err)
		appmt.Enable(false)
		return
	}
}

func loadAppointmentsFromDB() {
	appmtMap := make(map[string]Appointment)
	db.GetAllDocs(db.AppointmentsDB, func(rows db.DocList) {
		for rows.Next() {
			doc := Appointment{}
			if err := rows.ScanDoc(&doc); err != nil {
				log.Fatal(err)
			}
			appmtMap[doc.ID] = doc
		}
	})

	for _, appmt := range appmtMap {
		//initiate appointment, if it is enabled
		setJob(&appmt, startMark)

		if appmt.Duration != "" {
			//initiate appointment, if it is enabled
			setJob(&appmt, finishMark)
		}
	}
	return
}
