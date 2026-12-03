fn main() {
    // The Cloud the app signs in to is fixed when it is built.
    println!("cargo:rerun-if-env-changed=JIAN_CLOUD_URL");
    tauri_build::build();
}
