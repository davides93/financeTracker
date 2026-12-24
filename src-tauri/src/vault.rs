use rusqlite::{Connection, OptionalExtension, Transaction, TransactionBehavior};
use std::sync::{Arc, Mutex, MutexGuard};
use tauri::{Manager, State};
pub struct Vault(pub Arc<Mutex<Connection>>);
fn lock_vault(conn: &Mutex<Connection>) -> Result<MutexGuard<'_, Connection>, String> {
    conn.lock().map_err(|_| "Archivio occupato".into())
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
    Ok(Vault(Arc::new(Mutex::new(conn))))
}
async fn read_blocking(conn: Arc<Mutex<Connection>>) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let conn = lock_vault(&conn)?;
        read(&conn).map_err(|_| "Lettura archivio non riuscita".into())
    })
    .await
    .map_err(|_| "Lettura archivio non riuscita".to_string())?
}
#[tauri::command]
pub async fn vault_read(state: State<'_, Vault>) -> Result<Option<String>, String> {
    read_blocking(Arc::clone(&state.0)).await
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
async fn write_blocking(
    conn: Arc<Mutex<Connection>>,
    expected: Option<String>,
    value: String,
) -> Result<(), String> {
    if value.len() > 50_000_000 {
        return Err("Archivio troppo grande".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let mut conn = lock_vault(&conn)?;
        write(&mut conn, expected, value)
    })
    .await
    .map_err(|_| "Salvataggio non riuscito".to_string())?
}
#[tauri::command]
pub async fn vault_write(
    state: State<'_, Vault>,
    expected: Option<String>,
    value: String,
) -> Result<(), String> {
    write_blocking(Arc::clone(&state.0), expected, value).await
}
fn clear(conn: &mut Connection, expected: Option<String>) -> Result<(), String> {
    with_checked_transaction(conn, expected, "Rimozione non riuscita", |tx| {
        tx.execute("DELETE FROM vault WHERE id=1", [])
            .map_err(|_| "Rimozione non riuscita")?;
        Ok(())
    })
}
async fn clear_blocking(
    conn: Arc<Mutex<Connection>>,
    expected: Option<String>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut conn = lock_vault(&conn)?;
        clear(&mut conn, expected)
    })
    .await
    .map_err(|_| "Rimozione non riuscita".to_string())?
}
#[tauri::command]
pub async fn vault_clear(state: State<'_, Vault>, expected: Option<String>) -> Result<(), String> {
    clear_blocking(Arc::clone(&state.0), expected).await
}
#[cfg(test)]
mod tests {
    use super::*;
    use std::future::Future;
    use std::pin::pin;
    use std::task::{Context, Poll, Waker};

    fn test_vault() -> Vault {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE vault (id INTEGER PRIMARY KEY CHECK(id=1), envelope TEXT NOT NULL)",
        )
        .unwrap();
        Vault(Arc::new(Mutex::new(conn)))
    }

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
    fn clears_vault_with_optimistic_concurrency() {
        let mut conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE vault (id INTEGER PRIMARY KEY, envelope TEXT NOT NULL)")
            .unwrap();
        clear(&mut conn, None).unwrap();
        write(&mut conn, None, "encrypted-1".into()).unwrap();
        assert!(clear(&mut conn, None).is_err());
        assert!(clear(&mut conn, Some("stale".into())).is_err());
        assert_eq!(read(&conn).unwrap().as_deref(), Some("encrypted-1"));
        clear(&mut conn, Some("encrypted-1".into())).unwrap();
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
        let vault = test_vault();
        let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _guard = vault.0.lock().unwrap();
            panic!("poison mutex");
        }));
        assert_eq!(
            lock_vault(&vault.0).err(),
            Some("Archivio occupato".to_string())
        );
    }

    #[test]
    fn async_vault_commands_preserve_cas_and_size_limit() {
        let vault = test_vault();
        tauri::async_runtime::block_on(async {
            assert_eq!(read_blocking(Arc::clone(&vault.0)).await.unwrap(), None);

            write_blocking(Arc::clone(&vault.0), None, "encrypted-1".into())
                .await
                .unwrap();
            assert_eq!(
                read_blocking(Arc::clone(&vault.0))
                    .await
                    .unwrap()
                    .as_deref(),
                Some("encrypted-1")
            );

            let stale_write = write_blocking(Arc::clone(&vault.0), None, "stale".into())
                .await
                .unwrap_err();
            assert_eq!(stale_write, "Archivio modificato. Chiudi e riapri l’app.");
            assert_eq!(
                read_blocking(Arc::clone(&vault.0))
                    .await
                    .unwrap()
                    .as_deref(),
                Some("encrypted-1")
            );

            // Oversized payload is rejected early without spawning or acquiring the mutex.
            let _guard = vault.0.lock().unwrap();
            let oversized = "a".repeat(50_000_001);
            let mut cx = Context::from_waker(Waker::noop());
            let mut size_fut = pin!(write_blocking(
                Arc::clone(&vault.0),
                Some("encrypted-1".into()),
                oversized,
            ));
            let Poll::Ready(Err(size_err)) = size_fut.as_mut().poll(&mut cx) else {
                panic!("expected oversized write to fail immediately");
            };
            assert_eq!(size_err, "Archivio troppo grande");
            drop(_guard);

            let stale_clear = clear_blocking(Arc::clone(&vault.0), Some("wrong".into()))
                .await
                .unwrap_err();
            assert_eq!(stale_clear, "Archivio modificato. Chiudi e riapri l’app.");

            clear_blocking(Arc::clone(&vault.0), Some("encrypted-1".into()))
                .await
                .unwrap();
            assert_eq!(read_blocking(Arc::clone(&vault.0)).await.unwrap(), None);
        });
    }

    #[test]
    fn async_vault_commands_execute_off_caller_thread() {
        let vault = test_vault();
        tauri::async_runtime::block_on(async {
            let mut cx = Context::from_waker(Waker::noop());

            // Hold the mutex on the caller thread while starting write_blocking.
            // If write_blocking ran on the caller thread, polling would deadlock;
            // instead it spawns onto the blocking pool and immediately yields Pending.
            let guard = vault.0.lock().unwrap();
            let mut write_fut = pin!(write_blocking(
                Arc::clone(&vault.0),
                None,
                "from-worker".into()
            ));
            assert!(matches!(write_fut.as_mut().poll(&mut cx), Poll::Pending));
            drop(guard);
            write_fut.await.unwrap();

            let guard = vault.0.lock().unwrap();
            let mut read_fut = pin!(read_blocking(Arc::clone(&vault.0)));
            assert!(matches!(read_fut.as_mut().poll(&mut cx), Poll::Pending));
            drop(guard);
            assert_eq!(read_fut.await.unwrap().as_deref(), Some("from-worker"));

            let guard = vault.0.lock().unwrap();
            let mut clear_fut = pin!(clear_blocking(
                Arc::clone(&vault.0),
                Some("from-worker".into())
            ));
            assert!(matches!(clear_fut.as_mut().poll(&mut cx), Poll::Pending));
            drop(guard);
            clear_fut.await.unwrap();
            assert_eq!(read_blocking(Arc::clone(&vault.0)).await.unwrap(), None);
        });
    }
}
