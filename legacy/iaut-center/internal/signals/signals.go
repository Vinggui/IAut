/*
Package signals contais functions for the whole system to fire
internal processes*/
package signals

import "context"

//Public variables
var (
	mainCtx, rebootCtx context.Context
	cancelMain, reboot context.CancelFunc
)

/*GetContext returns the main context of the system*/
func GetContext() context.Context {
	return mainCtx
}

/*Reboot signals the system to start rebooting*/
func Reboot() {
	reboot()
}

/*Start initiates this module using the main context*/
func Start(ctx context.Context) context.Context {
	mainCtx, cancelMain = context.WithCancel(ctx)
	rebootCtx, reboot = context.WithCancel(ctx)

	return mainCtx
}

/*Close finish this modules*/
func Close() {
	cancelMain()
}
