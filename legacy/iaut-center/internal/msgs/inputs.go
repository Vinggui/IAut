/*Package msgs hold the main messages exchange in the whole system
 */
package msgs

//DeviceInput is holds the command object to be sent to a driver handler
type DeviceInput struct {
	DriverID     string
	DeviceAddres string
	DeviceCode   string
	InputCode    string
	Value        string
	UserName     string
}
