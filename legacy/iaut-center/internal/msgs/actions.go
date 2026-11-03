/*Package msgs hold the main messages exchange in the whole system
 */
package msgs

/*
Action struct provides an object to be passed to the executer module.
*/
type Action struct {
	Caller      string
	DeviceInput *DeviceInput
}
