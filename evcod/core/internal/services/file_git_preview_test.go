package services

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestFileReadPreviewKinds(t *testing.T) {
	svc, _ := newTestServices(t)
	root := t.TempDir()
	mustWrite(t, filepath.Join(root, "README.md"), []byte("# Title\n"))
	mustWrite(t, filepath.Join(root, "logo.png"), []byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n'})
	mustWrite(t, filepath.Join(root, "notes.custom"), []byte("plain text but unsupported extension\n"))
	mustWrite(t, filepath.Join(root, "binary.txt"), []byte{'a', 0, 'b'})

	project, err := svc.Projects.Add("preview", root)
	if err != nil {
		t.Fatal(err)
	}

	text, err := svc.Files.Read(project.ID, "", "README.md")
	if err != nil {
		t.Fatal(err)
	}
	if text["previewKind"] != "text" || text["language"] != "markdown" || text["binary"] != false {
		t.Fatalf("unexpected text preview: %#v", text)
	}

	image, err := svc.Files.Read(project.ID, "", "logo.png")
	if err != nil {
		t.Fatal(err)
	}
	if image["previewKind"] != "image" || image["encoding"] != "base64" || image["mime"] != "image/png" {
		t.Fatalf("unexpected image preview: %#v", image)
	}

	unsupported, err := svc.Files.Read(project.ID, "", "notes.custom")
	if err != nil {
		t.Fatal(err)
	}
	if unsupported["previewKind"] != "unsupported" || unsupported["reason"] != "unsupported-file-type" || unsupported["content"] != "" {
		t.Fatalf("unexpected unsupported preview: %#v", unsupported)
	}

	binary, err := svc.Files.Read(project.ID, "", "binary.txt")
	if err != nil {
		t.Fatal(err)
	}
	if binary["previewKind"] != "unsupported" || binary["reason"] != "binary" || binary["binary"] != true {
		t.Fatalf("unexpected binary preview: %#v", binary)
	}
}

func TestGitDiffContentTextStates(t *testing.T) {
	svc, _ := newTestServices(t)
	root := t.TempDir()
	mustWrite(t, filepath.Join(root, "tracked.txt"), []byte("hello\n"))
	mustGit(t, root, "init")
	mustGit(t, root, "config", "user.email", "diff@example.test")
	mustGit(t, root, "config", "user.name", "Diff")
	mustGit(t, root, "add", "-A")
	mustGit(t, root, "commit", "-m", "initial")

	project, err := svc.Projects.Add("diff", root)
	if err != nil {
		t.Fatal(err)
	}

	mustWrite(t, filepath.Join(root, "tracked.txt"), []byte("hello\nworktree\n"))
	unstaged, err := svc.Git.DiffContent(project.ID, "", "tracked.txt", false)
	if err != nil {
		t.Fatal(err)
	}
	if unstaged["original"] != "hello\n" || unstaged["modified"] != "hello\nworktree\n" || unstaged["unsupported"] != false {
		t.Fatalf("unexpected unstaged diff content: %#v", unstaged)
	}

	mustGit(t, root, "add", "tracked.txt")
	staged, err := svc.Git.DiffContent(project.ID, "", "tracked.txt", true)
	if err != nil {
		t.Fatal(err)
	}
	if staged["original"] != "hello\n" || staged["modified"] != "hello\nworktree\n" || staged["staged"] != true {
		t.Fatalf("unexpected staged diff content: %#v", staged)
	}

	mustWrite(t, filepath.Join(root, "new.txt"), []byte("new file\n"))
	untracked, err := svc.Git.DiffContent(project.ID, "", "new.txt", false)
	if err != nil {
		t.Fatal(err)
	}
	if untracked["original"] != "" || untracked["modified"] != "new file\n" {
		t.Fatalf("unexpected untracked diff content: %#v", untracked)
	}

	mustGit(t, root, "restore", "--staged", "tracked.txt")
	if err := os.Remove(filepath.Join(root, "tracked.txt")); err != nil {
		t.Fatal(err)
	}
	deleted, err := svc.Git.DiffContent(project.ID, "", "tracked.txt", false)
	if err != nil {
		t.Fatal(err)
	}
	if deleted["original"] != "hello\n" || deleted["modified"] != "" {
		t.Fatalf("unexpected deleted diff content: %#v", deleted)
	}

	mustWrite(t, filepath.Join(root, "archive.bin"), []byte{0, 1, 2})
	binary, err := svc.Git.DiffContent(project.ID, "", "archive.bin", false)
	if err != nil {
		t.Fatal(err)
	}
	if binary["unsupported"] != true || binary["reason"] != "unsupported-file-type" {
		t.Fatalf("unexpected binary/unsupported diff content: %#v", binary)
	}
}

func mustWrite(t *testing.T, path string, data []byte) {
	t.Helper()
	if err := os.WriteFile(path, data, 0o644); err != nil {
		t.Fatal(err)
	}
}

func mustGit(t *testing.T, cwd string, args ...string) {
	t.Helper()
	if out, err := runGit(cwd, args...); err != nil {
		t.Fatalf("git %s failed: %v\n%s", strings.Join(args, " "), err, out)
	}
}
