"""SQLite database initialization and data access helpers for Medical Chatbot."""

from __future__ import annotations

import os
import sqlite3
from contextlib import contextmanager
from typing import Any, Dict, Iterator, List, Optional

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
INSTANCE_DIR = os.path.join(BASE_DIR, "instance")
DEFAULT_DB_PATH = os.getenv("DATABASE_PATH", os.path.join(INSTANCE_DIR, "medical_chatbot.db"))


class DatabaseError(Exception):
    """Raised when a SQLite operation fails."""


def _resolve_db_path(db_path: Optional[str] = None) -> str:
    return db_path or os.getenv("DATABASE_PATH") or DEFAULT_DB_PATH


def get_db_connection(db_path: Optional[str] = None) -> sqlite3.Connection:
    """Open a SQLite connection with dictionary-like Row access and foreign keys enabled."""
    target_path = _resolve_db_path(db_path)
    parent_dir = os.path.dirname(os.path.abspath(target_path))
    if parent_dir:
        os.makedirs(parent_dir, exist_ok=True)

    try:
        conn = sqlite3.connect(target_path, timeout=15.0, check_same_thread=False)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON;")
        return conn
    except sqlite3.Error as exc:
        raise DatabaseError(f"Failed to connect to database: {exc}") from exc


@contextmanager
def db_session(db_path: Optional[str] = None) -> Iterator[sqlite3.Connection]:
    """Context manager that commits on success, rolls back on error, and always closes."""
    conn = get_db_connection(db_path)
    try:
        yield conn
        conn.commit()
    except sqlite3.IntegrityError:
        conn.rollback()
        raise
    except sqlite3.Error as exc:
        conn.rollback()
        raise DatabaseError(f"Database operation failed: {exc}") from exc
    finally:
        conn.close()


def init_db(db_path: Optional[str] = None) -> str:
    """Create tables and indexes if they do not exist and enable WAL journaling."""
    target_path = _resolve_db_path(db_path)
    with db_session(target_path) as conn:
        conn.execute("PRAGMA journal_mode = WAL;")
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS users (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                email TEXT NOT NULL UNIQUE,
                password_hash TEXT NOT NULL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );

            CREATE TABLE IF NOT EXISTS conversations (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER NOT NULL,
                title TEXT NOT NULL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS messages (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                conversation_id INTEGER NOT NULL,
                role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
                content TEXT NOT NULL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
            );

            CREATE INDEX IF NOT EXISTS idx_users_email
                ON users(email);

            CREATE INDEX IF NOT EXISTS idx_conversations_user_updated
                ON conversations(user_id, updated_at DESC, id DESC);

            CREATE INDEX IF NOT EXISTS idx_messages_conversation_created
                ON messages(conversation_id, created_at ASC, id ASC);
            """
        )
    return target_path


def _row_to_dict(row: Optional[sqlite3.Row]) -> Optional[Dict[str, Any]]:
    return dict(row) if row is not None else None


# ---------------------------------------------------------------------------
# User Queries
# ---------------------------------------------------------------------------

def create_user(
    name: str,
    email: str,
    password_hash: str,
    db_path: Optional[str] = None,
) -> Dict[str, Any]:
    """Insert a new user and return the created record (without password_hash)."""
    normalized_email = email.strip().lower()
    with db_session(db_path) as conn:
        cursor = conn.execute(
            """
            INSERT INTO users (name, email, password_hash)
            VALUES (?, ?, ?)
            """,
            (name.strip(), normalized_email, password_hash),
        )
        user_id = cursor.lastrowid
        row = conn.execute(
            "SELECT id, name, email, created_at FROM users WHERE id = ?",
            (user_id,),
        ).fetchone()
        return dict(row)


def get_user_by_email(email: str, db_path: Optional[str] = None) -> Optional[Dict[str, Any]]:
    """Fetch a user record (including password_hash for verification) by email."""
    normalized_email = email.strip().lower()
    with db_session(db_path) as conn:
        row = conn.execute(
            "SELECT id, name, email, password_hash, created_at FROM users WHERE email = ?",
            (normalized_email,),
        ).fetchone()
        return _row_to_dict(row)


def get_user_by_id(user_id: int, db_path: Optional[str] = None) -> Optional[Dict[str, Any]]:
    """Fetch public user profile fields by ID (never returns password_hash)."""
    with db_session(db_path) as conn:
        row = conn.execute(
            "SELECT id, name, email, created_at FROM users WHERE id = ?",
            (user_id,),
        ).fetchone()
        return _row_to_dict(row)


# ---------------------------------------------------------------------------
# Conversation Queries
# ---------------------------------------------------------------------------

def create_conversation(
    user_id: int,
    title: str = "New Conversation",
    db_path: Optional[str] = None,
) -> Dict[str, Any]:
    """Create a conversation owned by user_id."""
    clean_title = (title or "New Conversation").strip()[:120] or "New Conversation"
    with db_session(db_path) as conn:
        cursor = conn.execute(
            """
            INSERT INTO conversations (user_id, title)
            VALUES (?, ?)
            """,
            (user_id, clean_title),
        )
        conv_id = cursor.lastrowid
        row = conn.execute(
            """
            SELECT id, user_id, title, created_at, updated_at
            FROM conversations
            WHERE id = ?
            """,
            (conv_id,),
        ).fetchone()
        return dict(row)


def get_user_conversations(user_id: int, db_path: Optional[str] = None) -> List[Dict[str, Any]]:
    """Return all conversations owned by user_id, sorted by updated_at descending."""
    with db_session(db_path) as conn:
        rows = conn.execute(
            """
            SELECT id, user_id, title, created_at, updated_at
            FROM conversations
            WHERE user_id = ?
            ORDER BY updated_at DESC, id DESC
            """,
            (user_id,),
        ).fetchall()
        return [dict(r) for r in rows]


def get_conversation_for_user(
    conversation_id: int,
    user_id: int,
    db_path: Optional[str] = None,
) -> Optional[Dict[str, Any]]:
    """Fetch a conversation only if it belongs to user_id."""
    with db_session(db_path) as conn:
        row = conn.execute(
            """
            SELECT id, user_id, title, created_at, updated_at
            FROM conversations
            WHERE id = ? AND user_id = ?
            """,
            (conversation_id, user_id),
        ).fetchone()
        return _row_to_dict(row)


def update_conversation_title(
    conversation_id: int,
    user_id: int,
    title: str,
    db_path: Optional[str] = None,
) -> bool:
    """Update conversation title if owned by user_id."""
    clean_title = (title or "New Conversation").strip()[:120] or "New Conversation"
    with db_session(db_path) as conn:
        cursor = conn.execute(
            """
            UPDATE conversations
            SET title = ?, updated_at = CURRENT_TIMESTAMP
            WHERE id = ? AND user_id = ?
            """,
            (clean_title, conversation_id, user_id),
        )
        return cursor.rowcount > 0


def touch_conversation(conversation_id: int, db_path: Optional[str] = None) -> None:
    """Refresh updated_at timestamp on a conversation."""
    with db_session(db_path) as conn:
        conn.execute(
            """
            UPDATE conversations
            SET updated_at = CURRENT_TIMESTAMP
            WHERE id = ?
            """,
            (conversation_id,),
        )


def delete_conversation_for_user(
    conversation_id: int,
    user_id: int,
    db_path: Optional[str] = None,
) -> bool:
    """Delete a conversation owned by user_id (messages cascade automatically)."""
    with db_session(db_path) as conn:
        cursor = conn.execute(
            """
            DELETE FROM conversations
            WHERE id = ? AND user_id = ?
            """,
            (conversation_id, user_id),
        )
        return cursor.rowcount > 0


# ---------------------------------------------------------------------------
# Message Queries
# ---------------------------------------------------------------------------

def add_message(
    conversation_id: int,
    role: str,
    content: str,
    db_path: Optional[str] = None,
) -> Dict[str, Any]:
    """Insert a message into a conversation and bump the conversation's updated_at."""
    if role not in ("user", "assistant"):
        raise ValueError("Message role must be 'user' or 'assistant'")

    with db_session(db_path) as conn:
        cursor = conn.execute(
            """
            INSERT INTO messages (conversation_id, role, content)
            VALUES (?, ?, ?)
            """,
            (conversation_id, role, content),
        )
        conn.execute(
            """
            UPDATE conversations
            SET updated_at = CURRENT_TIMESTAMP
            WHERE id = ?
            """,
            (conversation_id,),
        )
        msg_id = cursor.lastrowid
        row = conn.execute(
            """
            SELECT id, conversation_id, role, content, created_at
            FROM messages
            WHERE id = ?
            """,
            (msg_id,),
        ).fetchone()
        return dict(row)


def get_conversation_messages(
    conversation_id: int,
    user_id: int,
    db_path: Optional[str] = None,
) -> Optional[List[Dict[str, Any]]]:
    """
    Return chronological messages for a conversation if owned by user_id.
    Returns None if the conversation does not exist or belongs to another user.
    """
    with db_session(db_path) as conn:
        owner_row = conn.execute(
            "SELECT id FROM conversations WHERE id = ? AND user_id = ?",
            (conversation_id, user_id),
        ).fetchone()
        if owner_row is None:
            return None

        rows = conn.execute(
            """
            SELECT id, conversation_id, role, content, created_at
            FROM messages
            WHERE conversation_id = ?
            ORDER BY created_at ASC, id ASC
            """,
            (conversation_id,),
        ).fetchall()
        return [dict(r) for r in rows]
