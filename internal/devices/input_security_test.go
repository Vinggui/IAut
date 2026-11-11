package devices

import (
	"testing"

	driverv1 "github.com/Vinggui/iaut/api/gen/iaut/driver/v1"
)

func TestDriverInputSecurityDefaultsAndWritableSuggestion(t *testing.T) {
	for _, level := range []int{0, 1, 2, 3, 99} {
		d := convert("driver", &driverv1.Device{Id: "device",
			Inputs:  []*driverv1.IO{{Id: "power", AiSecurityLevel: driverv1.IO_AI_SECURITY_LEVEL_HIGH}},
			Outputs: []*driverv1.IO{{Id: "power", AiSecurityLevel: driverv1.IO_AiSecurityLevel(level)}},
		})
		io := d.IOs[0]
		if len(d.IOs) != 1 || !io.Writable || io.AISecurityLevel != NormalizeAISecurity(level) || io.AISuggestedLevel != io.AISecurityLevel {
			t.Fatalf("level=%d io=%+v", level, io)
		}
	}
}
