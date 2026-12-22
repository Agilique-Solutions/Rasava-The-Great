use uuid::Uuid;

/// Generates a time-ordered UUIDv7 in Rust so SQLite and PostgreSQL store identical IDs.
pub fn new_uuid_v7() -> Uuid {
    Uuid::now_v7()
}
