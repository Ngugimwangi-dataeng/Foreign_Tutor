import os
import unittest
from unittest.mock import patch

from backend.bootstrap_admin import main, provision_initial_admin


class BootstrapAdminTests(unittest.TestCase):
    def test_creates_first_admin_with_hashed_credentials(self):
        connection = _FakeBootstrapConnection()
        with (
            patch("backend.bootstrap_admin.get_conn", return_value=connection),
            patch(
                "backend.bootstrap_admin.hash_password",
                side_effect=lambda value: f"hashed:{value}",
            ),
        ):
            provision_initial_admin(
                "First Admin",
                "admin@example.test",
                "a-strong-password-value",
                "583741",
            )

        insert = next(
            params
            for query, params in connection.queries
            if "INSERT INTO users" in query
        )
        self.assertEqual(insert[1:3], ("First Admin", "admin@example.test"))
        self.assertEqual(insert[3], "hashed:a-strong-password-value")
        self.assertEqual(insert[4], "hashed:583741")
        self.assertTrue(connection.committed)
        self.assertTrue(connection.closed)

    def test_refuses_to_create_a_second_admin(self):
        connection = _FakeBootstrapConnection(existing_admin=True)
        with patch("backend.bootstrap_admin.get_conn", return_value=connection):
            with self.assertRaisesRegex(RuntimeError, "administrator already exists"):
                provision_initial_admin(
                    "Another Admin",
                    "other@example.test",
                    "a-strong-password-value",
                    "583741",
                )

        self.assertFalse(any("INSERT INTO users" in query for query, _ in connection.queries))
        self.assertFalse(connection.committed)
        self.assertTrue(connection.closed)

    def test_refuses_to_promote_an_existing_email(self):
        connection = _FakeBootstrapConnection(existing_email=True)
        with patch("backend.bootstrap_admin.get_conn", return_value=connection):
            with self.assertRaisesRegex(RuntimeError, "email already belongs"):
                provision_initial_admin(
                    "Existing User",
                    "existing@example.test",
                    "a-strong-password-value",
                    "583741",
                )

        self.assertFalse(any("INSERT INTO users" in query for query, _ in connection.queries))
        self.assertFalse(connection.committed)

    def test_main_requires_valid_bootstrap_environment(self):
        environment = {
            "SEED_TUTOR_NAME": "First Admin",
            "SEED_TUTOR_EMAIL": "admin@example.test",
            "SEED_TUTOR_PASSWORD": "a-strong-password-value",
            "SEED_TUTOR_PIN": "123456",
        }
        with (
            patch.dict(os.environ, environment),
            patch("backend.bootstrap_admin.provision_initial_admin") as provision,
        ):
            with self.assertRaises(SystemExit):
                main()
        provision.assert_not_called()

    def test_main_normalizes_email_and_reports_success(self):
        environment = {
            "SEED_TUTOR_NAME": "First Admin",
            "SEED_TUTOR_EMAIL": "ADMIN@example.test",
            "SEED_TUTOR_PASSWORD": "a-strong-password-value",
            "SEED_TUTOR_PIN": "583741",
        }
        with (
            patch.dict(os.environ, environment),
            patch("backend.bootstrap_admin.provision_initial_admin") as provision,
            patch("builtins.print") as print_message,
        ):
            main()

        provision.assert_called_once_with(
            "First Admin",
            "admin@example.test",
            "a-strong-password-value",
            "583741",
        )
        print_message.assert_called_once()


class _FakeBootstrapCursor:
    def __init__(self, row=None):
        self.row = row

    def fetchone(self):
        return self.row


class _FakeBootstrapConnection:
    def __init__(self, existing_admin=False, existing_email=False):
        self.existing_admin = existing_admin
        self.existing_email = existing_email
        self.queries = []
        self.committed = False
        self.closed = False

    def execute(self, query, params=()):
        self.queries.append((query, params))
        if "WHERE role = 'tutor' AND is_admin = TRUE" in query:
            return _FakeBootstrapCursor({"id": 1} if self.existing_admin else None)
        if "WHERE LOWER(email) = %s" in query:
            return _FakeBootstrapCursor({"id": 2} if self.existing_email else None)
        return _FakeBootstrapCursor()

    def commit(self):
        self.committed = True

    def close(self):
        self.closed = True


if __name__ == "__main__":
    unittest.main()
