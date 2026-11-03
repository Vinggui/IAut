package db

import (
	"time"

	"github.com/Vinggui/iaut-center/internal/settings"
	"github.com/go-kivik/kivik/v4"
)

const (
	//Random serial generator
	letterBytes   = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"
	letterIdxBits = 6                    // 6 bits to represent a letter index
	letterIdxMask = 1<<letterIdxBits - 1 // All 1-bits, as many as letterIdxBits
	letterIdxMax  = 63 / letterIdxBits   // # of letter indices fitting in 63 bits

	//Couch timeout
	localDBTimeout = time.Second * 5
)

var (
	//Couch members
	admins = kivik.Members{
		Names: []string{settings.AdminNames},
		Roles: []string{settings.AdminAccess},
	}
	allMembers = kivik.Members{
		Roles: []string{
			settings.OwnerAccess,
			settings.ManagerAccess,
			settings.ReaderAccess,
		},
	}
	ownerMembers = kivik.Members{
		Roles: []string{
			settings.OwnerAccess,
		},
	}
	managerMembers = kivik.Members{
		Roles: []string{
			settings.OwnerAccess,
			settings.ManagerAccess,
		},
	}

	//Default security options
	defaultSecurity = &kivik.Security{
		Admins:  admins,
		Members: allMembers,
	}
	highSecurity = &kivik.Security{
		Admins:  admins,
		Members: admins,
	}
	ownerSecurity = &kivik.Security{
		Admins:  admins,
		Members: ownerMembers,
	}
	managerSecurity = &kivik.Security{
		Admins:  admins,
		Members: managerMembers,
	}
	noSecurity = &kivik.Security{
		Admins:  admins,
		Members: kivik.Members{},
	}
)
