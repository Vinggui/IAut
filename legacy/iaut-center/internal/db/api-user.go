/*
Package db provides all database functions to store information into
the local database.*/
package db

import (
	"github.com/Vinggui/iaut-center/internal/settings"
	"github.com/Vinggui/iaut-center/internal/signals"
	"github.com/go-kivik/kivik/v4"
	log "github.com/sirupsen/logrus"
)

/*
CreateNewLocalUser inserts a new user to the local database, which is useful only for
local access (does not create a user on the web database).
*/
func CreateNewLocalUser(userName string, pwd string, fullName string) {
	user := User{
		ID:        kivik.UserPrefix + userName,
		Type:      "user",
		Pwd:       pwd,
		Name:      userName,
		Roles:     []string{},
		PwdScheme: "pbkdf2",
	}
	user.SignRegistry("userName")

	defer dbErrorHandler("creating new local user")
	err := SetDoc(UsersDB, kivik.UserPrefix+userName, user)
	if err != nil {
		log.Error(err)
		return
	}
	// foreignDbConfig.Rev = rev
}

func verifyOwnerUsers() {
	usersDB := retrieveDatabase(UsersDB)
	if usersDB == nil {
		log.Fatal(ErrDatabaseName)
	}

	//Check for present owner account
	hasOwnerAccount := false
	GetAllDocs(UsersDB, func(rows DocList) {
		for rows.Next() {
			oldUser := &User{}
			if err := rows.ScanDoc(oldUser); err != nil {
				log.Fatal(err)
			}
			if findRole(oldUser.Roles, settings.OwnerAccess) {
				hasOwnerAccount = true
				return
			}
		}
	})
	if hasOwnerAccount {
		usersDB.SetSecurity(signals.GetContext(), ownerSecurity)
		log.Debug("Owner account already exists")
		return
	}

	//NO owner found!
	log.Warn("Waiting for new user to create an account")
	//Open for new owner accounts
	usersDB.SetSecurity(signals.GetContext(), noSecurity)

	doc := &User{}
	isWaitingOwner := true
	for isWaitingOwner {
		watcher, err := client.DBUpdates(signals.GetContext())
		if err != nil {
			log.Fatal(err)
		}

		if watcher.Next() {
			// Watch only for UsersBD
			if watcher.DBName() == UsersDB {
				GetAllDocs(UsersDB, func(rows DocList) {
					for rows.Next() {
						doc = &User{}
						if err = rows.ScanDoc(doc); err != nil {
							log.Fatal(err)
						}
						if doc.Type == "user" && len(doc.Roles) == 0 {
							//User was created!
							log.Infof("New user created, the owner is \"%s\"", doc.DisplayName)
							isWaitingOwner = false
							break
						}
					}
				})
			}
		}

		watcher.Close()
		err = watcher.Err()
		if err != nil {
			panic(err)
		}
	}
	if doc.Type != "user" {
		panic("Expected doc is not a user!")
	}

	//Set this user as owner and change _users database security
	doc.Roles = []string{settings.OwnerAccess}
	err := UpdateDoc(UsersDB, doc)
	if err != nil {
		panic(err)
	}

	usersDB.SetSecurity(signals.GetContext(), defaultSecurity)
	log.Debug("Owner founder routine complete")
}

func findRole(slice []string, val string) bool {
	for _, item := range slice {
		if item == val {
			return true
		}
	}
	return false
}
