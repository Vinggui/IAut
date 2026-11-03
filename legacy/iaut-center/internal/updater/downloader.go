/*Package updater provides functions to update files in the system.
 */
package updater

import (
	"archive/zip"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/dustin/go-humanize"
)

// WriteCounter counts the number of bytes written to it.
type WriteCounter struct {
	Partial uint64
	Total   uint64
}

//Write substitutes the writing function
func (wc *WriteCounter) Write(p []byte) (int, error) {
	n := len(p)
	wc.Partial += uint64(n)
	wc.PrintProgress()
	return n, nil
}

// PrintProgress prints the line showing the progress number.
func (wc WriteCounter) PrintProgress() {
	// Clear the line by using a character return to go back to the start and remove
	// the remaining characters by filling it with spaces
	fmt.Printf("\r%s", strings.Repeat(" ", 35))

	//Transform to percentage
	if wc.Total > 0 {
		percent := (100 * wc.Partial) / wc.Total
		downloadBar := strings.Repeat("#", int(percent/2))
		downloadBar += strings.Repeat(" ", 50-int(percent/2))
		fmt.Printf("\rDownloading |%s| %d%%(%s) complete", downloadBar, percent, humanize.Bytes(wc.Partial))
	} else {
		fmt.Printf("\rDownloading... (%s) complete", humanize.Bytes(wc.Partial))
	}
}

// DownloadFile will download a url to a local file without storing all in memory.
func DownloadFile(filepath string, url string) error {
	out, err := os.Create(filepath + ".tmp")
	if err != nil {
		return err
	}

	resp, err := http.Head(url)
	if err != nil {
		out.Close()
		return err
	}
	if resp.StatusCode != http.StatusOK {
		out.Close()
		return err
	}
	fileSize, _ := strconv.Atoi(resp.Header.Get("Content-Length"))

	// Get the data
	resp, err = http.Get(url)
	if err != nil {
		out.Close()
		return err
	}
	defer resp.Body.Close()

	// Create our progress reporter and pass it to be used alongside our writer
	counter := &WriteCounter{Total: uint64(fileSize)}
	if _, err = io.Copy(out, io.TeeReader(resp.Body, counter)); err != nil {
		out.Close()
		return err
	}

	// The progress use the same line so print a new line once it's finished downloading
	fmt.Print("\n")

	// Close the file without defer so it can happen before Rename()
	out.Close()

	if err = os.Rename(filepath+".tmp", filepath); err != nil {
		return err
	}
	return nil
}

// Unzip will decompress a zip archive, moving all files and folders
// within the zip file (parameter 1) to an output directory (parameter 2).
func Unzip(src string, dest string) ([]string, error) {
	var filenames []string

	r, err := zip.OpenReader(src)
	if err != nil {
		return filenames, err
	}
	defer r.Close()

	for _, f := range r.File {

		// Store filename/path for returning and using later on
		fpath := filepath.Join(dest, f.Name)

		// Check for ZipSlip. More Info: http://bit.ly/2MsjAWE
		if !strings.HasPrefix(fpath, filepath.Clean(dest)+string(os.PathSeparator)) {
			return filenames, fmt.Errorf("%s: illegal file path", fpath)
		}

		filenames = append(filenames, fpath)

		if f.FileInfo().IsDir() {
			// Make Folder
			os.MkdirAll(fpath, os.ModePerm)
			continue
		}

		// Make File
		if err = os.MkdirAll(filepath.Dir(fpath), os.ModePerm); err != nil {
			return filenames, err
		}

		outFile, err := os.OpenFile(fpath, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, f.Mode())
		if err != nil {
			return filenames, err
		}

		rc, err := f.Open()
		if err != nil {
			return filenames, err
		}

		_, err = io.Copy(outFile, rc)

		// Close the file without defer to close before next iteration of loop
		outFile.Close()
		rc.Close()

		if err != nil {
			return filenames, err
		}
	}
	return filenames, nil
}
