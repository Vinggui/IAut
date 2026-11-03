/*
Package ruler manages all the rules possibly created by the user.*/
package ruler

import "github.com/Vinggui/iaut-center/internal/msgs"

// log "github.com/sirupsen/logrus"

/*Actionb struct provides an object to be passed to the executer module.
 */
type Rule struct {
	Name      string
	Trigger   string
	isEnabled bool
}

//Errors
// var (
// 	ErrTimedout = errors.New("")
// )

/*
Inspect searchs for rules that may be activated for a given device's input.
*/
func Inspect(deviceInput *msgs.DeviceInput) (exists bool) {
	return
}

/*
Submit searchs and apply rules that may be activated for a given device's input.
In case the rule results in the approval of a given device's input, then a
proceed equals "true" will be returned.
*/
func Submit(deviceID string) (proceed bool, err error) {
	return true, nil
}
