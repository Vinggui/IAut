package fdb

import (
	"time"

	"github.com/Vinggui/iaut-center/internal/db"
)

//Credentials stores google ids.
type Credentials struct {
	Serial     string `json:"serial"`
	LoginToken string `json:"loginToken,omitempty"`
}

//ForeignDbConfigs stores the configuration to access a foreign database.
type ForeignDbConfigs struct {
	db.LocalDBFields
	ID                string    `json:"identification"`
	Serial            string    `json:"serial,omitempty"`
	Token             string    `json:"token,omitempty"`
	OwnerRefreshToken string    `json:"owner_refresh_token,omitempty"`
	IsActive          bool      `json:"isActive"`
	LastSynch         time.Time `json:"lastSynch"`
}

//ForeignDBFields wrapper for the functions and fields that foreign db needs
type ForeignDBFields struct {
}
