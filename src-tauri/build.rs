fn main() {
    // `sqlx::migrate!` embute as migrações em tempo de compilação; sem isto,
    // um .sql novo não dispara recompilação e o build incremental sai sem ele.
    println!("cargo:rerun-if-changed=migrations");
    println!("cargo:rerun-if-changed=icons/icon.ico");
    tauri_build::build()
}
