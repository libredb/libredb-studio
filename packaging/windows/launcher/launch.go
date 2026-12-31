// Pure helpers for the Windows launcher (main.go) - the win32 sibling of
// packaging/linux/libredb-studio. Everything here is host-agnostic (built
// with filepath so the same assertions hold under `go test` on any OS) and
// covered by launch_test.go; main.go stays a thin composition.
package main

import (
	"path/filepath"
	"strings"
)

// providersRefusal is the one sentence the launcher prints for a first
// argument `providers`, the same sentence as packaging/linux/libredb-studio
// and the Homebrew wrapper: server.js ignores its arguments, so the lock
// command would start a second server here, and serving it waits for a
// providers directory of this channel's own.
const providersRefusal = "libredb-studio: this install does not run providers lock; run npx @libredb/studio providers lock --dir <absolute directory>, or libredb-studio providers lock --dir <absolute directory> in a LibreDB Studio container image."

// refusesProviders reports whether the launcher's arguments (os.Args[1:])
// name the providers command: an exact first argument `providers`, as the
// image wrapper matches it.
func refusesProviders(args []string) bool {
	return len(args) > 0 && args[0] == "providers"
}

// bundledProvidersRefusal is the one sentence the launcher prints, exit 1,
// when the environment it starts in already holds
// LIBREDB_BUNDLED_PROVIDERS_DIR: only Studio sets it (docs/DISTRIBUTION.md,
// "Bundled providers directory"). It is the npx launcher's
// BUNDLED_PROVIDERS_REFUSAL (bin/lib/launcher-utils.mjs), held equal by
// tests/unit/packaging-bundled-providers-dir.test.ts.
const bundledProvidersRefusal = "libredb-studio: LIBREDB_BUNDLED_PROVIDERS_DIR is set in the environment this launcher runs in, and only Studio sets it: this launcher sets it to the providers directory of its payload, so unset it (docs/DISTRIBUTION.md#bundled-providers-directory)."

// refusesBundledProviders reports whether the environment already holds
// LIBREDB_BUNDLED_PROVIDERS_DIR, in any letter case, the empty value
// included: presence decides, as in every other launcher.
func refusesBundledProviders(environ []string) bool {
	_, found := envValue(environ, "LIBREDB_BUNDLED_PROVIDERS_DIR")
	return found
}

// launchPaths are the payload files the launcher composes, resolved
// relative to the directory of the real executable (the zip root).
type launchPaths struct {
	Node      string // bundled private runtime: <exeDir>/node/node.exe
	Server    string // standalone Next.js server: <exeDir>/server.js
	Providers string // Studio's bundled providers directory: <exeDir>/providers
}

// resolveLaunchPaths maps the launcher's directory to the payload layout
// packed by scripts/lib/pack-standalone-zip.sh (flat zip, issue #114).
func resolveLaunchPaths(exeDir string) launchPaths {
	return launchPaths{
		Node:      filepath.Join(exeDir, "node", "node.exe"),
		Server:    filepath.Join(exeDir, "server.js"),
		Providers: filepath.Join(exeDir, "providers"),
	}
}

// envValue looks up a key in a "key=value" environ slice and returns the
// LAST match - the value os/exec hands to the child under its
// duplicate-key rule. Windows environment keys are case-insensitive, so
// the match is too - a user's `set storage_sqlite_path=...` must count as
// "already set".
func envValue(environ []string, key string) (string, bool) {
	value, found := "", false
	for _, entry := range environ {
		if eq := strings.IndexByte(entry, '='); eq > 0 && strings.EqualFold(entry[:eq], key) {
			value, found = entry[eq+1:], true
		}
	}
	return value, found
}

// defaultStoragePath is the zero-config server-side SQLite location:
// <localAppData>\LibreDB\Studio\libredb-storage.db. Returns "" when
// localAppData is unknown - the caller then leaves STORAGE_SQLITE_PATH
// unset and the server falls back to its relative ./data default.
func defaultStoragePath(localAppData string) string {
	if localAppData == "" {
		return ""
	}
	return filepath.Join(localAppData, "LibreDB", "Studio", "libredb-storage.db")
}

// resolveLocalAppData returns %LOCALAPPDATA%, falling back to the
// conventional <%USERPROFILE%>\AppData\Local when only USERPROFILE is set
// (os.UserCacheDir has no such fallback and just errors), or "" when
// neither is available.
func resolveLocalAppData(environ []string) string {
	if value, ok := envValue(environ, "LOCALAPPDATA"); ok && value != "" {
		return value
	}
	if profile, ok := envValue(environ, "USERPROFILE"); ok && profile != "" {
		return filepath.Join(profile, "AppData", "Local")
	}
	return ""
}

// launcherEnv builds the child environment. Appended entries win over
// inherited duplicates (os/exec: "only the last value in the slice for each
// duplicate key is used", case-insensitively deduped on Windows):
//   - HOSTNAME is ALWAYS overridden to LIBREDB_BIND or loopback - the
//     local-first bind contract of packaging/linux/libredb-studio (issue
//     #134): an inherited HOSTNAME (e.g. a container hostname) must never
//     silently become the server's bind address.
//   - STORAGE_SQLITE_PATH defaults under LOCALAPPDATA when unset, so the
//     zero-config first run can persist generated credentials outside the
//     (potentially read-only or replaced-on-upgrade) install directory.
//   - STORAGE_PROVIDER defaults to sqlite when unset, so an administrator can
//     change the settings on Admin, Settings; an operator's value, local
//     included, is kept. Without a storage path it stays unset, since the
//     store would then lie in the install directory.
//   - LIBREDB_ADMIN_FILE_ACCESS defaults to full when unset: the person who
//     starts it owns the files an administrator's SQL would reach. The
//     server's own default is the connection's own database.
//   - WORKFLOW_LOCAL_DATA_DIR, the agent's run history, defaults to
//     workflow-data beside that storage file, so an upgrade keeps it too.
//   - LIBREDB_BUNDLED_PROVIDERS_DIR is ALWAYS set to bundledProviders, the
//     payload's own providers directory (docs/DISTRIBUTION.md, "Bundled
//     providers directory"): main has refused a preset before this runs.
//   - NODE_ENV defaults to production (parity with the npx launcher).
//   - NEXT_MANUAL_SIG_HANDLE is set to true when the key is absent in any
//     letter case, so Studio's shutdown handler ends the bundled Node.js
//     server (docs/DISTRIBUTION.md, "Stopping the server"). Presence, not
//     emptiness: an operator's value is kept as given, and an empty one
//     leaves the exit to Next.js's handler. cmd.exe and PowerShell before
//     7.5 remove a variable set to the empty string, so an empty one
//     arrives only from a parent that keeps it, such as PowerShell 7.5 or
//     later.
//   - NODE_OPTIONS starts with --max-semi-space-size=8, which caps V8's
//     young generation that V8 otherwise grows to 64 MB or more at start-up
//     and after bursts of requests and keeps resident (#3532). An operator's
//     own NODE_OPTIONS, in any letter case and when non-empty, follows it,
//     so their other options are kept and their own value of the flag wins:
//     inside NODE_OPTIONS the last value wins.
func launcherEnv(environ []string, bundledProviders string) []string {
	env := append([]string(nil), environ...)

	bind := "127.0.0.1"
	if value, ok := envValue(environ, "LIBREDB_BIND"); ok && value != "" {
		bind = value
	}
	env = append(env, "HOSTNAME="+bind)

	// An inherited-but-EMPTY value counts as unset (parity with the Linux
	// wrapper's ${VAR:-} handling): the server treats "" as absent and would
	// otherwise fall back to ./data inside the install tree.
	if value, ok := envValue(environ, "STORAGE_SQLITE_PATH"); !ok || value == "" {
		if storage := defaultStoragePath(resolveLocalAppData(environ)); storage != "" {
			env = append(env, "STORAGE_SQLITE_PATH="+storage)
		}
	}
	if value, ok := envValue(environ, "STORAGE_PROVIDER"); !ok || value == "" {
		if storage, _ := envValue(env, "STORAGE_SQLITE_PATH"); storage != "" {
			env = append(env, "STORAGE_PROVIDER=sqlite")
		}
	}
	if value, ok := envValue(environ, "LIBREDB_ADMIN_FILE_ACCESS"); !ok || value == "" {
		env = append(env, "LIBREDB_ADMIN_FILE_ACCESS=full")
	}
	if value, ok := envValue(environ, "WORKFLOW_LOCAL_DATA_DIR"); !ok || value == "" {
		if storage, _ := envValue(env, "STORAGE_SQLITE_PATH"); storage != "" {
			env = append(env, "WORKFLOW_LOCAL_DATA_DIR="+filepath.Join(filepath.Dir(storage), "workflow-data"))
		}
	}

	env = append(env, "LIBREDB_BUNDLED_PROVIDERS_DIR="+bundledProviders)

	if value, ok := envValue(environ, "NODE_ENV"); !ok || value == "" {
		env = append(env, "NODE_ENV=production")
	}

	if _, ok := envValue(environ, "NEXT_MANUAL_SIG_HANDLE"); !ok {
		env = append(env, "NEXT_MANUAL_SIG_HANDLE=true")
	}

	nodeOptions := "--max-semi-space-size=8"
	if value, ok := envValue(environ, "NODE_OPTIONS"); ok && value != "" {
		nodeOptions += " " + value
	}
	env = append(env, "NODE_OPTIONS="+nodeOptions)
	return env
}
