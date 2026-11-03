package settings

import (
	"io/ioutil"
	"time"
)

//Public constant definitions
const (
	DbAddress        = "10.0.0.42:5984"
	SynchedThreshold = time.Hour * 24 * 30 // a month

	AdminNames = "admin"

	AdminAccess   = "_admin"
	OwnerAccess   = "owner"
	ManagerAccess = "manager"
	ReaderAccess  = "reader"
)

//Public variables definitions
var (
	UsingForeignDb = false

	DbAccount string
)

func init() {
	pwd, err := ioutil.ReadFile("./install/pwd")
	if err != nil {
		panic(err)
	}
	if pwd[len(pwd)-1] == '\n' {
		pwd = pwd[:len(pwd)-1]
	}
	DbAccount = "admin:" + string(pwd)
}
