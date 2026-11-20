package automation

import (
	"math"
	"strconv"
	"time"
	_ "time/tzdata"
)

func triggerTime(data map[string]string, now time.Time) (string, bool, bool) {
	kind := data["time"]
	if kind != "sunrise" && kind != "sunset" {
		return kind, false, true
	}
	if data["latitude"] == "" && data["longitude"] == "" {
		if kind == "sunrise" {
			return "06:00", true, true
		}
		return "18:00", true, true
	}
	lat, errLat := strconv.ParseFloat(data["latitude"], 64)
	lon, errLon := strconv.ParseFloat(data["longitude"], 64)
	if errLat != nil || errLon != nil || math.IsNaN(lat) || math.IsNaN(lon) ||
		math.IsInf(lat, 0) || math.IsInf(lon, 0) || math.Abs(lat) > 90 || math.Abs(lon) > 180 {
		return "", false, false
	}
	year, month, day := now.Date()
	base := time.Date(year, month, day, 0, 0, 0, 0, time.UTC)
	for offset := -1; offset <= 1; offset++ {
		event, ok := solarEvent(base.AddDate(0, 0, offset), lat, lon, kind == "sunrise")
		if !ok {
			continue
		}
		local := event.Round(time.Minute).In(now.Location())
		y, m, d := local.Date()
		if y == year && m == month && d == day {
			return local.Format("15:04"), false, true
		}
	}
	return "", false, false
}

// solarEvent uses solar declination and equation-of-time calculations in UTC.
func solarEvent(date time.Time, latitude, longitude float64, sunrise bool) (time.Time, bool) {
	const rad = math.Pi / 180
	minutes := 720.0 - 4*longitude
	for i := 0; i < 3; i++ {
		jd := float64(date.Unix())/86400 + 2440587.5 + minutes/1440
		t := (jd - 2451545) / 36525
		longitudeSun := math.Mod(280.46646+t*(36000.76983+t*0.0003032), 360) * rad
		anomaly := (357.52911 + t*(35999.05029-0.0001537*t)) * rad
		eccentricity := 0.016708634 - t*(0.000042037+0.0000001267*t)
		center := math.Sin(anomaly)*(1.914602-t*(0.004817+0.000014*t)) +
			math.Sin(2*anomaly)*(0.019993-0.000101*t) + math.Sin(3*anomaly)*0.000289
		omega := (125.04 - 1934.136*t) * rad
		apparent := longitudeSun + (center-0.00569-0.00478*math.Sin(omega))*rad
		obliquity := (23 + (26+(21.448-t*(46.815+t*(0.00059-t*0.001813)))/60)/60 + 0.00256*math.Cos(omega)) * rad
		decl := math.Asin(math.Sin(obliquity) * math.Sin(apparent))
		y := math.Pow(math.Tan(obliquity/2), 2)
		eq := 4 / rad * (y*math.Sin(2*longitudeSun) - 2*eccentricity*math.Sin(anomaly) +
			4*eccentricity*y*math.Sin(anomaly)*math.Cos(2*longitudeSun) -
			0.5*y*y*math.Sin(4*longitudeSun) - 1.25*eccentricity*eccentricity*math.Sin(2*anomaly))
		cosHour := (math.Cos(90.833*rad) - math.Sin(latitude*rad)*math.Sin(decl)) /
			(math.Cos(latitude*rad) * math.Cos(decl))
		if math.IsNaN(cosHour) || cosHour < -1 || cosHour > 1 {
			return time.Time{}, false
		}
		hour := math.Acos(cosHour) / rad
		if sunrise {
			hour = -hour
		}
		minutes = 720 - 4*longitude - eq + 4*hour
	}
	return date.Add(time.Duration(minutes * float64(time.Minute))), true
}
