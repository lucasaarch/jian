fn normalize_platform(os: &str) -> &'static str {
    match os {
        "macos" => "macos",
        "windows" => "windows",
        "linux" => "linux",
        _ => "unknown",
    }
}

pub mod commands {
    #[tauri::command]
    pub fn get_platform() -> &'static str {
        super::normalize_platform(std::env::consts::OS)
    }
}

#[cfg(test)]
mod tests {
    use super::normalize_platform;

    #[test]
    fn maps_supported_operating_systems() {
        assert_eq!(normalize_platform("macos"), "macos");
        assert_eq!(normalize_platform("windows"), "windows");
        assert_eq!(normalize_platform("linux"), "linux");
        assert_eq!(normalize_platform("freebsd"), "unknown");
    }
}
