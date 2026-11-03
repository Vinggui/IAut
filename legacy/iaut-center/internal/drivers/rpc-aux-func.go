package drivers

import (
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"

	"github.com/Vinggui/iaut-center/internal/db"
	pb "github.com/Vinggui/iaut-center/internal/drivers/driverpc"
	"github.com/Vinggui/iaut-center/internal/updater"
	log "github.com/sirupsen/logrus"
)

//Regex allowed fields
var (
	isText  = regexp.MustCompile(`^[a-zA-Z0-9_\- ]*$`).MatchString
	isInt   = regexp.MustCompile(`^[0-9\-]*$`).MatchString
	isFloat = regexp.MustCompile(`^[.0-9\-]*$`).MatchString
	isColor = regexp.MustCompile(`^[a-zA-Z0-9#]*$`).MatchString
	isIMG   = regexp.MustCompile(`^[.0-9\-]*$`).MatchString
)

func getDriver(cred *pb.Credential) (*Driver, error) {
	d, err := GetHandler(string(cred.GetDriverID()))
	if err != nil {
		log.Error(err)
		return nil, err
	}

	if !d.Validate(string(cred.GetToken())) {
		log.Error("Driver \"" + d.DriverID + "\" tried to access with wrogn token!")
		return nil, errInvalidToken
	}
	return d, nil
}

//validadeRange verify the given range values for an IO.
func validateRange(ioType pb.IO_IOTypes, value string, ranges []string) bool {
	var result bool
	switch ioType {
	case pb.IO_BUTTON:
		if len(ranges) > 0 {
			return false
		}
		return true
	case pb.IO_TEXT:
		fallthrough
	case pb.IO_COLOR:
		fallthrough
	case pb.IO_IMG:
		if len(ranges) > 0 {
			for _, rang := range ranges {
				if rang == value {
					return true
				}
			}
			return false
		}
		return true
	case pb.IO_INT:
		valueInt, err := strconv.Atoi(value)
		if err != nil {
			return false
		}
		for _, rang := range ranges {
			parts := strings.Split(rang, ":")
			if len(parts) > 1 {
				par1, err := strconv.Atoi(parts[0])
				if err != nil {
					return false
				}
				par2, err := strconv.Atoi(parts[1])
				if err != nil {
					return false
				}
				if valueInt >= par1 || valueInt <= par2 {
					result = true
				}
			} else {
				unit, err := strconv.Atoi(rang)
				if err != nil {
					return false
				}
				if valueInt == unit {
					result = true
				}
			}
		}
	case pb.IO_DOUBLE:
		fallthrough
	case pb.IO_SLIDER:
		valueFloat, err := strconv.ParseFloat(value, 64)
		if err != nil {
			return false
		}
		for _, rang := range ranges {
			parts := strings.Split(rang, ":")
			if len(parts) > 1 {
				par1, err := strconv.ParseFloat(parts[0], 64)
				if err != nil {
					return false
				}
				par2, err := strconv.ParseFloat(parts[1], 64)
				if err != nil {
					return false
				}
				if valueFloat >= par1 && valueFloat <= par2 {
					result = true
				}
			} else {
				unit, err := strconv.ParseFloat(rang, 64)
				if err != nil {
					return false
				}
				if valueFloat == unit {
					result = true
				}
			}
		}
	}
	return result
}

func validateIOList(ioFields []*pb.IO) error {

	for _, v := range ioFields {
		if v.GetCode() == nil || !isText(string(v.GetCode())) {
			return ErrInvalidIOCode
		}
		if v.GetName() == "" || !isText(v.GetName()) {
			return ErrInvalidName
		}

		if v.GetValue() == "" {
			return ErrInvalidIOType
		}

		//Check types
		switch v.GetType() {
		case pb.IO_TEXT:
			break
		case pb.IO_INT:
			if !isInt(v.GetValue()) {
				return ErrInvalidIOValue
			}
		case pb.IO_DOUBLE:
			fallthrough
		case pb.IO_SLIDER:
			if !isFloat(v.GetValue()) {
				return ErrInvalidIOValue
			}
		case pb.IO_BUTTON:
			if v.GetValue() != "true" && v.GetValue() != "false" {
				return ErrInvalidIOValue
			}
		case pb.IO_COLOR:
			if !isColor(v.GetValue()) {
				return ErrInvalidIOValue
			}
		case pb.IO_IMG:
			//TODO fix this
			if !isIMG(v.GetValue()) {
				return ErrInvalidIOValue
			}
		}

		if !validateRange(v.GetType(), v.GetValue(), v.GetRanges()) {
			return ErrInvalidIORange
		}
	}
	return nil
}

func validateDevice(dev *pb.Device) error {
	//Validate device itself
	if len(dev.GetCode()) == 0 {
		return errDeviceCode
	}
	if len(dev.GetAddress()) == 0 {
		return ErrInvalidAddress
	}
	if len(dev.GetName()) == 0 {
		return ErrInvalidName
	}
	if len(dev.GetIcon()) == 0 {
		return errIcon
	}

	//Validate its IOs
	if err := validateIOList(dev.GetInputs()); err != nil {
		return err
	}
	if err := validateIOList(dev.GetOutputs()); err != nil {
		return err
	}

	return nil
}

func updateIOList(device *Device, newList []*pb.IO, oldList []*IO, hasRecords bool) []*IO {
	//Delete IOs that are not in the list anymore
	if hasRecords {
		var found bool
		for _, io := range oldList {
			found = false
			for _, newIO := range newList {
				if string(newIO.GetCode()) == io.Code &&
					newIO.GetType() == io.Type {
					found = true
					break
				}
			}
			if !found {
				selector := &db.OpAnd{}
				selector.Add(&QueryByDriver{Value: device.DriverID})
				selector.Add(&QueryByDevice{Value: device.Code})
				selector.Add(&QueryByCode{Value: io.Code})
				query := db.CreateQueryObj(selector, nil)
				err := db.FindDelete(db.OutputDBPrefix+device.ID, query)
				if err != nil {
					panic(err)
				}
			}
		}
	}

	//update the others
	finalIOList := []*IO{}
	for _, newIO := range newList {
		var updatedIO *IO
		for _, io := range oldList {
			if string(newIO.GetCode()) == io.Code &&
				newIO.GetType() == io.Type {
				//Found same io, update
				updatedIO = io
				break
			} // ios not found will be deleted with its history of resports
		}

		if updatedIO == nil {
			updatedIO = &IO{}
		}

		updatedIO.Name = newIO.GetName()
		updatedIO.Code = string(newIO.GetCode())
		updatedIO.Type = newIO.GetType()
		updatedIO.Ranges = newIO.GetRanges()
		updatedIO.Value = newIO.GetValue()
		updatedIO.Executed = true

		finalIOList = append(finalIOList, updatedIO)
	}

	return finalIOList
}

func getDevice(driverID, DeviceCode string) *Device {
	//Search for this device in local database
	//Start with building our selector
	selector := &db.OpAnd{}
	selector.Add(&QueryByDriver{Value: driverID})
	selector.Add(&QueryByCode{Value: DeviceCode})
	// selector.Add(&QueryByAddress{Value: string(dev.GetDeviceAddress())})
	query := db.CreateQueryObj(selector, nil)

	var doc *Device
	db.Find(db.DevicesDB, query, func(docs db.DocList) {
		for docs.Next() {
			doc = &Device{}
			if err := docs.ScanDoc(doc); err != nil {
				log.Fatal(err)
			}
		}
		//If two or more docs where found, then this procedure is wrong
		if docs.TotalRows() > 1 {
			panic(ErrDuplicatedDocs)
		}
	})
	return doc
}

func saveInputConfirmation(confirm *pb.Confirmation, status bool) error {
	inputConfirm := confirm.GetInput()
	dev := getDevice(string(confirm.GetCredential().GetDriverID()),
		string(inputConfirm.GetDeviceCode()))
	if dev == nil {
		return errDeviceCode
	}
	//Set executed
	for _, input := range dev.Inputs {
		if input.Code == string(inputConfirm.GetInputCode()) {
			input.Value = inputConfirm.GetValue()
			input.Executed = status
			break
		}
	}
	//Save
	err := db.UpdateDoc(db.DevicesDB, dev)
	if err != nil {
		return err
	}

	return nil
}

func saveDevice(dev *pb.Device, driver *Driver) error {
	if err := validateDevice(dev); err != nil {
		return err
	}

	doc := getDevice(string(dev.GetCredential().GetDriverID()),
		string(dev.GetCode()))
	if doc == nil {
		//Device still does not exists
		doc = &Device{
			Code:     string(dev.GetCode()),
			DriverID: string(dev.Credential.GetDriverID()),
		}
		doc.SignRegistry(driver.Name)
		docID, err := db.CreateDoc(db.DevicesDB, doc)
		if err != nil {
			return err
		}
		doc.ID = docID
	}

	//update given fields
	doc.Address = string(dev.GetAddress())
	doc.Name = dev.GetName()
	doc.Icon = dev.GetIcon()
	doc.Inputs = updateIOList(doc, dev.Inputs, doc.Inputs, false)
	doc.Outputs = updateIOList(doc, dev.Outputs, doc.Outputs, true)
	doc.UpdateRegistry(driver.Name)

	if len(doc.Outputs) > 0 {
		//This device has output to be reported, create its DB
		db.FormatDB(db.OutputDBPrefix + doc.ID)
	}

	return db.UpdateDoc(db.DevicesDB, doc)
}

func deleteDevice(dev *pb.Device) error {
	if len(dev.GetCode()) == 0 {
		return errDeviceCode
	}

	doc := getDevice(string(dev.GetCredential().GetDriverID()),
		string(dev.GetCode()))

	if doc == nil {
		return errDeviceDontExist
	}

	//remove reports
	emptyIOList := make([]*pb.IO, 0, 0)
	doc.Outputs = updateIOList(doc, emptyIOList, doc.Outputs, true)

	return db.DeleteDoc(db.DevicesDB, doc)
}

func isDirEmpty(name string) bool {
	f, err := os.Open(name)
	if err != nil {
		return false
	}
	defer f.Close()

	// read in ONLY one file
	_, err = f.Readdir(1)

	// and if the file is EOF... well, the dir is empty.
	if err == io.EOF {
		return true
	}
	return false
}

/*verify that every driver has its installation working, and
searches online for their recent compatible versions.
*/
func verify() {
	for _, driver := range driversMap {
		switch driver.InstallType {
		case pluginType:
			log.Fatal("localRPC")
		case localRPC:
			alocateFolder(driver)
			install(driver)
			runDriver(driver)
		case foreignRPC:
			log.Fatal("foreignRPC")
		default:
			log.Fatal(ErrInstallTypeNotFound)
		}
	}
}

func alocateFolder(driver *Driver) {
	if _, err := os.Stat(driver.folder); os.IsNotExist(err) {
		// path does not exist, create it
		errDir := os.MkdirAll(driver.folder, 0755)
		if errDir != nil {
			log.Fatal(err)
		}
	}
}

func install(driver *Driver) {
	//todo update driver list with foreign db

	mainFileName := filepath.Base(driver.Address)
	empty := isDirEmpty(driver.folder)
	if empty {
		log.Info("Installing driver \"" + driver.Name + "\" @v" + driver.Version)

		//unzip, if a zip file
		if strings.Contains(mainFileName, ".zip") {
			mainFilepath := driver.folder + "/" + mainFileName
			// driver does not exist, get it
			err := updater.DownloadFile(mainFilepath, driver.Address)
			if err != nil {
				panic(err)
			}
			_, err = updater.Unzip(mainFilepath, driver.folder)
			if err != nil {
				log.Fatal(err)
			}
		} else if strings.Contains(mainFileName, ".git") {
			cmd := exec.Command("git", "clone", driver.Address, ".")
			cmd.Dir = driver.folder
			err := cmd.Run()
			if err != nil {
				log.Fatal(err)
			}
		}

		//Install with make all
		cmd := exec.Command("make", "install")
		cmd.Dir = driver.folder
		err := cmd.Run()
		if err != nil {
			log.Fatal(err)
		}
	}
}

func runDriver(driver *Driver) {
	driver.token = db.CreateRandomStringToken(32)
	cmd := exec.Command("make", "run", "TOKEN="+driver.token)
	cmd.Dir = driver.folder
	err := cmd.Start()
	if err != nil {
		log.Fatal(err)
	}
}
