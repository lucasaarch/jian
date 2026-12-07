//! The compatibility and safety properties of complete marketplace packages.

use std::collections::BTreeMap;

use jian_plugin_formats::{Limits, PackageFile, PluginPackage};

fn package(paths: &[&str]) -> PluginPackage {
    PluginPackage {
        files: paths
            .iter()
            .map(|path| {
                (
                    (*path).to_owned(),
                    PackageFile {
                        content: "AP8=".into(),
                        executable: false,
                    },
                )
            })
            .collect::<BTreeMap<_, _>>(),
    }
}

#[test]
fn package_preserves_binary_assets_and_versions_executable_bits() {
    let mut plugin = package(&["assets/logo.bin", "hooks/run.sh"]);
    let original = plugin.validate_and_hash(&Limits::DEFAULT).unwrap();
    plugin.files.get_mut("hooks/run.sh").unwrap().executable = true;
    assert_ne!(
        plugin.validate_and_hash(&Limits::DEFAULT).unwrap(),
        original
    );
}

#[test]
fn package_rejects_paths_that_can_escape_or_alias_other_files() {
    for paths in [
        vec!["../run.sh"],
        vec!["dir/../../run.sh"],
        vec!["C:/run.sh"],
        vec!["dir/NUL.txt"],
        vec!["dir/file:alternate"],
        vec!["dir/.git/config"],
        vec!["dir/file", "DIR/other"],
        vec!["dir", "DIR/file"],
        vec!["file", "FILE"],
    ] {
        assert!(
            package(&paths).validate_and_hash(&Limits::DEFAULT).is_err(),
            "{paths:?}"
        );
    }
}

#[test]
fn package_rejects_malformed_or_over_limit_file_contents() {
    let mut plugin = package(&["assets/logo.bin"]);
    let limits = Limits {
        bundle_bytes: 1,
        ..Limits::DEFAULT
    };
    assert!(plugin.validate_and_hash(&limits).is_err());
    plugin.files.get_mut("assets/logo.bin").unwrap().content = "$$$$".into();
    assert!(plugin.validate_and_hash(&Limits::DEFAULT).is_err());
}
