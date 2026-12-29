// Unit tests for the pure launcher helpers (launch.go). Host-agnostic:
// expectations are built with filepath.Join, so `go test ./...` passes on
// linux CI runners and on Windows alike.
package main

import (
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

// runMainVariable makes the test binary run the launcher's main instead of
// its tests, the helper-process pattern of the os/exec tests, so a test can
// run main in a child and read its stderr and exit code.
const runMainVariable = "LIBREDB_LAUNCHER_TEST_RUN_MAIN"

func TestMain(m *testing.M) {
	if os.Getenv(runMainVariable) == "1" {
		main()
		os.Exit(0)
	}
	os.Exit(m.Run())
}

func TestResolveLaunchPaths(t *testing.T) {
	paths := resolveLaunchPaths(filepath.Join("C:", "pkg"))
	if want := filepath.Join("C:", "pkg", "node", "node.exe"); paths.Node != want {
		t.Errorf("Node = %q, want %q", paths.Node, want)
	}
	if want := filepath.Join("C:", "pkg", "server.js"); paths.Server != want {
		t.Errorf("Server = %q, want %q", paths.Server, want)
	}
	if want := filepath.Join("C:", "pkg", "providers"); paths.Providers != want {
		t.Errorf("Providers = %q, want %q", paths.Providers, want)
	}
}

// testProviders stands in for resolveLaunchPaths(exeDir).Providers.
var testProviders = filepath.Join("C:", "pkg", "providers")

// The launcher always names the payload's bundled providers directory: main
// has refused a preset before launcherEnv runs (docs/DISTRIBUTION.md,
// "Bundled providers directory").
func TestLauncherEnvPointsBundledProvidersAtThePayload(t *testing.T) {
	env := launcherEnv([]string{"PATH=x"}, testProviders)
	if last := lastValue(t, env, "LIBREDB_BUNDLED_PROVIDERS_DIR"); last != testProviders {
		t.Errorf("LIBREDB_BUNDLED_PROVIDERS_DIR = %q, want the payload's %q", last, testProviders)
	}
	if count := countKey(env, "LIBREDB_BUNDLED_PROVIDERS_DIR"); count != 1 {
		t.Errorf("LIBREDB_BUNDLED_PROVIDERS_DIR appears %d times, want once", count)
	}
}

// Presence decides, in any letter case, since Windows environment names
// ignore it, and the empty value is refused too.
func TestRefusesBundledProvidersPresetInAnyLetterCase(t *testing.T) {
	for _, preset := range []string{"LIBREDB_BUNDLED_PROVIDERS_DIR=x", "libredb_bundled_providers_dir=x", "LIBREDB_BUNDLED_PROVIDERS_DIR="} {
		if !refusesBundledProviders([]string{"PATH=x", preset}) {
			t.Errorf("refusesBundledProviders with %q = false, want true", preset)
		}
	}
	if refusesBundledProviders([]string{"PATH=x", "STORAGE_SQLITE_PATH=y"}) {
		t.Errorf("refusesBundledProviders without the variable = true, want false")
	}
}

func TestEnvValueIsCaseInsensitive(t *testing.T) {
	environ := []string{"storage_sqlite_path=D:\\data\\s.db", "FOO=bar"}
	value, ok := envValue(environ, "STORAGE_SQLITE_PATH")
	if !ok || value != "D:\\data\\s.db" {
		t.Errorf("envValue = %q, %v; want the case-insensitive match", value, ok)
	}
	if _, ok := envValue(environ, "MISSING"); ok {
		t.Error("envValue found a key that is not set")
	}
	// A bare "=..." entry (cmd.exe drive-cwd entries look like "=C:=...")
	// must never match.
	if _, ok := envValue([]string{"=C:=C:\\x"}, ""); ok {
		t.Error("envValue matched an empty key")
	}
	// Duplicate keys: the LAST entry wins, matching os/exec's rule.
	if value, _ := envValue([]string{"FOO=first", "FOO=second"}, "FOO"); value != "second" {
		t.Errorf("envValue duplicate = %q, want the last entry", value)
	}
}

func TestLauncherEnvBindsLoopbackByDefault(t *testing.T) {
	env := launcherEnv([]string{"HOSTNAME=container-1234", "LOCALAPPDATA=" + filepath.Join("C:", "Users", "u", "AppData", "Local")}, testProviders)
	// The override is appended AFTER the inherited entries, so it wins the
	// os/exec last-duplicate-wins rule.
	last := lastValue(t, env, "HOSTNAME")
	if last != "127.0.0.1" {
		t.Errorf("HOSTNAME override = %q, want 127.0.0.1 (an inherited HOSTNAME must never leak into the bind address)", last)
	}
}

func TestLauncherEnvHonoursLibredbBind(t *testing.T) {
	env := launcherEnv([]string{"LIBREDB_BIND=0.0.0.0"}, testProviders)
	if last := lastValue(t, env, "HOSTNAME"); last != "0.0.0.0" {
		t.Errorf("HOSTNAME = %q, want the LIBREDB_BIND opt-in 0.0.0.0", last)
	}
}

func TestLauncherEnvDefaultsStorageUnderLocalAppData(t *testing.T) {
	localAppData := filepath.Join("C:", "Users", "u", "AppData", "Local")
	env := launcherEnv([]string{"LOCALAPPDATA=" + localAppData}, testProviders)
	want := filepath.Join(localAppData, "LibreDB", "Studio", "libredb-storage.db")
	if last := lastValue(t, env, "STORAGE_SQLITE_PATH"); last != want {
		t.Errorf("STORAGE_SQLITE_PATH = %q, want %q", last, want)
	}
}

func TestLauncherEnvKeepsPresetStoragePath(t *testing.T) {
	env := launcherEnv([]string{"STORAGE_SQLITE_PATH=D:\\custom\\s.db", "LOCALAPPDATA=C:\\lad"}, testProviders)
	if count := countKey(env, "STORAGE_SQLITE_PATH"); count != 1 {
		t.Errorf("STORAGE_SQLITE_PATH appears %d times, want the single preset entry", count)
	}
}

func TestLauncherEnvTreatsEmptyPresetsAsUnset(t *testing.T) {
	// Parity with packaging/linux/libredb-studio's ${VAR:-} handling: an
	// inherited-but-empty value must not suppress the zero-config defaults
	// (the server would fall back to ./data inside the install tree).
	localAppData := filepath.Join("C:", "Users", "u", "AppData", "Local")
	env := launcherEnv([]string{"STORAGE_SQLITE_PATH=", "NODE_ENV=", "LOCALAPPDATA=" + localAppData}, testProviders)
	wantStorage := filepath.Join(localAppData, "LibreDB", "Studio", "libredb-storage.db")
	if last := lastValue(t, env, "STORAGE_SQLITE_PATH"); last != wantStorage {
		t.Errorf("STORAGE_SQLITE_PATH = %q, want the default %q despite the empty preset", last, wantStorage)
	}
	if last := lastValue(t, env, "NODE_ENV"); last != "production" {
		t.Errorf("NODE_ENV = %q, want production despite the empty preset", last)
	}
}

func TestLauncherEnvGivesAnAdministratorFullFileAccessUnlessTheOperatorChose(t *testing.T) {
	for environ, want := range map[string]string{"": "full", "LIBREDB_ADMIN_FILE_ACCESS=": "full", "LIBREDB_ADMIN_FILE_ACCESS=database": "database"} {
		if got := lastValue(t, launcherEnv([]string{environ}, testProviders), "LIBREDB_ADMIN_FILE_ACCESS"); got != want {
			t.Errorf("%q: %q, want %q", environ, got, want)
		}
	}
}

func TestLauncherEnvKeepsItsDataInTheStorageFile(t *testing.T) {
	localAppData := "LOCALAPPDATA=" + filepath.Join("C:", "Users", "u", "AppData", "Local")
	const onServer = "STORAGE_PROVIDER=sqlite"
	cases := []struct {
		name    string
		environ []string
		want    string
	}{
		{"unset", []string{localAppData}, onServer},
		{"empty", []string{"STORAGE_PROVIDER=", localAppData}, onServer},
		{"only a storage path", []string{"STORAGE_SQLITE_PATH=D:\\custom\\s.db"}, onServer},
		{"local", []string{"STORAGE_PROVIDER=local", localAppData}, "STORAGE_PROVIDER=local"},
		{"postgres", []string{"STORAGE_PROVIDER=postgres", localAppData}, "STORAGE_PROVIDER=postgres"},
	}
	for _, c := range cases {
		if last := "STORAGE_PROVIDER=" + lastValue(t, launcherEnv(c.environ, testProviders), "STORAGE_PROVIDER"); last != c.want {
			t.Errorf("%s: %q, want %q", c.name, last, c.want)
		}
	}
	// Windows ignores the letter case of a name, so this one is the operator's choice too.
	if count := countKey(launcherEnv([]string{"storage_provider=local", localAppData}, testProviders), "STORAGE_PROVIDER"); count != 0 {
		t.Error("STORAGE_PROVIDER was added beside the operator's storage_provider")
	}
}

func TestLauncherEnvFallsBackToUserProfile(t *testing.T) {
	profile := filepath.Join("C:", "Users", "u")
	env := launcherEnv([]string{"USERPROFILE=" + profile}, testProviders)
	want := filepath.Join(profile, "AppData", "Local", "LibreDB", "Studio", "libredb-storage.db")
	if last := lastValue(t, env, "STORAGE_SQLITE_PATH"); last != want {
		t.Errorf("STORAGE_SQLITE_PATH = %q, want the USERPROFILE-derived %q", last, want)
	}
}

func TestLauncherEnvSkipsStorageWhenUnresolvable(t *testing.T) {
	env := launcherEnv([]string{"PATH=x"}, testProviders)
	if count := countKey(env, "STORAGE_SQLITE_PATH"); count != 0 {
		t.Error("STORAGE_SQLITE_PATH must stay unset when no LOCALAPPDATA/USERPROFILE exists (server falls back to ./data)")
	}
	if count := countKey(env, "STORAGE_PROVIDER"); count != 0 {
		t.Error("STORAGE_PROVIDER must stay unset with it (the store would lie in the install directory)")
	}
	if count := countKey(env, "WORKFLOW_LOCAL_DATA_DIR"); count != 0 {
		t.Error("WORKFLOW_LOCAL_DATA_DIR must stay unset with it (server falls back to ./.workflow-data)")
	}
}

// The agent's run history lies beside the storage database, wherever that is,
// so an upgrade or reinstall keeps it as well.
func TestLauncherEnvKeepsTheRunHistoryBesideTheStorage(t *testing.T) {
	localAppData := filepath.Join("C:", "Users", "u", "AppData", "Local")
	elsewhere := filepath.Join("D:", "studio")
	cases := []struct {
		name    string
		environ []string
		want    string
	}{
		{"default storage", []string{"LOCALAPPDATA=" + localAppData}, filepath.Join(localAppData, "LibreDB", "Studio", "workflow-data")},
		{"operator's storage", []string{"STORAGE_SQLITE_PATH=" + filepath.Join(elsewhere, "s.db")}, filepath.Join(elsewhere, "workflow-data")},
		{"empty preset", []string{"WORKFLOW_LOCAL_DATA_DIR=", "LOCALAPPDATA=" + localAppData}, filepath.Join(localAppData, "LibreDB", "Studio", "workflow-data")},
		{"operator's own", []string{"WORKFLOW_LOCAL_DATA_DIR=" + elsewhere, "LOCALAPPDATA=" + localAppData}, elsewhere},
	}
	for _, c := range cases {
		if last := lastValue(t, launcherEnv(c.environ, testProviders), "WORKFLOW_LOCAL_DATA_DIR"); last != c.want {
			t.Errorf("%s: WORKFLOW_LOCAL_DATA_DIR = %q, want %q", c.name, last, c.want)
		}
	}
}

func TestLauncherEnvDefaultsNodeEnv(t *testing.T) {
	if last := lastValue(t, launcherEnv(nil, testProviders), "NODE_ENV"); last != "production" {
		t.Errorf("NODE_ENV = %q, want production", last)
	}
	env := launcherEnv([]string{"NODE_ENV=development"}, testProviders)
	if count := countKey(env, "NODE_ENV"); count != 1 {
		t.Error("a preset NODE_ENV must not be overridden")
	}
}

// The launcher adds only the variables its docblock names: every other
// variable reaches the server as the environment gives it, or not at all.
func TestLauncherEnvAddsOnlyItsOwnVariables(t *testing.T) {
	environ := []string{"PATH=x", "LOCALAPPDATA=" + filepath.Join("C:", "lad")}
	env := launcherEnv(environ, testProviders)
	added := []string{}
	for _, entry := range env[len(environ):] {
		added = append(added, entry[:strings.Index(entry, "=")])
	}
	want := []string{"HOSTNAME", "STORAGE_SQLITE_PATH", "STORAGE_PROVIDER", "LIBREDB_ADMIN_FILE_ACCESS", "WORKFLOW_LOCAL_DATA_DIR", "LIBREDB_BUNDLED_PROVIDERS_DIR", "NODE_ENV", "NEXT_MANUAL_SIG_HANDLE", "NODE_OPTIONS"}
	if !slices.Equal(added, want) {
		t.Errorf("launcherEnv added %v, want %v", added, want)
	}
}

// V8's young generation is capped at 8 MB semi-spaces (#3532): the flag
// comes first and an operator's own NODE_OPTIONS, in any letter case,
// follows it, so their options are kept and their own value of the flag wins.
func TestLauncherEnvCapsTheYoungGeneration(t *testing.T) {
	cases := []struct {
		name    string
		environ []string
		want    string
	}{
		{"unset", []string{"PATH=x"}, "--max-semi-space-size=8"},
		{"empty", []string{"NODE_OPTIONS="}, "--max-semi-space-size=8"},
		{"operator's own", []string{"NODE_OPTIONS=--max-semi-space-size=16 --no-warnings"}, "--max-semi-space-size=8 --max-semi-space-size=16 --no-warnings"},
		{"another letter case", []string{"node_options=--no-warnings"}, "--max-semi-space-size=8 --no-warnings"},
	}
	for _, c := range cases {
		if last := lastValue(t, launcherEnv(c.environ, testProviders), "NODE_OPTIONS"); last != c.want {
			t.Errorf("%s: NODE_OPTIONS = %q, want %q", c.name, last, c.want)
		}
	}
}

func TestLauncherEnvPreservesInheritedEntries(t *testing.T) {
	env := launcherEnv([]string{"JWT_SECRET=abc", "PORT=3900"}, testProviders)
	if !slices.Contains(env, "JWT_SECRET=abc") || !slices.Contains(env, "PORT=3900") {
		t.Error("inherited environment entries must pass through untouched")
	}
}

func TestDefaultStoragePathEmptyInput(t *testing.T) {
	if got := defaultStoragePath(""); got != "" {
		t.Errorf("defaultStoragePath(\"\") = %q, want \"\"", got)
	}
}

// lastValue returns the value of the LAST entry for key - the one os/exec
// hands to the child under its duplicate-key rule.
func lastValue(t *testing.T, environ []string, key string) string {
	t.Helper()
	value := ""
	found := false
	for _, entry := range environ {
		if len(entry) > len(key)+1 && entry[:len(key)] == key && entry[len(key)] == '=' {
			value = entry[len(key)+1:]
			found = true
		}
	}
	if !found {
		t.Fatalf("no %s entry in %v", key, environ)
	}
	return value
}

func countKey(environ []string, key string) int {
	count := 0
	for _, entry := range environ {
		if len(entry) > len(key)+1 && entry[:len(key)] == key && entry[len(key)] == '=' {
			count++
		}
	}
	return count
}

func TestLauncherEnvGivesStudioTheExit(t *testing.T) {
	env := launcherEnv([]string{"PATH=x"}, testProviders)
	if last := lastValue(t, env, "NEXT_MANUAL_SIG_HANDLE"); last != "true" {
		t.Errorf("NEXT_MANUAL_SIG_HANDLE = %q, want true for the bundled Node.js", last)
	}
}

// An operator's value is kept as given in any letter case, the empty one included: it
// leaves the exit to Next.js's handler (docs/DISTRIBUTION.md, "Stopping the server").
func TestLauncherEnvKeepsAPresetManualSignalHandling(t *testing.T) {
	for _, preset := range []string{"NEXT_MANUAL_SIG_HANDLE=", "next_manual_sig_handle=", "NEXT_MANUAL_SIG_HANDLE=1"} {
		env := launcherEnv([]string{preset}, testProviders)
		if slices.Contains(env, "NEXT_MANUAL_SIG_HANDLE=true") {
			t.Errorf("preset %q: the launcher added NEXT_MANUAL_SIG_HANDLE=true in %v", preset, env)
		}
		want := preset[len("NEXT_MANUAL_SIG_HANDLE="):]
		if value, ok := envValue(env, "NEXT_MANUAL_SIG_HANDLE"); !ok || value != want {
			t.Errorf("preset %q: NEXT_MANUAL_SIG_HANDLE = %q (found %v), want %q", preset, value, ok, want)
		}
	}
}

func TestLauncherRefusesProvidersSubcommand(t *testing.T) {
	for _, args := range [][]string{{"providers", "lock", "--dir", "x"}, {"providers"}, {"providers", "--help"}} {
		if !refusesProviders(args) {
			t.Errorf("refusesProviders(%q) = false, want true", args)
		}
	}
	for _, args := range [][]string{{}, {"lock"}, {"--providers"}, {"Providers"}, {"--x", "providers"}} {
		if refusesProviders(args) {
			t.Errorf("refusesProviders(%q) = true, want false: only an exact first argument is refused", args)
		}
	}
	want := "libredb-studio: this install does not run providers lock; run npx @libredb/studio providers lock --dir <absolute directory>, or libredb-studio providers lock --dir <absolute directory> in a LibreDB Studio container image."
	if providersRefusal != want {
		t.Errorf("providersRefusal = %q, want %q", providersRefusal, want)
	}
}

// The test binary has no payload beside it, so a main that reached the
// payload check would print the "not found" line and exit 1; the refusal
// must come first, exit 2, and start nothing.
func TestLauncherMainRefusesProvidersBeforeThePayload(t *testing.T) {
	cmd := exec.Command(os.Args[0], "providers", "lock", "--dir", "x")
	cmd.Env = append(os.Environ(), runMainVariable+"=1")
	var stdout, stderr strings.Builder
	cmd.Stdout, cmd.Stderr = &stdout, &stderr
	err := cmd.Run()
	var exitErr *exec.ExitError
	if !errors.As(err, &exitErr) {
		t.Fatalf("main answered %v, want an exit error; stderr %q", err, stderr.String())
	}
	if code := exitErr.ExitCode(); code != 2 {
		t.Errorf("exit code = %d, want 2; stderr %q", code, stderr.String())
	}
	// Fprintln writes "\n" on every platform, Windows included.
	if got := stderr.String(); got != providersRefusal+"\n" {
		t.Errorf("stderr = %q, want the refusal sentence alone", got)
	}
	if got := stdout.String(); got != "" {
		t.Errorf("stdout = %q, want nothing", got)
	}
}

// The test binary has no payload beside it, so a main that reached the
// payload check would print the "not found" line, also exit 1; the refusal
// must come first, alone on stderr, and start nothing.
func TestLauncherMainRefusesAPresetBundledProvidersDirectoryBeforeThePayload(t *testing.T) {
	cmd := exec.Command(os.Args[0])
	cmd.Env = append(os.Environ(), runMainVariable+"=1", "LIBREDB_BUNDLED_PROVIDERS_DIR="+filepath.Join("D:", "own", "providers"))
	var stdout, stderr strings.Builder
	cmd.Stdout, cmd.Stderr = &stdout, &stderr
	err := cmd.Run()
	var exitErr *exec.ExitError
	if !errors.As(err, &exitErr) {
		t.Fatalf("main answered %v, want an exit error; stderr %q", err, stderr.String())
	}
	if code := exitErr.ExitCode(); code != 1 {
		t.Errorf("exit code = %d, want 1; stderr %q", code, stderr.String())
	}
	// Fprintln writes "\n" on every platform, Windows included.
	if got := stderr.String(); got != bundledProvidersRefusal+"\n" {
		t.Errorf("stderr = %q, want the refusal sentence alone", got)
	}
	if got := stdout.String(); got != "" {
		t.Errorf("stdout = %q, want nothing", got)
	}
}
