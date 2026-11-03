/*
Package drivers dynamic loads and manage the devices' drivers necessary
for the system*/
package drivers

import (
	"errors"
	"os"

	"github.com/Vinggui/iaut-center/internal/db"
	pb "github.com/Vinggui/iaut-center/internal/drivers/driverpc"
	log "github.com/sirupsen/logrus"
)

//Error types
var (
	ErrInstallTypeNotFound = errors.New("Driver install type not recognized")
	ErrDriverNotFound      = errors.New("Driver not found")
)

// Private variables
var (
	driversMap map[string]*Driver

	// Driver plugins types
	pluginType string = "plugin_type"
	localRPC   string = "local_rpc"
	foreignRPC string = "foreign_rpc"
)

// Provate constants
const (
// outputDBPrefix string = "outputs_"
)

//Start initiates the drivers module.
func Start() {
	homeDir, err := os.Getwd()
	if err != nil {
		log.Fatal(err)
	}

	//start gRPC
	runExternalAPI()

	driversMap = make(map[string]*Driver)
	db.GetAllDocs(db.DriversDB, func(docs db.DocList) {
		for docs.Next() {
			doc := &Driver{}
			if err := docs.ScanDoc(doc); err != nil {
				log.Fatal(err)
			}
			doc.connection = make(chan *pb.Request)
			doc.folder = homeDir + "/drivers/" + doc.DriverID
			driversMap[doc.DriverID] = doc
		}
	})

	if len(driversMap) == 0 {
		log.Info("There is no drivers to load.")
		return
	}

	verify()

	log.Info("Drivers loaded")
}

/*Close terminates this module gracefully
 */
func Close() {
	//TODO send every driver a close request

	grpcServer.GracefulStop()
	driversMap = nil
}
