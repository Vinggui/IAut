/*Package ui provides the interpretation of users commands in
stored in the databases.
*/
package ui

import log "github.com/sirupsen/logrus"

//Public variables
var (
	CommandToDeviceInput = "device_input"
	CommandToSetUser     = "set_user"
	CommandToDeleteUser  = "delete_user"
)

//Start initiates the user interface module.
func Start() {
	go receiveCommands()
	log.Info("User interface initiated.")
}
