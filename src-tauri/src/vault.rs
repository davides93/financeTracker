use rusqlite::{Connection, OptionalExtension, Transaction, TransactionBehavior};
use std::sync::{Mutex, MutexGuard};
use tauri::{Manager, State};
pub struct Vault(pub Mutex<Connection>);
fn lock_vault(vault: &Vault) -> Result<MutexGuard<'_, Connection>, String> {
    vault.0.lock().map_err(|_| "Archivio occupato".into())
}
fn with_checked_transaction<F>(
    conn: &mut Connection,
    expected: Option<String>,
    commit_err: &str,
    mutate: F,
) -> Result<(), String>
where
    F: FnOnce(&Transaction<'_>) -> Result<(), String>,
{
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|_| "Archivio occupato")?;
    if read(&tx).map_err(|_| "Lettura non riuscita")? != expected {
        return Err("Archivio modificato. Chiudi e riapri l’app.".into());
    }
    mutate(&tx)?;
    tx.commit().map_err(|_| commit_err.into())
}
pub fn open(app: &tauri::App) -> Result<Vault, Box<dyn std::error::Error>> {
    let directory = app.path().app_data_dir()?;
    std::fs::create_dir_all(&directory)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&directory, std::fs::Permissions::from_mode(0o700))?;
    }
    let conn = Connection::open(directory.join("vault.sqlite"))?;
    conn.execute_batch("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS vault (id INTEGER PRIMARY KEY CHECK(id=1), envelope TEXT NOT NULL);")?;
    Ok(Vault(Mutex::new(conn)))
}
#[tauri::command]
pub fn vault_read(state: State<'_, Vault>) -> Result<Option<String>, String> {
    let conn = lock_vault(&state)?;
    read(&conn).map_err(|_| "Lettura archivio non riuscita".into())
}
fn read(conn: &Connection) -> rusqlite::Result<Option<String>> {
    conn.query_row("SELECT envelope FROM vault WHERE id=1", [], |row| {
        row.get(0)
    })
    .optional()
}
fn write(conn: &mut Connection, expected: Option<String>, value: String) -> Result<(), String> {
    if value.len() > 50_000_000 {
        return Err("Archivio troppo grande".into());
    }
    with_checked_transaction(conn, expected, "Salvataggio non riuscito", |tx| {
        tx.execute(
            "INSERT INTO vault (id,envelope) VALUES (1,?1) ON CONFLICT(id) DO UPDATE SET envelope=excluded.envelope",
            [value],
        )
        .map_err(|_| "Scrittura non riuscita")?;
        Ok(())
    })
}
#[tauri::command]
pub fn vault_write(
    state: State<'_, Vault>,
    expected: Option<String>,
    value: String,
) -> Result<(), String> {
    let mut conn = lock_vault(&state)?;
    write(&mut conn, expected, value)
}
fn clear(conn: &mut Connection, expected: Option<String>) -> Result<(), String> {
    with_checked_transaction(conn, expected, "Rimozione non riuscita", |tx| {
        tx.execute("DELETE FROM vault WHERE id=1", [])
            .map_err(|_| "Rimozione non riuscita")?;
        Ok(())
    })
}
#[tauri::command]
pub fn vault_clear(state: State<'_, Vault>, expected: Option<String>) -> Result<(), String> {
    let mut conn = lock_vault(&state)?;
    clear(&mut conn, expected)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rejects_stale_writers_without_overwriting() {
        let mut conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE vault (id INTEGER PRIMARY KEY, envelope TEXT NOT NULL)")
            .unwrap();
        write(&mut conn, None, "encrypted-1".into()).unwrap();
        assert_eq!(
            write(&mut conn, None, "stale".into()),
            Err("Archivio modificato. Chiudi e riapri l’app.".into())
        );
        assert_eq!(read(&conn).unwrap().as_deref(), Some("encrypted-1"));
        write(&mut conn, Some("encrypted-1".into()), "encrypted-2".into()).unwrap();
        assert_eq!(read(&conn).unwrap().as_deref(), Some("encrypted-2"));
        assert_eq!(
            clear(&mut conn, Some("encrypted-1".into())),
            Err("Archivio modificato. Chiudi e riapri l’app.".into())
        );
        assert_eq!(read(&conn).unwrap().as_deref(), Some("encrypted-2"));
        clear(&mut conn, Some("encrypted-2".into())).unwrap();
        assert_eq!(read(&conn).unwrap(), None);
    }

    #[test]
    fn rejects_oversized_payload_without_overwriting() {
        let mut conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE vault (id INTEGER PRIMARY KEY, envelope TEXT NOT NULL)")
            .unwrap();
        write(&mut conn, None, "encrypted-1".into()).unwrap();
        let oversized = "a".repeat(50_000_001);
        assert_eq!(
            write(&mut conn, None, oversized),
            Err("Archivio troppo grande".into())
        );
        assert_eq!(read(&conn).unwrap().as_deref(), Some("encrypted-1"));
    }

    #[test]
    fn lock_vault_maps_poison_error() {
        let vault = Vault(Mutex::new(Connection::open_in_memory().unwrap()));
        let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _guard = vault.0.lock().unwrap();
            panic!("poison mutex");
        }));
        assert_eq!(
            lock_vault(&vault).err(),
            Some("Archivio occupato".to_string())
        );
    }
}
