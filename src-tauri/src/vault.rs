use rusqlite::{Connection, OptionalExtension, Transaction, TransactionBehavior};
use serde::Serialize;
use std::sync::{Arc, Mutex, MutexGuard};
use tauri::{Manager, State};

pub struct Vault(pub Arc<Mutex<Connection>>);
#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct VaultSnapshot {
    pub envelope: String,
    pub revision: i64,
}

// The counter lives in its own row, and triggers advance it on every change of the archive.
// It never starts over after a reset, and it also counts the writes of older app versions.
fn init_schema(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "BEGIN IMMEDIATE;
         CREATE TABLE IF NOT EXISTS vault (id INTEGER PRIMARY KEY CHECK(id=1), envelope TEXT NOT NULL);
         CREATE TABLE IF NOT EXISTS vault_revision (id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL);
         INSERT OR IGNORE INTO vault_revision (id, revision) SELECT 1, COUNT(*) FROM vault;
         CREATE TRIGGER IF NOT EXISTS vault_revision_insert AFTER INSERT ON vault
         BEGIN UPDATE vault_revision SET revision = revision + 1 WHERE id=1; END;
         CREATE TRIGGER IF NOT EXISTS vault_revision_update AFTER UPDATE ON vault
         BEGIN UPDATE vault_revision SET revision = revision + 1 WHERE id=1; END;
         CREATE TRIGGER IF NOT EXISTS vault_revision_delete AFTER DELETE ON vault
         BEGIN UPDATE vault_revision SET revision = revision + 1 WHERE id=1; END;
         COMMIT;",
    )
}

fn lock_vault(conn: &Mutex<Connection>) -> Result<MutexGuard<'_, Connection>, String> {
    conn.lock().map_err(|_| "Archivio occupato".into())
}

fn with_checked_transaction<T, F>(
    conn: &mut Connection,
    expected_revision: Option<i64>,
    commit_err: &str,
    mutate: F,
) -> Result<T, String>
where
    F: FnOnce(&Transaction<'_>) -> Result<T, String>,
{
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|_| "Archivio occupato")?;
    if read_revision(&tx).map_err(|_| "Lettura non riuscita")? != expected_revision {
        return Err("Archivio modificato. Chiudi e riapri l’app.".into());
    }
    let result = mutate(&tx)?;
    tx.commit().map_err(|_| commit_err)?;
    Ok(result)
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
    conn.execute_batch("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;")?;
    init_schema(&conn)?;
    Ok(Vault(Arc::new(Mutex::new(conn))))
}

async fn read_blocking(conn: Arc<Mutex<Connection>>) -> Result<Option<VaultSnapshot>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let conn = lock_vault(&conn)?;
        read(&conn).map_err(|_| "Lettura archivio non riuscita".into())
    })
    .await
    .map_err(|_| "Lettura archivio non riuscita".to_string())?
}

#[tauri::command]
pub async fn vault_read(state: State<'_, Vault>) -> Result<Option<VaultSnapshot>, String> {
    read_blocking(Arc::clone(&state.0)).await
}

fn read(conn: &Connection) -> rusqlite::Result<Option<VaultSnapshot>> {
    conn.query_row(
        "SELECT vault.envelope, vault_revision.revision FROM vault JOIN vault_revision USING (id) WHERE id=1",
        [],
        |row| {
            Ok(VaultSnapshot {
                envelope: row.get(0)?,
                revision: row.get(1)?,
            })
        },
    )
    .optional()
}

fn read_revision(conn: &Connection) -> rusqlite::Result<Option<i64>> {
    conn.query_row(
        "SELECT vault_revision.revision FROM vault JOIN vault_revision USING (id) WHERE id=1",
        [],
        |row| row.get(0),
    )
    .optional()
}

fn write(
    conn: &mut Connection,
    expected_revision: Option<i64>,
    value: String,
) -> Result<i64, String> {
    if value.len() > 50_000_000 {
        return Err("Archivio troppo grande".into());
    }
    with_checked_transaction(conn, expected_revision, "Salvataggio non riuscito", |tx| {
        tx.execute(
            "INSERT INTO vault (id,envelope) VALUES (1,?1) ON CONFLICT(id) DO UPDATE SET envelope=excluded.envelope",
            [value],
        )
        .map_err(|_| "Scrittura non riuscita")?;
        read_revision(tx)
            .ok()
            .flatten()
            .ok_or_else(|| "Scrittura non riuscita".to_string())
    })
}
async fn write_blocking(
    conn: Arc<Mutex<Connection>>,
    expected_revision: Option<i64>,
    value: String,
) -> Result<i64, String> {
    if value.len() > 50_000_000 {
        return Err("Archivio troppo grande".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let mut conn = lock_vault(&conn)?;
        write(&mut conn, expected_revision, value)
    })
    .await
    .map_err(|_| "Salvataggio non riuscito".to_string())?
}

#[tauri::command]
pub async fn vault_write(
    state: State<'_, Vault>,
    expected_revision: Option<i64>,
    value: String,
) -> Result<i64, String> {
    write_blocking(Arc::clone(&state.0), expected_revision, value).await
}
fn clear(conn: &mut Connection, expected_revision: Option<i64>) -> Result<(), String> {
    with_checked_transaction(conn, expected_revision, "Rimozione non riuscita", |tx| {
        tx.execute("DELETE FROM vault WHERE id=1", [])
            .map_err(|_| "Rimozione non riuscita")?;
        Ok(())
    })
}
async fn clear_blocking(
    conn: Arc<Mutex<Connection>>,
    expected_revision: Option<i64>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut conn = lock_vault(&conn)?;
        clear(&mut conn, expected_revision)
    })
    .await
    .map_err(|_| "Rimozione non riuscita".to_string())?
}

#[tauri::command]
pub async fn vault_clear(
    state: State<'_, Vault>,
    expected_revision: Option<i64>,
) -> Result<(), String> {
    clear_blocking(Arc::clone(&state.0), expected_revision).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::future::Future;
    use std::pin::pin;
    use std::task::{Context, Poll, Waker};

    fn test_vault() -> Vault {
        let conn = Connection::open_in_memory().unwrap();
        init_schema(&conn).unwrap();
        Vault(Arc::new(Mutex::new(conn)))
    }

    #[test]
    fn rejects_stale_writers_without_overwriting() {
        let mut conn = Connection::open_in_memory().unwrap();
        init_schema(&conn).unwrap();

        let rev1 = write(&mut conn, None, "encrypted-1".into()).unwrap();
        assert_eq!(rev1, 1);
        assert_eq!(
            write(&mut conn, None, "stale".into()),
            Err("Archivio modificato. Chiudi e riapri l’app.".into())
        );
        assert_eq!(
            read(&conn).unwrap(),
            Some(VaultSnapshot {
                envelope: "encrypted-1".into(),
                revision: 1,
            })
        );

        let rev2 = write(&mut conn, Some(1), "encrypted-2".into()).unwrap();
        assert_eq!(rev2, 2);
        assert_eq!(
            read(&conn).unwrap(),
            Some(VaultSnapshot {
                envelope: "encrypted-2".into(),
                revision: 2,
            })
        );

        let stale_err = write(&mut conn, Some(1), "stale-2".into()).unwrap_err();
        assert_eq!(stale_err, "Archivio modificato. Chiudi e riapri l’app.");
        assert_eq!(
            read(&conn).unwrap(),
            Some(VaultSnapshot {
                envelope: "encrypted-2".into(),
                revision: 2,
            })
        );

        assert_eq!(
            clear(&mut conn, Some(1)),
            Err("Archivio modificato. Chiudi e riapri l’app.".into())
        );
        assert_eq!(
            read(&conn).unwrap(),
            Some(VaultSnapshot {
                envelope: "encrypted-2".into(),
                revision: 2,
            })
        );
        clear(&mut conn, Some(2)).unwrap();
        assert_eq!(read(&conn).unwrap(), None);
    }

    #[test]
    fn migrates_legacy_two_column_vault_table_to_revision_one() {
        let mut conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE vault (id INTEGER PRIMARY KEY CHECK(id=1), envelope TEXT NOT NULL);
             INSERT INTO vault (id, envelope) VALUES (1, 'legacy-envelope');",
        )
        .unwrap();

        init_schema(&conn).unwrap();
        // Calling init_schema again must be idempotent.
        init_schema(&conn).unwrap();

        assert_eq!(
            read(&conn).unwrap(),
            Some(VaultSnapshot {
                envelope: "legacy-envelope".into(),
                revision: 1,
            })
        );

        assert!(write(&mut conn, None, "stale".into()).is_err());
        let rev2 = write(&mut conn, Some(1), "upgraded-envelope".into()).unwrap();
        assert_eq!(rev2, 2);
        assert_eq!(
            read(&conn).unwrap(),
            Some(VaultSnapshot {
                envelope: "upgraded-envelope".into(),
                revision: 2,
            })
        );
    }

    #[test]
    fn stale_session_cannot_overwrite_an_archive_created_after_a_reset() {
        let mut conn = Connection::open_in_memory().unwrap();
        init_schema(&conn).unwrap();
        let stale = write(&mut conn, None, "old-archive".into()).unwrap();

        clear(&mut conn, Some(stale)).unwrap();
        let mut current = write(&mut conn, None, "new-archive".into()).unwrap();
        assert!(current > stale);
        for save in 0..3 {
            assert!(write(&mut conn, Some(stale), "old-archive".into()).is_err());
            assert!(clear(&mut conn, Some(stale)).is_err());
            current = write(&mut conn, Some(current), format!("new-archive-{save}")).unwrap();
        }
        assert_eq!(read(&conn).unwrap().unwrap().envelope, "new-archive-2");
    }

    #[test]
    fn counts_writes_made_by_older_app_versions() {
        let mut conn = Connection::open_in_memory().unwrap();
        init_schema(&conn).unwrap();
        let revision = write(&mut conn, None, "encrypted-1".into()).unwrap();
        // Statement used by the versions that did not know the counter.
        conn.execute(
            "INSERT INTO vault (id,envelope) VALUES (1,?1) ON CONFLICT(id) DO UPDATE SET envelope=excluded.envelope",
            ["from-older-version"],
        )
        .unwrap();
        assert!(write(&mut conn, Some(revision), "stale".into()).is_err());
        assert_eq!(read(&conn).unwrap().unwrap().envelope, "from-older-version");
    }

    #[test]
    fn rejects_oversized_payload_without_overwriting() {
        let mut conn = Connection::open_in_memory().unwrap();
        init_schema(&conn).unwrap();
        let rev1 = write(&mut conn, None, "encrypted-1".into()).unwrap();
        assert_eq!(rev1, 1);
        let oversized = "a".repeat(50_000_001);
        assert_eq!(
            write(&mut conn, Some(1), oversized),
            Err("Archivio troppo grande".into())
        );
        assert_eq!(
            read(&conn).unwrap(),
            Some(VaultSnapshot {
                envelope: "encrypted-1".into(),
                revision: 1,
            })
        );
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

            let rev1 = write_blocking(Arc::clone(&vault.0), None, "encrypted-1".into())
                .await
                .unwrap();
            assert_eq!(rev1, 1);
            assert_eq!(
                read_blocking(Arc::clone(&vault.0)).await.unwrap(),
                Some(VaultSnapshot {
                    envelope: "encrypted-1".into(),
                    revision: 1,
                })
            );

            let stale_write = write_blocking(Arc::clone(&vault.0), None, "stale".into())
                .await
                .unwrap_err();
            assert_eq!(stale_write, "Archivio modificato. Chiudi e riapri l’app.");
            assert_eq!(
                read_blocking(Arc::clone(&vault.0)).await.unwrap(),
                Some(VaultSnapshot {
                    envelope: "encrypted-1".into(),
                    revision: 1,
                })
            );

            // Oversized payload is rejected early without spawning or acquiring the mutex.
            let _guard = vault.0.lock().unwrap();
            let oversized = "a".repeat(50_000_001);
            let mut cx = Context::from_waker(Waker::noop());
            let mut size_fut = pin!(write_blocking(Arc::clone(&vault.0), Some(1), oversized,));
            let Poll::Ready(Err(size_err)) = size_fut.as_mut().poll(&mut cx) else {
                panic!("expected oversized write to fail immediately");
            };
            assert_eq!(size_err, "Archivio troppo grande");
            drop(_guard);

            let stale_clear = clear_blocking(Arc::clone(&vault.0), Some(99))
                .await
                .unwrap_err();
            assert_eq!(stale_clear, "Archivio modificato. Chiudi e riapri l’app.");

            clear_blocking(Arc::clone(&vault.0), Some(1)).await.unwrap();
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
            assert_eq!(write_fut.await.unwrap(), 1);

            let guard = vault.0.lock().unwrap();
            let mut read_fut = pin!(read_blocking(Arc::clone(&vault.0)));
            assert!(matches!(read_fut.as_mut().poll(&mut cx), Poll::Pending));
            drop(guard);
            assert_eq!(
                read_fut.await.unwrap(),
                Some(VaultSnapshot {
                    envelope: "from-worker".into(),
                    revision: 1,
                })
            );

            let guard = vault.0.lock().unwrap();
            let mut clear_fut = pin!(clear_blocking(Arc::clone(&vault.0), Some(1)));
            assert!(matches!(clear_fut.as_mut().poll(&mut cx), Poll::Pending));
            drop(guard);
            clear_fut.await.unwrap();
            assert_eq!(read_blocking(Arc::clone(&vault.0)).await.unwrap(), None);
        });
    }
}
