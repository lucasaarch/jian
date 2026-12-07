//! Complete packages become ready at a stable local path only after validation and extraction.

use jian_plugin_formats::{Limits, PackageFile, PluginPackage};
use jian_remote::plugin_package::materialize;

#[test]
fn materializes_binary_files_and_reuses_the_version_directory() {
    let root = tempfile::tempdir().unwrap();
    let package = PluginPackage {
        files: [
            (
                "assets/fixture.bin".to_owned(),
                PackageFile {
                    content: "AP8=".into(),
                    executable: false,
                },
            ),
            (
                "hooks/check.sh".to_owned(),
                PackageFile {
                    content: "ZXhpdCAwCg==".into(),
                    executable: true,
                },
            ),
        ]
        .into(),
    };
    let hash = package.validate_and_hash(&Limits::DEFAULT).unwrap();
    let first = materialize(root.path(), &hash, &package).unwrap();
    assert_eq!(
        std::fs::read(first.join("assets/fixture.bin")).unwrap(),
        [0, 255]
    );
    assert_eq!(materialize(root.path(), &hash, &package).unwrap(), first);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt as _;
        let mode = std::fs::metadata(first.join("hooks/check.sh"))
            .unwrap()
            .permissions()
            .mode();
        assert_ne!(mode & 0o100, 0);
    }
}

#[test]
fn a_wrong_version_leaves_no_ready_directory() {
    let root = tempfile::tempdir().unwrap();
    let package = PluginPackage {
        files: [(
            "SKILL.md".to_owned(),
            PackageFile {
                content: "YQ==".into(),
                executable: false,
            },
        )]
        .into(),
    };
    assert!(materialize(root.path(), "a-different-hash", &package).is_err());
    assert_eq!(std::fs::read_dir(root.path()).unwrap().count(), 0);
}
