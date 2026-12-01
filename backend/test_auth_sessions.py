import os
import unittest
from unittest.mock import patch

from backend.app import (
    LEGACY_DEFAULT_TUTOR_PASSWORD,
    LEGACY_DEFAULT_TUTOR_PIN,
    SESSION_MAX_AGE_SECONDS,
    create_session_token,
    hash_password,
    session_signing_key,
    session_uid_from_token,
    verify_password,
)


class SessionTokenTests(unittest.TestCase):
    def test_valid_session_token_returns_uid(self):
        with patch.dict(os.environ, {"AUTH_SESSION_SECRET": "k" * 32}):
            token = create_session_token("student-123")
            self.assertEqual(session_uid_from_token(token), "student-123")

    def test_tampered_session_token_is_rejected(self):
        with patch.dict(os.environ, {"AUTH_SESSION_SECRET": "k" * 32}):
            token = create_session_token("student-123")
            tampered_token = token[:-1] + ("A" if token[-1] != "A" else "B")
            self.assertIsNone(session_uid_from_token(tampered_token))

    def test_expired_session_token_is_rejected(self):
        with patch.dict(os.environ, {"AUTH_SESSION_SECRET": "k" * 32}):
            with patch("backend.app.time.time", return_value=1_000_000):
                token = create_session_token("student-123")
            with patch(
                "backend.app.time.time",
                return_value=1_000_000 + SESSION_MAX_AGE_SECONDS,
            ):
                self.assertIsNone(session_uid_from_token(token))

    def test_short_session_secret_is_rejected(self):
        with patch.dict(os.environ, {"AUTH_SESSION_SECRET": "k" * 31}):
            with self.assertRaises(RuntimeError):
                session_signing_key()

    def test_previous_default_credentials_can_be_detected_for_rotation(self):
        self.assertTrue(
            verify_password(
                LEGACY_DEFAULT_TUTOR_PASSWORD,
                hash_password(LEGACY_DEFAULT_TUTOR_PASSWORD),
            )
        )
        self.assertTrue(
            verify_password(
                LEGACY_DEFAULT_TUTOR_PIN,
                hash_password(LEGACY_DEFAULT_TUTOR_PIN),
            )
        )


if __name__ == "__main__":
    unittest.main()
