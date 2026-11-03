package db

import "time"

type registry struct {
	CreatedAt time.Time `json:"createdAt"`
	CreatedBy string    `json:"createdBy"`
	UpdatedAt time.Time `json:"updatedAt"`
	UpdatedBy string    `json:"updatedBy"`
}

//LocalDBFields wrapper for the functions and fields that local db needs
type LocalDBFields struct {
	LocalID  string   `json:"_id,omitempty"`
	Rev      string   `json:"_rev,omitempty"`
	Registry registry `json:"registry"`
}

//GetLocalParams return us our necessary parameters
func (l *LocalDBFields) GetLocalParams() *LocalDBFields {
	return l
}

/*SignRegistry determines the creating event
 */
func (l *LocalDBFields) SignRegistry(by string) {
	l.Registry.CreatedAt = time.Now()
	l.Registry.CreatedBy = by
	l.Registry.UpdatedAt = l.Registry.CreatedAt
	l.Registry.UpdatedBy = by
}

/*UpdateRegistry updates the document with a new signature
 */
func (l *LocalDBFields) UpdateRegistry(by string) {
	l.Registry.UpdatedAt = time.Now()
	l.Registry.UpdatedBy = by
}

/*GetLastUpdate updates the document with a new signature
 */
func (l *LocalDBFields) GetLastUpdate() (time.Time, string) {
	return l.Registry.UpdatedAt, l.Registry.UpdatedBy
}

/*ValidateRegistry return true if registry is correctly signed
 */
func (l *LocalDBFields) ValidateRegistry() bool {
	if l.Registry.UpdatedAt.Before(l.Registry.CreatedAt) {
		return false
	}
	return l.Registry.CreatedBy != "" && l.Registry.UpdatedBy != ""
}

/*
 DocumentChange struct provides an object to be passed to the executer module.
*/
type DocumentChange struct {
	LocalDBFields
	ChangeType DocChangeType `json:"updateRequest"`
	Collection string        `json:"collection"`
	ID         string        `json:"embeddedID"`
	Document   interface{}
}

//User struct provides a general informatin about users for the whole center system.
type User struct {
	LocalDBFields
	ID          string   `json:"identification,omitempty"`
	Type        string   `json:"type"`
	Pwd         string   `json:"password,omitempty"`
	Name        string   `json:"name"`
	PhotoURL    string   `json:"photoUrl,omitempty"`
	Birthday    string   `json:"birthday"`
	DisplayName string   `json:"displayName"`
	Roles       []string `json:"roles"`
	PwdScheme   string   `json:"password_scheme,omitempty"`
	Iterations  int      `json:"iterations,omitempty"`
	DerivedKey  string   `json:"derived_key,omitempty"`
	Salt        string   `json:"salt,omitempty"`
}

//DesignDoc hold the filed of a validator function
type DesignDoc struct {
	LocalDBFields
	Language  string `json:"language"`
	Validator string `json:"validate_doc_update"`
}
