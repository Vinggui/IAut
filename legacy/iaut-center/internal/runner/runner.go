/*
Package runner intermediates actions of the system to the device's driver; hence,
it can evaluate rules, triggers, and other conditions before sending a driver
command. Concurrency may be used.*/
package runner

import (
	"errors"

	"github.com/Vinggui/iaut-center/internal/drivers"
	"github.com/Vinggui/iaut-center/internal/msgs"
	"github.com/Vinggui/iaut-center/internal/ruler"
	log "github.com/sirupsen/logrus"
)

//Errors
var (
	ErrInvalidAction   = errors.New("action to execute was invalid")
	ErrExecutionFailed = errors.New("action failed to execute")
)

func execute(act msgs.Action) {
	defer executionFailure()

	//Check rules
	if ruler.Inspect(act.DeviceInput) {
		//there are rules to execute first...
	}

	err := drivers.Post(act.DeviceInput)
	if err != nil {
		log.Error(err)
		return
	}
}

/*
SetInput takes and action as parameter which wraps information about the
device and input that the executer service has to act on.
*/
func SetInput(act *msgs.Action) error {
	if act.Caller == "" ||
		act.DeviceInput.DeviceCode == "" ||
		act.DeviceInput.InputCode == "" {
		return ErrInvalidAction
	}

	go execute(*act)
	return nil
}

func executionFailure() {
	if err := recover(); err != nil {
		log.Error(err)
	}
}
