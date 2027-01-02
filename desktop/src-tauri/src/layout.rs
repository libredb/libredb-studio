//! Where the shell finds the two things it ships: the pinned Node runtime and
//! the standalone server payload.
//!
//! The same binary has to work in six layouts - `cargo tauri dev`, the
//! AppImage AppDir, an installed .deb tree, the Flatpak repack of the AppImage,
//! the macOS `.app` bundle, and the Windows install directory - and Tauri's own
//! resource directory rules differ between them. So
//! resolution is a candidate list probed in order rather than one hardcoded
//! path, and a failure reports every path that was tried.

use std::fmt;
use std::path::{Path, PathBuf};

/// File that must exist inside a payload directory for it to be a payload
/// (Next.js standalone entry point).
pub const SERVER_ENTRY: &str = "server.js";

/// Resolved on-disk locations of the sidecar's two halves.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Layout {
    /// The bundled `node` executable.
    pub node: PathBuf,
    /// Payload root - the working directory `node server.js` runs in.
    pub payload_dir: PathBuf,
}

impl Layout {
    /// Absolute path of the server entry point.
    pub fn server_entry(&self) -> PathBuf {
        self.payload_dir.join(SERVER_ENTRY)
    }
}

/// Nothing usable was found; carries the probed candidates for the error dialog.
#[derive(Debug, PartialEq, Eq)]
pub struct MissingPiece {
    pub what: &'static str,
    pub tried: Vec<PathBuf>,
}

impl fmt::Display for MissingPiece {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "could not locate the bundled {} - tried:", self.what)?;
        for path in &self.tried {
            write!(f, "\n  {}", path.display())?;
        }
        Ok(())
    }
}

/// Name the bundled Node runtime ships under.
///
/// Namespaced rather than plain `node` because the .deb installs it into the
/// real `/usr/bin`, where `node` is owned by the distro's `nodejs` package -
/// `dpkg` refuses to unpack a second package claiming the same path, which
/// would make the desktop package uninstallable on most developer machines
/// (issue #241).
pub const NODE_BIN: &str = "libredb-studio-node";

/// Candidate paths for the bundled Node runtime.
///
/// Tauri strips the target triple from `bundle.externalBin` entries when it
/// installs them next to the app binary, so the bundled name is [`NODE_BIN`]
/// while the checked-in file keeps its triple suffix for `tauri dev`. The plain
/// `node` names are still probed last: AppImages built before the rename carry
/// them, and a stale AppDir should degrade to working rather than to a dialog.
pub fn node_candidates(exe_dir: &Path, resource_dir: &Path, target_triple: &str) -> Vec<PathBuf> {
    node_candidates_with(exe_dir, resource_dir, target_triple, exe_suffix(target_triple))
}

/// The executable suffix a target triple implies.
///
/// Read from the triple rather than from [`std::env::consts::EXE_SUFFIX`], and
/// not because the shell is ever cross-compiled - it is not. On a POSIX host
/// the host constant is the empty string, so a call site that dropped it would
/// look identical to one that kept it, and no case running on this project's
/// Linux CI could tell them apart. Derived from an argument, the Windows
/// behaviour is reachable from any host, and the cases below hold it.
pub fn exe_suffix(target_triple: &str) -> &'static str {
    if target_triple.contains("windows") {
        ".exe"
    } else {
        ""
    }
}

/// [`node_candidates`] with the executable suffix given rather than taken from
/// the target.
///
/// On Windows every one of these names ends in `.exe`: Tauri installs the
/// sidecar next to the app binary under `libredb-studio-node.exe`, and a
/// candidate list without the suffix would probe paths that cannot exist there.
/// The suffix is a parameter so the cases below can read the Windows list on
/// any host, rather than only when the tests themselves are built for Windows.
pub fn node_candidates_with(
    exe_dir: &Path,
    resource_dir: &Path,
    target_triple: &str,
    exe_suffix: &str,
) -> Vec<PathBuf> {
    vec![
        exe_dir.join(format!("{NODE_BIN}{exe_suffix}")),
        exe_dir.join(format!("{NODE_BIN}-{target_triple}{exe_suffix}")),
        resource_dir.join(format!("{NODE_BIN}{exe_suffix}")),
        resource_dir.join("bin").join(format!("{NODE_BIN}{exe_suffix}")),
        exe_dir.join("bin").join(format!("{NODE_BIN}-{target_triple}{exe_suffix}")),
        exe_dir.join(format!("node{exe_suffix}")),
        exe_dir.join(format!("node-{target_triple}{exe_suffix}")),
        resource_dir.join(format!("node{exe_suffix}")),
        resource_dir.join("bin").join(format!("node{exe_suffix}")),
        exe_dir.join("bin").join(format!("node-{target_triple}{exe_suffix}")),
    ]
}

/// Candidate paths for the standalone server payload directory.
pub fn payload_candidates(exe_dir: &Path, resource_dir: &Path) -> Vec<PathBuf> {
    vec![
        resource_dir.join("payload"),
        exe_dir.join("payload"),
        // `cargo tauri dev` runs from src-tauri/target/<profile>/.
        exe_dir.join("..").join("..").join("payload"),
    ]
}

fn first_existing(candidates: &[PathBuf], is_present: &dyn Fn(&Path) -> bool) -> Option<PathBuf> {
    candidates.iter().find(|candidate| is_present(candidate)).cloned()
}

/// Drop a Windows verbatim prefix (`\\?\\C:\\...`) from a path.
///
/// Tauri's `resource_dir()` canonicalizes the running binary, and on Windows
/// that returns a verbatim path. Node refuses one: given `\\?\\C:\\app\\payload`
/// as its working directory and script path it exits with `EISDIR ... lstat
/// 'C:'`, so the window would show a server that never starts. Nothing else in
/// the shell needs the prefix, so it is dropped where the paths come in.
///
/// Both verbatim forms are handled. The drive form loses the prefix; the UNC
/// form becomes a plain `\\server\share` path, which names the same place -
/// dropping the prefix alone there would leave `UNC\server\share`, a relative
/// path that names nothing. An app run from a network share or a redirected
/// profile takes the UNC form, so leaving it would be the same failure in a
/// less common place.
fn simplified(path: &Path) -> PathBuf {
    let text = path.to_string_lossy();
    let Some(rest) = text.strip_prefix(r"\\?\") else {
        return path.to_path_buf();
    };
    if let Some(share) = rest.strip_prefix("UNC").and_then(|each| each.strip_prefix(['\\', '/'])) {
        return PathBuf::from(format!(r"\\{share}"));
    }
    let mut characters = rest.chars();
    let drive = characters.next();
    let colon = characters.next();
    match (drive, colon) {
        (Some(letter), Some(':')) if letter.is_ascii_alphabetic() => PathBuf::from(rest),
        _ => path.to_path_buf(),
    }
}

/// Resolve both halves, treating a payload directory without `server.js` as
/// absent - a stale or half-extracted directory must not shadow a good one.
pub fn resolve_with(
    exe_dir: &Path,
    resource_dir: &Path,
    target_triple: &str,
    exists: &dyn Fn(&Path) -> bool,
) -> Result<Layout, MissingPiece> {
    resolve_with_suffix(exe_dir, resource_dir, target_triple, exe_suffix(target_triple), exists)
}

/// [`resolve_with`] with the executable suffix given rather than taken from the
/// target, so a Windows layout can be resolved on any host in a test.
pub fn resolve_with_suffix(
    exe_dir: &Path,
    resource_dir: &Path,
    target_triple: &str,
    exe_suffix: &str,
    exists: &dyn Fn(&Path) -> bool,
) -> Result<Layout, MissingPiece> {
    let exe_dir = &simplified(exe_dir);
    let resource_dir = &simplified(resource_dir);
    let node_tried = node_candidates_with(exe_dir, resource_dir, target_triple, exe_suffix);
    let node = first_existing(&node_tried, exists).ok_or(MissingPiece {
        what: "Node.js runtime",
        tried: node_tried,
    })?;

    let payload_tried = payload_candidates(exe_dir, resource_dir);
    let payload_dir = first_existing(&payload_tried, &|dir: &Path| exists(&dir.join(SERVER_ENTRY))).ok_or(
        MissingPiece {
            what: "server payload",
            tried: payload_tried,
        },
    )?;

    Ok(Layout { node, payload_dir })
}

/// [`resolve_with`] against the real filesystem.
pub fn resolve(exe_dir: &Path, resource_dir: &Path, target_triple: &str) -> Result<Layout, MissingPiece> {
    resolve_with(exe_dir, resource_dir, target_triple, &|path: &Path| path.exists())
}

#[cfg(test)]
mod tests {
    use super::*;

    const TRIPLE: &str = "x86_64-unknown-linux-gnu";

    /// Every case below but the Windows ones describes a POSIX bundle, so it
    /// states the suffix rather than taking the host's: `cargo test` on a
    /// Windows machine would otherwise look for `node.exe` in a `.app`.
    const POSIX_SUFFIX: &str = "";

    fn fake_exists<'a>(present: &'a [&'a str]) -> impl Fn(&Path) -> bool + 'a {
        move |path: &Path| present.iter().any(|p| Path::new(p) == path)
    }

    #[test]
    fn resolves_the_bundled_appimage_layout() {
        let exe_dir = Path::new("/tmp/.mount_x/usr/bin");
        let resource_dir = Path::new("/tmp/.mount_x/usr/lib/libredb-studio-desktop");
        let layout = resolve_with_suffix(
            exe_dir,
            resource_dir,
            TRIPLE,
            POSIX_SUFFIX,
            &fake_exists(&[
                "/tmp/.mount_x/usr/bin/node",
                "/tmp/.mount_x/usr/lib/libredb-studio-desktop/payload/server.js",
            ]),
        )
        .expect("layout");
        assert_eq!(layout.node, exe_dir.join("node"));
        assert_eq!(layout.payload_dir, resource_dir.join("payload"));
        assert_eq!(layout.server_entry(), resource_dir.join("payload").join("server.js"));
    }

    #[test]
    fn resolves_the_dev_layout_with_the_triple_suffixed_binary() {
        let exe_dir = Path::new("/repo/desktop/src-tauri/target/debug");
        let resource_dir = Path::new("/repo/desktop/src-tauri/target/debug");
        let layout = resolve_with_suffix(
            exe_dir,
            resource_dir,
            TRIPLE,
            POSIX_SUFFIX,
            &fake_exists(&[
                "/repo/desktop/src-tauri/target/debug/node-x86_64-unknown-linux-gnu",
                "/repo/desktop/src-tauri/target/debug/../../payload/server.js",
            ]),
        )
        .expect("layout");
        assert_eq!(layout.node, exe_dir.join("node-x86_64-unknown-linux-gnu"));
        assert_eq!(layout.payload_dir, exe_dir.join("..").join("..").join("payload"));
    }

    /// macOS `.app` bundle (issue #1008). Tauri puts `externalBin` next to the
    /// binary in `Contents/MacOS` and `resources` in `Contents/Resources`, so
    /// the existing candidates already cover it - this test is what holds that
    /// true. The triple suffix is gone by then, as on every other bundle.
    #[test]
    fn resolves_the_macos_app_bundle_layout() {
        let exe_dir = Path::new("/Applications/libredb-studio-desktop.app/Contents/MacOS");
        let resource_dir = Path::new("/Applications/libredb-studio-desktop.app/Contents/Resources");
        let layout = resolve_with_suffix(
            exe_dir,
            resource_dir,
            "aarch64-apple-darwin",
            POSIX_SUFFIX,
            &fake_exists(&[
                "/Applications/libredb-studio-desktop.app/Contents/MacOS/libredb-studio-node",
                "/Applications/libredb-studio-desktop.app/Contents/Resources/payload/server.js",
            ]),
        )
        .expect("layout");
        assert_eq!(layout.node, exe_dir.join(NODE_BIN));
        assert_eq!(layout.payload_dir, resource_dir.join("payload"));
        assert_eq!(layout.server_entry(), resource_dir.join("payload").join("server.js"));
    }

    /// A `.app` whose sidecar still carries the triple, which is what a
    /// hand-assembled bundle or a future bundler change would leave behind.
    #[test]
    fn resolves_the_macos_bundle_with_the_triple_suffixed_sidecar() {
        let exe_dir = Path::new("/Applications/libredb-studio-desktop.app/Contents/MacOS");
        let resource_dir = Path::new("/Applications/libredb-studio-desktop.app/Contents/Resources");
        let layout = resolve_with_suffix(
            exe_dir,
            resource_dir,
            "x86_64-apple-darwin",
            POSIX_SUFFIX,
            &fake_exists(&[
                "/Applications/libredb-studio-desktop.app/Contents/MacOS/libredb-studio-node-x86_64-apple-darwin",
                "/Applications/libredb-studio-desktop.app/Contents/Resources/payload/server.js",
            ]),
        )
        .expect("layout");
        assert_eq!(layout.node, exe_dir.join("libredb-studio-node-x86_64-apple-darwin"));
    }

    /// The Windows target triple and the suffix Tauri gives every file there.
    const WINDOWS_TRIPLE: &str = "x86_64-pc-windows-msvc";
    const WINDOWS_SUFFIX: &str = ".exe";

    #[test]
    fn resolves_the_windows_install_layout() {
        // NSIS installs the app, its sidecar and its resources into one
        // directory, so Tauri's resource directory IS the executable's.
        let dir = Path::new("C:/Program Files/libredb-studio-desktop");
        let layout = resolve_with_suffix(
            dir,
            dir,
            WINDOWS_TRIPLE,
            WINDOWS_SUFFIX,
            &fake_exists(&[
                "C:/Program Files/libredb-studio-desktop/libredb-studio-node.exe",
                "C:/Program Files/libredb-studio-desktop/payload/server.js",
            ]),
        )
        .expect("layout");
        assert_eq!(layout.node, dir.join("libredb-studio-node.exe"));
        assert_eq!(layout.payload_dir, dir.join("payload"));
    }

    #[test]
    fn the_windows_candidates_all_end_in_exe() {
        let dir = Path::new("C:/app");
        let candidates = node_candidates_with(dir, dir, WINDOWS_TRIPLE, WINDOWS_SUFFIX);
        assert!(!candidates.is_empty());
        for candidate in &candidates {
            assert_eq!(
                candidate.extension().and_then(|each| each.to_str()),
                Some("exe"),
                "{} has no .exe suffix, so Windows could never find it",
                candidate.display()
            );
        }
    }

    #[test]
    fn a_windows_sidecar_without_the_suffix_is_not_found() {
        // The failure this guards: a bundle whose sidecar was installed
        // without .exe must report the paths it probed, not silently take it.
        let dir = Path::new("C:/app");
        let missing = resolve_with_suffix(
            dir,
            dir,
            WINDOWS_TRIPLE,
            WINDOWS_SUFFIX,
            &fake_exists(&["C:/app/libredb-studio-node", "C:/app/payload/server.js"]),
        )
        .expect_err("a suffix-less sidecar must not resolve on Windows");
        assert_eq!(missing.what, "Node.js runtime");
        assert!(missing.tried.iter().all(|each| each.to_string_lossy().ends_with(".exe")));
    }

    /// The production entry points must carry the suffix through. The Windows
    /// cases below pass `.exe` themselves, so they would still pass if
    /// `node_candidates` or `resolve_with` dropped it; these two read the
    /// production functions, and they fail on any host if it is dropped.
    #[test]
    fn the_production_candidates_end_in_exe_for_a_windows_target() {
        let dir = Path::new("C:/app");
        let candidates = node_candidates(dir, dir, WINDOWS_TRIPLE);
        assert!(!candidates.is_empty());
        assert!(candidates.iter().all(|each| each.to_string_lossy().ends_with(".exe")));
    }

    #[test]
    fn the_production_resolver_finds_a_windows_sidecar() {
        let dir = Path::new("C:/app");
        let layout = resolve_with(
            dir,
            dir,
            WINDOWS_TRIPLE,
            &fake_exists(&["C:/app/libredb-studio-node.exe", "C:/app/payload/server.js"]),
        )
        .expect("layout");
        assert_eq!(layout.node, dir.join("libredb-studio-node.exe"));
    }

    #[test]
    fn a_posix_target_takes_no_suffix() {
        assert_eq!(exe_suffix(TRIPLE), "");
        assert_eq!(exe_suffix("aarch64-apple-darwin"), "");
        assert_eq!(exe_suffix(WINDOWS_TRIPLE), ".exe");
    }

    #[test]
    fn a_windows_verbatim_resource_directory_is_simplified() {
        // Tauri's resource_dir() canonicalizes on Windows and returns
        // \\?\C:\... . Node exits with EISDIR on such a path, so the shell
        // must never hand one to the sidecar.
        // Forward slashes, as the other Windows cases use: a backslash is a
        // separator only on Windows, so a case written with them would compare
        // one path against another shape of itself when the tests run here.
        // Only the RESOURCE directory holds the payload here. With the
        // executable's directory holding one too, this would resolve through
        // that one and pass even with the simplification removed.
        let exe_dir = Path::new("C:/app/bin");
        let resource_dir = Path::new(r"\\?\C:/app/res");
        let layout = resolve_with_suffix(
            exe_dir,
            resource_dir,
            WINDOWS_TRIPLE,
            WINDOWS_SUFFIX,
            &fake_exists(&["C:/app/bin/libredb-studio-node.exe", "C:/app/res/payload/server.js"]),
        )
        .expect("layout");
        assert_eq!(layout.payload_dir, Path::new("C:/app/res/payload"));
        assert!(!layout.payload_dir.to_string_lossy().contains(r"\\?\"));
    }

    #[test]
    fn a_verbatim_unc_path_becomes_a_plain_unc_path() {
        assert_eq!(
            simplified(Path::new(r"\\?\UNC\server\share\app")),
            Path::new(r"\\server\share\app")
        );
    }

    #[test]
    fn a_path_that_is_not_verbatim_is_untouched() {
        for plain in ["/usr/lib/app", "C:/app", r"\\server\share\app"] {
            assert_eq!(simplified(Path::new(plain)), Path::new(plain));
        }
    }

    #[test]
    fn a_payload_directory_without_server_js_does_not_count() {
        let exe_dir = Path::new("/app/bin");
        let resource_dir = Path::new("/app/lib");
        // resource_dir/payload exists but is empty; exe_dir/payload is complete.
        let err = resolve_with_suffix(
            exe_dir,
            resource_dir,
            TRIPLE,
            POSIX_SUFFIX,
            &fake_exists(&["/app/bin/node", "/app/lib/payload"]),
        )
        .expect_err("must reject an empty payload dir");
        assert_eq!(err.what, "server payload");

        let layout = resolve_with_suffix(
            exe_dir,
            resource_dir,
            TRIPLE,
            POSIX_SUFFIX,
            &fake_exists(&["/app/bin/node", "/app/lib/payload", "/app/bin/payload/server.js"]),
        )
        .expect("layout");
        assert_eq!(layout.payload_dir, exe_dir.join("payload"));
    }

    #[test]
    fn a_missing_node_runtime_reports_every_probed_path() {
        let err = resolve_with_suffix(
            Path::new("/app/bin"),
            Path::new("/app/lib"),
            TRIPLE,
            POSIX_SUFFIX,
            &fake_exists(&[]),
        )
        .expect_err("must fail");
        assert_eq!(err.what, "Node.js runtime");
        // Five shapes for the current sidecar name, five legacy `node` ones.
        assert_eq!(err.tried.len(), 10);
        let rendered = err.to_string();
        assert!(rendered.contains("could not locate the bundled Node.js runtime"));
        assert!(rendered.contains("/app/bin/libredb-studio-node-x86_64-unknown-linux-gnu"));
    }

    #[test]
    fn resolves_the_installed_deb_layout_with_the_namespaced_sidecar() {
        // The .deb installs into the real /usr, where a sidecar called plain
        // `node` would collide with the distro nodejs package - so it ships as
        // libredb-studio-node and this is the layout FlatPark's apply_extra
        // stages under /app/extra (issue #241).
        let exe_dir = Path::new("/app/extra/usr/bin");
        let resource_dir = Path::new("/app/extra/usr/lib/libredb-studio-desktop");
        let layout = resolve_with_suffix(
            exe_dir,
            resource_dir,
            TRIPLE,
            POSIX_SUFFIX,
            &fake_exists(&[
                "/app/extra/usr/bin/libredb-studio-node",
                "/app/extra/usr/lib/libredb-studio-desktop/payload/server.js",
            ]),
        )
        .expect("layout");
        assert_eq!(layout.node, exe_dir.join("libredb-studio-node"));
        assert_eq!(layout.payload_dir, resource_dir.join("payload"));
    }

    #[test]
    fn the_namespaced_sidecar_wins_over_a_stray_node_next_to_it() {
        // Belt and braces: an AppDir left over from an older build could still
        // carry a plain `node`. Prefer the name we now ship.
        let exe_dir = Path::new("/app/bin");
        let layout = resolve_with_suffix(
            exe_dir,
            Path::new("/app/lib"),
            TRIPLE,
            POSIX_SUFFIX,
            &fake_exists(&["/app/bin/node", "/app/bin/libredb-studio-node", "/app/lib/payload/server.js"]),
        )
        .expect("layout");
        assert_eq!(layout.node, exe_dir.join("libredb-studio-node"));
    }

    #[test]
    fn resolve_probes_the_real_filesystem() {
        // A path that cannot exist proves resolve() wires exists() through.
        let err = resolve(Path::new("/nonexistent-libredb-exe"), Path::new("/nonexistent-libredb-res"), TRIPLE)
            .expect_err("must fail");
        assert_eq!(err.what, "Node.js runtime");
    }
}
