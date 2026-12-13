package api

import (
	"net/http"
	"strings"

	"github.com/Vinggui/iaut/internal/auth"
)

func (s *Server) listRuleFolders(w http.ResponseWriter, r *http.Request, _ *auth.Principal) {
	folders, err := s.st.ListRuleFolders(r.Context())
	if err != nil {
		fail(w, 500, "internal error")
		return
	}
	write(w, 200, folders)
}

func folderName(w http.ResponseWriter, r *http.Request) (string, bool) {
	var in struct {
		Name string `json:"name"`
	}
	if !decode(w, r, &in) {
		return "", false
	}
	name := strings.TrimSpace(in.Name)
	if name == "" || len(name) > 80 {
		fail(w, 400, "name is required (max 80 bytes)")
		return "", false
	}
	return name, true
}

func (s *Server) createRuleFolder(w http.ResponseWriter, r *http.Request, p *auth.Principal) {
	name, ok := folderName(w, r)
	if !ok {
		return
	}
	folder, err := s.st.CreateRuleFolder(r.Context(), name)
	if err != nil {
		storeErr(w, err)
		return
	}
	s.st.Audit(r.Context(), p.User.ID, "rule_folder.create", folder.ID, name)
	write(w, 201, folder)
}

func (s *Server) renameRuleFolder(w http.ResponseWriter, r *http.Request, p *auth.Principal) {
	name, ok := folderName(w, r)
	if !ok {
		return
	}
	folder, err := s.st.RenameRuleFolder(r.Context(), r.PathValue("id"), name)
	if err != nil {
		storeErr(w, err)
		return
	}
	s.st.Audit(r.Context(), p.User.ID, "rule_folder.rename", folder.ID, name)
	write(w, 200, folder)
}

func (s *Server) deleteRuleFolder(w http.ResponseWriter, r *http.Request, p *auth.Principal) {
	id := r.PathValue("id")
	if err := s.st.DeleteRuleFolder(r.Context(), id); err != nil {
		storeErr(w, err)
		return
	}
	s.st.Audit(r.Context(), p.User.ID, "rule_folder.delete", id, "")
	w.WriteHeader(204)
}

func (s *Server) setRuleFolder(w http.ResponseWriter, r *http.Request, p *auth.Principal) {
	var in struct {
		FolderID *string `json:"folderId"`
	}
	if !decode(w, r, &in) {
		return
	}
	if in.FolderID == nil {
		fail(w, 400, "folderId is required")
		return
	}
	id := r.PathValue("id")
	if err := s.st.SetRuleFolder(r.Context(), id, *in.FolderID); err != nil {
		storeErr(w, err)
		return
	}
	s.st.Audit(r.Context(), p.User.ID, "rule_folder.move", id, *in.FolderID)
	w.WriteHeader(204)
}
