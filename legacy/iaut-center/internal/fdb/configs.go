package fdb

import "time"

//Default foreign variables
var (
	ProjectID = "iaut-ae0c6"
	APIKey    = "AIzaSyAwk0a4VUJ11IQju2hKBPL_T1AN81dv3nk"

	//Foreign db serial property
	serialNumberSize = 32

	FunctionsURL = "https://us-central1-iaut-ae0c6.cloudfunctions.net/"
	// FunctionsURL = "http://localhost:5001/iaut-ae0c6/us-central1/" // Debugging URL

	foreignDBTimeout      = time.Second * 5
	foreignDBUpdateRate   = time.Minute * 5
	maxDisconnectedPeriod = time.Hour * 24 * 5

	maxBatchSize = 499
)
