#!/usr/bin/env python3

from __future__ import annotations

import os
import re
import uuid

from backend.app import get_conn, hash_password


_BOOTSTRAP_LOCK_ID = 724601938
_DISALLOWED_PINS = {"000000", "111111", "123456", "654321", "999999", "202688"}


def provision_initial_admin(
    full_name: str, email: str, password: str, pin: str
) -> None:
    conn = get_conn()
    try:
        conn.execute("SELECT pg_advisory_xact_lock(%s)", (_BOOTSTRAP_LOCK_ID,))
        existing_admin = conn.execute(
            """
            SELECT id FROM users
            WHERE role = 'tutor' AND is_admin = TRUE
            LIMIT 1
            """
        ).fetchone()
        if existing_admin:
            raise RuntimeError(
                "A tutor administrator already exists; bootstrap did not change any accounts."
            )

        existing_email = conn.execute(
            "SELECT id FROM users WHERE LOWER(email) = %s LIMIT 1", (email,)
        ).fetchone()
        if existing_email:
            raise RuntimeError(
                "That email already belongs to an account; bootstrap did not change it."
            )

        conn.execute(
            """
            INSERT INTO users (
                uid, full_name, email, password_hash, role, is_admin,
                admin_pin_hash, is_active
            )
            VALUES (%s, %s, %s, %s, 'tutor', TRUE, %s, TRUE)
            """,
            (
                f"tutor-{uuid.uuid4()}",
                full_name,
                email,
                hash_password(password),
                hash_password(pin),
            ),
        )
        conn.commit()
    finally:
        conn.close()


def main() -> None:
    full_name = os.environ.get("SEED_TUTOR_NAME", "").strip()
    email = os.environ.get("SEED_TUTOR_EMAIL", "").strip().lower()
    password = os.environ.get("SEED_TUTOR_PASSWORD", "")
    pin = os.environ.get("SEED_TUTOR_PIN", "")

    if (
        not full_name
        or len(full_name) > 150
        or not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", email)
        or len(email) > 200
        or len(password) < 16
        or len(password) > 1024
        or not re.fullmatch(r"\d{6}", pin)
        or pin in _DISALLOWED_PINS
    ):
        raise SystemExit(
            "Set SEED_TUTOR_NAME, SEED_TUTOR_EMAIL, a unique SEED_TUTOR_PASSWORD "
            "(16+ characters), and a non-default six-digit SEED_TUTOR_PIN."
        )

    provision_initial_admin(full_name, email, password, pin)
    print("Initial tutor administrator created. Sign in with the configured account.")


if __name__ == "__main__":
    main()
