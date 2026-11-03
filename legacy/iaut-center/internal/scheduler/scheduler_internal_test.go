package scheduler

import (
	"fmt"
	"testing"
)

func TestSetEntry(t *testing.T) {
	//Load all appointments and periodic appointments
	appt1 := Appointment{
		ID:          "12345567890",
		Name:        "teste",
		DeviceID:    "123123123",
		InputCode:   "84",
		ValueStart:  "42",
		ValueFinish: "21",
		Spec:        "0 5 * * * *", //"@doy [12/03 02/29] */10 32 14",
		Duration:    "",
		Period:      "5m",
		SpecType:    SchEvery,
		IsEnable:    true,
	}

	appt2 := appt1
	appt2.ID = ""

	appt3 := appt1
	appt3.Spec = ""

	appt4 := appt1
	appt4.Duration = "10s"

	entries := []struct {
		appmt    *Appointment
		expected error
	}{
		{&appt1, nil},
		{&appt2, ErrEntryNotFound},
		{&appt3, fmt.Errorf("empty spec string")},

		{&appt4, nil},
	}

	for index, e := range entries {
		defer func() {
			if errInterface := recover(); errInterface != nil {
				err := errInterface.(error)
				if err != e.expected &&
					err.Error() != e.expected.Error() {
					t.Errorf("%d =>\n\texpected \"%s\"\n\tgot \"%s\"", index+1, e.expected, err)
				}
			}
		}()
		setJob(e.appmt, startMark)
	}
}

// func BenchmarkParseAgenda(b *testing.B) {
