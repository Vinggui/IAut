package settings

import (
	"errors"
	"fmt"
	"os"
	"path"
	"runtime"
	"strings"

	log "github.com/sirupsen/logrus"
)

//errors types
var (
	ErrLogNotCreated    = errors.New("Log file could not be created!")
	ErrNoFilePath       = errors.New("No file path!")
	ErrLogNotConfigured = errors.New("Logger not configured!")
)

func Logger(loggerFilePath string, environment string) {
	if environment == "production" {
		log.SetFormatter(&log.JSONFormatter{})
		log.SetLevel(log.InfoLevel)

		defer func() {
			if r := recover(); r != nil {
				log.Fatal(ErrLogNotCreated)
			}
		}()

		if len(loggerFilePath) >= 2 {
			f, err := os.OpenFile(loggerFilePath, os.O_WRONLY|os.O_APPEND|os.O_CREATE, 0644)
			if err != nil {
				panic(err)
			}
			log.SetOutput(f)
		} else {
			panic(ErrNoFilePath)
		}
	} else if environment == "debug" {
		log.SetReportCaller(true)
		log.SetFormatter(&log.TextFormatter{
			FullTimestamp: true,
			ForceColors:   true,
			CallerPrettyfier: func(f *runtime.Frame) (string, string) {
				filename := path.Base(f.File)
				lastFunctionDashpos := strings.LastIndex(f.Function, "/") + 1
				functionName := f.Function[lastFunctionDashpos:]
				return fmt.Sprintf("%s()> ", functionName), fmt.Sprintf("%s:%d", filename, f.Line)
			},
		})
		// Only log the warning severity or above.
		log.SetLevel(log.TraceLevel)
	} else {
		log.Fatal(ErrLogNotConfigured)
	}
}
