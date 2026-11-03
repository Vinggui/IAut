package main

import (
	"context"
	"fmt"
	"time"

	"github.com/Vinggui/iaut-center/internal/db"
	"github.com/Vinggui/iaut-center/internal/drivers"
	"github.com/Vinggui/iaut-center/internal/fdb"
	"github.com/Vinggui/iaut-center/internal/runner"
	"github.com/Vinggui/iaut-center/internal/scheduler"
	"github.com/Vinggui/iaut-center/internal/settings"
	"github.com/Vinggui/iaut-center/internal/signals"
	"github.com/Vinggui/iaut-center/internal/ui"
	log "github.com/sirupsen/logrus"
)

var (
	environment    = "debug" //"production"
	loggerFilePath = "./output.log"
)

func init() {
	settings.Logger(loggerFilePath, environment)
}

func main() {
	showStartingMsg()

	// Initialise top-level context
	ctx := context.Background()
	for {
		rebootSignal := signals.Start(ctx)

		//Start db modules
		db.Start()
		fdb.Start(runner.SetInput)

		//Start other modules
		drivers.Start()
		scheduler.Start()
		ui.Start()

		//todo from here on...
		select {
		case <-rebootSignal.Done():
			signals.Close()
		}

		log.Warn("Restarting system...")
		time.Sleep(time.Second * 5)
	}
}

func showStartingMsg() {
	//clear screen
	fmt.Print( //"\e[1;1H\e[2J\n",
		"==================================================\n",
		"=       Welcome to IAUT Automation center!       =\n",
		"==================================================\n")
	log.Info("System initiating...")
}
