use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::Serialize;
use std::sync::Mutex;
use tauri::{Manager, State};

pub struct Vault(pub Mutex<Connection>);

#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct VaultSnapshot {
    pub envelope: String,
    pub revision: i64,
}

fn init_schema(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS vault (id INTEGER PRIMARY KEY CHECK(id=1), envelope TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1);",
    )?;
    let has_revision = {
        let mut stmt = conn.prepare("PRAGMA table_info(vault)")?;
        let mut rows = stmt.query([])?;
        let mut found = false;
        while let Some(row) = rows.next()? {
            let name: String = row.get(1)?;
            if name == "revision" {
                found = true;
                break;
            }
        }
        found
    };
    if !has_revision {
        conn.execute_batch("ALTER TABLE vault ADD COLUMN revision INTEGER NOT NULL DEFAULT 1;")?;
    }
    Ok(())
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
    Ok(Vault(Mutex::new(conn)))
}

#[tauri::command]
pub fn vault_read(state: State<'_, Vault>) -> Result<Option<VaultSnapshot>, String> {
    let conn = state.0.lock().map_err(|_| "Archivio occupato")?;
    read(&conn).map_err(|_| "Lettura archivio non riuscita".into())
}

fn read(conn: &Connection) -> rusqlite::Result<Option<VaultSnapshot>> {
    conn.query_row(
        "SELECT envelope, revision FROM vault WHERE id=1",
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
    conn.query_row("SELECT revision FROM vault WHERE id=1", [], |row| {
        row.get(0)
    })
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
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|_| "Archivio occupato")?;
    if read_revision(&tx).map_err(|_| "Lettura non riuscita")? != expected_revision {
        return Err("Archivio modificato. Chiudi e riapri l’app.".into());
    }
    let next_revision = expected_revision
        .unwrap_or(0)
        .checked_add(1)
        .ok_or_else(|| "Scrittura non riuscita".to_string())?;
    tx.execute(
        "INSERT INTO vault (id, envelope, revision) VALUES (1, ?1, ?2) ON CONFLICT(id) DO UPDATE SET envelope=excluded.envelope, revision=excluded.revision",
        params![value, next_revision],
    )
    .map_err(|_| "Scrittura non riuscita")?;
    tx.commit().map_err(|_| "Salvataggio non riuscito")?;
    Ok(next_revision)
}

#[tauri::command]
pub fn vault_write(
    state: State<'_, Vault>,
    expected_revision: Option<i64>,
    value: String,
) -> Result<i64, String> {
    let mut conn = state.0.lock().map_err(|_| "Archivio occupato")?;
    write(&mut conn, expected_revision, value)
}

fn clear(conn: &mut Connection, expected_revision: Option<i64>) -> Result<(), String> {
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|_| "Archivio occupato")?;
    if read_revision(&tx).map_err(|_| "Lettura non riuscita")? != expected_revision {
        return Err("Archivio modificato. Chiudi e riapri l’app.".into());
    }
    tx.execute("DELETE FROM vault WHERE id=1", [])
        .map_err(|_| "Rimozione non riuscita")?;
    tx.commit().map_err(|_| "Rimozione non riuscita".into())
}

#[tauri::command]
pub fn vault_clear(state: State<'_, Vault>, expected_revision: Option<i64>) -> Result<(), String> {
    let mut conn = state.0.lock().map_err(|_| "Archivio occupato")?;
    clear(&mut conn, expected_revision)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_stale_writers_without_overwriting() {
        let mut conn = Connection::open_in_memory().unwrap();
        init_schema(&conn).unwrap();

        let rev1 = write(&mut conn, None, "encrypted-1".into()).unwrap();
        assert_eq!(rev1, 1);
        assert!(write(&mut conn, None, "stale".into()).is_err());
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

        assert!(clear(&mut conn, Some(1)).is_err());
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
}
