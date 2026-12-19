#!/usr/bin/env python3


from __future__ import annotations

import base64
import binascii
import hashlib
import hmac
import json
import mimetypes
import os
import random
import re
import secrets
import threading
import time
import uuid
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from http import HTTPStatus
from http.cookies import CookieError, SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, quote, unquote, urlparse
from urllib.error import HTTPError, URLError
from urllib.request import Request as URLRequest, urlopen

import psycopg
from dotenv import load_dotenv
from psycopg.rows import dict_row

ROOT_DIR = Path(__file__).resolve().parent.parent
BACKEND_DIR = Path(__file__).resolve().parent
DJANGO_DIR = ROOT_DIR / "lugha_tutor"
PUBLIC_DIR = ROOT_DIR / "public"
DIST_DIR = ROOT_DIR / "dist"

load_dotenv(DJANGO_DIR / ".env")
load_dotenv(ROOT_DIR / ".env")

MATERIALS_MEDIA_DIR = Path(
    os.environ.get("LUGHA_PRIVATE_MEDIA_DIR", BACKEND_DIR / "private_media")
).expanduser().resolve()
UPLOAD_CHUNK_SIZE = 1024 * 1024

DB_LOCK = threading.RLock()
PASSWORD_HASH_ITERATIONS = 600_000
SESSION_COOKIE_NAME = "lugha_session"
SESSION_MAX_AGE_SECONDS = 8 * 60 * 60
# Used only to identify and force rotation of hashes created by the old fallback.
LEGACY_DEFAULT_TUTOR_PASSWORD = "password123"
LEGACY_DEFAULT_TUTOR_PIN = "202688"

# In-memory rate limiter for Tutor/Admin 3-factor login (5 failed attempts -> 30s lockout)
TUTOR_LOGIN_LOCK = threading.Lock()
TUTOR_FAILED_ATTEMPTS: dict[str, dict[str, float | int]] = {}
MAX_TUTOR_ATTEMPTS = 5
TUTOR_LOCKOUT_SECONDS = 30


class DatabaseConnection:
    def __init__(self, connection: psycopg.Connection):
        self._connection = connection

    def execute(self, query: str, params=()):
        return self._connection.execute(query, params)

    def executemany(self, query: str, params_seq):
        return self._connection.cursor().executemany(query, params_seq)

    def commit(self) -> None:
        self._connection.commit()

    def close(self) -> None:
        self._connection.close()

    def rollback(self) -> None:
        self._connection.rollback()


def now_str() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")


def json_default(value):
    if isinstance(value, Decimal):
        return float(value)
    if isinstance(value, (date, datetime)):
        return value.isoformat()
    raise TypeError(f"Object of type {type(value).__name__} is not JSON serializable")


def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac(
        "sha256", password.encode("utf-8"), salt, PASSWORD_HASH_ITERATIONS
    )
    encoded_salt = base64.urlsafe_b64encode(salt).decode("ascii")
    encoded_digest = base64.urlsafe_b64encode(digest).decode("ascii")
    return f"pbkdf2_sha256${PASSWORD_HASH_ITERATIONS}${encoded_salt}${encoded_digest}"


def verify_password(password: str, password_hash: str) -> bool:
    if not password or not password_hash:
        return False
    try:
        parts = password_hash.split("$")
        if parts[0] == "pbkdf2_sha256" and len(parts) == 4:
            _, iterations_text, encoded_salt, encoded_digest = parts
            iterations = int(iterations_text)
            if not 100_000 <= iterations <= 2_000_000:
                return False
            salt = base64.b64decode(encoded_salt, altchars=b"-_", validate=True)
            expected_digest = base64.b64decode(
                encoded_digest, altchars=b"-_", validate=True
            )
            actual_digest = hashlib.pbkdf2_hmac(
                "sha256", password.encode("utf-8"), salt, iterations
            )
            return hmac.compare_digest(actual_digest, expected_digest)

        if parts[0] == "scrypt" and len(parts) == 3:
            _, encoded_salt, encoded_digest = parts
            salt = base64.b64decode(encoded_salt, altchars=b"-_", validate=True)
            expected_digest = base64.b64decode(
                encoded_digest, altchars=b"-_", validate=True
            )
            actual_digest = hashlib.scrypt(
                password.encode("utf-8"),
                salt=salt,
                n=16384,
                r=8,
                p=1,
                dklen=len(expected_digest),
            )
            return hmac.compare_digest(actual_digest, expected_digest)
    except (ValueError, binascii.Error):
        return False

    return False


def session_signing_key() -> bytes:
    secret = os.environ.get("AUTH_SESSION_SECRET", "")
    key = secret.encode("utf-8")
    if len(key) < 32:
        raise RuntimeError("AUTH_SESSION_SECRET must contain at least 32 bytes.")
    return key


def create_session_token(uid: str, auth_version: int = 0) -> str:
    expires_at = int(time.time()) + SESSION_MAX_AGE_SECONDS
    payload = f"{uid}.{auth_version}.{expires_at}"
    signature = hmac.new(
        session_signing_key(), payload.encode("utf-8"), hashlib.sha256
    ).digest()
    encoded_signature = base64.urlsafe_b64encode(signature).decode("ascii").rstrip("=")
    return f"{payload}.{encoded_signature}"


def session_claims_from_token(token: str) -> tuple[str, int] | None:
    parts = token.split(".")
    if len(parts) == 3:
        uid, expires_at_text, provided_signature = parts
        auth_version = 0
        payload = f"{uid}.{expires_at_text}"
    elif len(parts) == 4:
        uid, auth_version_text, expires_at_text, provided_signature = parts
        try:
            auth_version = int(auth_version_text)
        except ValueError:
            return None
        if auth_version < 0:
            return None
        payload = f"{uid}.{auth_version_text}.{expires_at_text}"
    else:
        return None
    if not re.fullmatch(r"[A-Za-z0-9_-]+", uid) or not re.fullmatch(
        r"[A-Za-z0-9_-]+", provided_signature
    ):
        return None
    try:
        expires_at = int(expires_at_text)
    except ValueError:
        return None

    now = int(time.time())
    if expires_at <= now or expires_at > now + SESSION_MAX_AGE_SECONDS:
        return None

    expected_signature = base64.urlsafe_b64encode(
        hmac.new(session_signing_key(), payload.encode("utf-8"), hashlib.sha256).digest()
    ).decode("ascii").rstrip("=")
    if not hmac.compare_digest(provided_signature, expected_signature):
        return None
    return uid, auth_version


def session_uid_from_token(token: str) -> str | None:
    claims = session_claims_from_token(token)
    return claims[0] if claims else None


def auth_user_payload(row: dict) -> dict:
    created_at = row["created_at"]
    if isinstance(created_at, (date, datetime)):
        created_at = created_at.isoformat()
    role = str(row["role"])
    is_admin = role == "tutor" and bool(row["is_admin"])
    return {
        "uid": row["uid"],
        "fullName": row["full_name"],
        "email": row["email"],
        "role": role,
        "isAdmin": is_admin,
        "isSuspended": not bool(row["is_active"]),
        "hasTestAccess": bool(row.get("has_test_access", False)),
        "createdAt": str(created_at),
    }


class PaystackRequestError(RuntimeError):
    pass


def paystack_request(endpoint: str, payload: dict | None = None) -> dict:
    secret_key = os.environ.get("PAYSTACK_SECRET_KEY") or os.environ.get(
        "LUGHA_PAYSTACK_SECRET_KEY"
    )
    if not secret_key:
        raise PaystackRequestError("Paystack is not configured on the server.")

    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    request = URLRequest(
        f"https://api.paystack.co/{endpoint.lstrip('/')}",
        data=data,
        headers={
            "Authorization": f"Bearer {secret_key}",
            "Content-Type": "application/json",
            "Accept": "application/json",
            "User-Agent": "LughaSmart/1.0 (+https://foreign-tutor.onrender.com/)",
        },
        method="POST" if payload is not None else "GET",
    )
    try:
        with urlopen(request, timeout=20) as response:
            response_body = response.read()
    except HTTPError as error:
        body = error.read().decode("utf-8", errors="replace")
        print(f"PAYSTACK HTTP {error.code}: {body}", flush=True)
        raise PaystackRequestError("Paystack could not be reached. Please try again.") from error
    except (URLError, TimeoutError) as error:
        print(f"PAYSTACK NETWORK ERROR: {error}", flush=True)
        raise PaystackRequestError("Paystack could not be reached. Please try again.") from error

    try:
        response_json = json.loads(response_body)
    except (json.JSONDecodeError, UnicodeDecodeError) as error:
        raise PaystackRequestError("Paystack returned an invalid response.") from error
    if not isinstance(response_json, dict):
        raise PaystackRequestError("Paystack returned an invalid response.")
    return response_json

def database_name() -> str:
    database_url = os.environ.get("LUGHA_DATABASE_URL")
    if not database_url:
        raise RuntimeError(
            "LUGHA_DATABASE_URL is not set. Add it to your environment / .env file."
        )
    return psycopg.conninfo.conninfo_to_dict(database_url).get("dbname", "unknown")


def get_conn() -> DatabaseConnection:
    database_url = os.environ.get("LUGHA_DATABASE_URL")
    if not database_url:
        raise RuntimeError(
            "LUGHA_DATABASE_URL is not set. Add it to your environment / .env file."
        )
    return DatabaseConnection(
        psycopg.connect(
            database_url,
            row_factory=dict_row,
            connect_timeout=15,
        )
    )


def init_db() -> None:
    with DB_LOCK:
        conn = get_conn()
        try:
            required_tables = (
                "users",
                "courses",
                "enrollments",
                "live_sessions",
                "audio_submissions",
                "shared_materials",
                "word_game_scores",
                "security_audit_logs",
            )
            missing_tables = [
                table
                for table in required_tables
                if conn.execute(
                    "SELECT to_regclass(%s) AS table_name", (table,)
                ).fetchone()["table_name"]
                is None
            ]
            if missing_tables:
                raise RuntimeError(
                    "Apply schema.sql before starting the API; missing tables: "
                    + ", ".join(missing_tables)
                )

            migrations = (
                "ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_url TEXT DEFAULT NULL",
                "ALTER TABLE users ADD COLUMN IF NOT EXISTS has_test_access BOOLEAN NOT NULL DEFAULT FALSE",
                "ALTER TABLE users ADD COLUMN IF NOT EXISTS auth_session_version INTEGER NOT NULL DEFAULT 0",
                """
                CREATE UNIQUE INDEX IF NOT EXISTS idx_single_test_access_account
                ON users(has_test_access) WHERE has_test_access = TRUE
                """,
                "ALTER TABLE enrollments ADD COLUMN IF NOT EXISTS next_live_session TEXT DEFAULT 'Today at 18:00 EAT'",
                "ALTER TABLE enrollments ADD COLUMN IF NOT EXISTS payment_verified_by_tutor BOOLEAN NOT NULL DEFAULT FALSE",
                "ALTER TABLE enrollments ADD COLUMN IF NOT EXISTS tutor_confirmation_notes TEXT DEFAULT NULL",
                "ALTER TABLE enrollments ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ",
                "ALTER TABLE enrollments ADD COLUMN IF NOT EXISTS is_test_access BOOLEAN NOT NULL DEFAULT FALSE",
                """
                CREATE OR REPLACE VIEW daily_transaction_summary AS
                SELECT
                    DATE(enrolled_at AT TIME ZONE 'Africa/Nairobi') AS transaction_date,
                    COUNT(*) AS total_transactions,
                    COUNT(*) FILTER (WHERE payment_method = 'mpesa') AS mpesa_count,
                    COUNT(*) FILTER (WHERE payment_method = 'visa') AS visa_count,
                    COUNT(*) FILTER (WHERE plan_type = 'monthly_pass') AS monthly_pass_count,
                    COUNT(*) FILTER (WHERE plan_type = 'per_session') AS per_session_count,
                    COALESCE(
                        SUM(amount_kes) FILTER (WHERE payment_status = 'completed'),
                        0
                    ) AS total_revenue_kes
                FROM enrollments
                WHERE is_test_access = FALSE
                GROUP BY DATE(enrolled_at AT TIME ZONE 'Africa/Nairobi')
                ORDER BY transaction_date DESC
                """,
                "ALTER TABLE audio_submissions ADD COLUMN IF NOT EXISTS tutor_audio_url TEXT DEFAULT NULL",
                """
                ALTER TABLE word_game_scores
                ADD COLUMN IF NOT EXISTS course_id VARCHAR(64)
                    REFERENCES courses(id) ON DELETE CASCADE
                """,
                """
                CREATE TABLE IF NOT EXISTS word_game_items (
                    id VARCHAR(128) PRIMARY KEY,
                    course_id VARCHAR(64) NOT NULL
                        REFERENCES courses(id) ON DELETE CASCADE,
                    target_word VARCHAR(120) NOT NULL,
                    english_translation VARCHAR(120) NOT NULL,
                    clue VARCHAR(240) NOT NULL DEFAULT '',
                    lang_code VARCHAR(20) NOT NULL DEFAULT 'en-US',
                    audio_material_id VARCHAR(128)
                        REFERENCES shared_materials(id) ON DELETE SET NULL,
                    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
                    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                    UNIQUE(course_id, target_word)
                )
                """,
                """
                CREATE INDEX IF NOT EXISTS idx_word_game_items_course
                ON word_game_items(course_id)
                """,
                """
                CREATE INDEX IF NOT EXISTS idx_word_game_scores_course
                ON word_game_scores(course_id, played_at DESC)
                """,
                """
                UPDATE enrollments
                SET expires_at = enrolled_at + INTERVAL '30 days'
                WHERE plan_type = 'monthly_pass' AND payment_status = 'completed'
                  AND expires_at IS NULL
                """,
                """
                CREATE TABLE IF NOT EXISTS api_payment_transactions (
                    reference VARCHAR(120) PRIMARY KEY,
                    student_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                    course_id VARCHAR(64) NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
                    plan_type VARCHAR(20) NOT NULL CHECK (plan_type IN ('per_session', 'monthly_pass')),
                    amount_kes NUMERIC(10, 2) NOT NULL CHECK (amount_kes > 0),
                    payment_method VARCHAR(20) NOT NULL CHECK (payment_method IN ('mpesa', 'visa')),
                    status VARCHAR(30) NOT NULL DEFAULT 'initialized',
                    provider_response JSONB NOT NULL DEFAULT '{}'::jsonb,
                    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                    verified_at TIMESTAMPTZ
                )
                """,
                """
                CREATE INDEX IF NOT EXISTS idx_api_payments_student
                ON api_payment_transactions(student_id, created_at DESC)
                """,
                """
                CREATE TABLE IF NOT EXISTS subscription_periods (
                    id VARCHAR(128) PRIMARY KEY,
                    enrollment_id VARCHAR(128) NOT NULL REFERENCES enrollments(id) ON DELETE CASCADE,
                    payment_reference VARCHAR(120) NOT NULL UNIQUE
                        REFERENCES api_payment_transactions(reference),
                    starts_at TIMESTAMPTZ NOT NULL,
                    ends_at TIMESTAMPTZ NOT NULL,
                    makeup_status VARCHAR(20) NOT NULL DEFAULT 'available'
                        CHECK (makeup_status IN ('available', 'requested', 'scheduled', 'used')),
                    missed_session_id VARCHAR(128) REFERENCES live_sessions(id) ON DELETE SET NULL,
                    makeup_session_id VARCHAR(128) REFERENCES live_sessions(id) ON DELETE SET NULL,
                    requested_at TIMESTAMPTZ,
                    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
                )
                """,
                """
                CREATE TABLE IF NOT EXISTS class_attendance (
                    id BIGSERIAL PRIMARY KEY,
                    session_id VARCHAR(128) NOT NULL REFERENCES live_sessions(id) ON DELETE CASCADE,
                    enrollment_id VARCHAR(128) NOT NULL REFERENCES enrollments(id) ON DELETE CASCADE,
                    student_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                    attendance_status VARCHAR(20) NOT NULL
                        CHECK (attendance_status IN ('present', 'absent')),
                    subscription_period_id VARCHAR(128)
                        REFERENCES subscription_periods(id) ON DELETE SET NULL,
                    marked_by INTEGER NOT NULL REFERENCES users(id),
                    marked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                    UNIQUE(session_id, enrollment_id)
                )
                """,
                """
                CREATE INDEX IF NOT EXISTS idx_subscription_periods_enrollment
                ON subscription_periods(enrollment_id, ends_at DESC)
                """,
                """
                CREATE INDEX IF NOT EXISTS idx_class_attendance_student
                ON class_attendance(student_id, marked_at DESC)
                """,
                "ALTER TABLE live_sessions DROP CONSTRAINT IF EXISTS live_sessions_status_check",
                """
                ALTER TABLE live_sessions ADD CONSTRAINT live_sessions_status_check
                CHECK (status IN ('scheduled', 'live_now', 'completed', 'cancelled'))
                """,
            )
            for statement in migrations:
                conn.execute(statement)

            tutor_row = conn.execute(
                """
                SELECT id, password_hash, admin_pin_hash
                FROM users
                WHERE LOWER(email) = %s
                """,
                ("amina.wambui@lughasmart.ac.ke",),
            ).fetchone()
            if tutor_row:
                password_needs_rotation = (
                    tutor_row["password_hash"] == "scrypt$replace_with_real_hash"
                    or verify_password(
                        LEGACY_DEFAULT_TUTOR_PASSWORD, tutor_row["password_hash"]
                    )
                )
                pin_needs_rotation = (
                    tutor_row["admin_pin_hash"] == "scrypt$replace_with_pin_hash"
                    or verify_password(
                        LEGACY_DEFAULT_TUTOR_PIN, tutor_row["admin_pin_hash"] or ""
                    )
                )
                if password_needs_rotation:
                    seed_password = os.environ.get("SEED_TUTOR_PASSWORD", "")
                    if len(seed_password) < 16:
                        raise RuntimeError(
                            "Set a unique SEED_TUTOR_PASSWORD of at least 16 characters "
                            "to initialize or rotate the tutor account."
                        )
                    conn.execute(
                        "UPDATE users SET password_hash = %s WHERE id = %s",
                        (hash_password(seed_password), tutor_row["id"]),
                    )
                if pin_needs_rotation:
                    seed_pin = os.environ.get("SEED_TUTOR_PIN", "")
                    if (
                        not re.fullmatch(r"\d{6}", seed_pin)
                        or seed_pin
                        in {
                            "000000",
                            "111111",
                            "123456",
                            LEGACY_DEFAULT_TUTOR_PIN,
                            "654321",
                        }
                    ):
                        raise RuntimeError(
                            "Set a non-default six-digit SEED_TUTOR_PIN to initialize "
                            "or rotate the tutor account."
                        )
                    conn.execute(
                        "UPDATE users SET admin_pin_hash = %s WHERE id = %s",
                        (hash_password(seed_pin), tutor_row["id"]),
                    )

            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()


def row_to_enrollment(row: dict) -> dict:
    d = dict(row)
    d["is_ready_for_class"] = bool(d["is_ready_for_class"])
    d["preferred_time_slot"] = d.get("preferred_slot")
    d["payment_verified_by_tutor"] = bool(d.get("payment_verified_by_tutor", False))
    return d


def row_to_audio_submission(row: dict) -> dict:
    d = dict(row)
    d["feedback"] = d.get("tutor_feedback")
    return d


def _valid_shared_material_signature(extension: str, header: bytes) -> bool:
    if extension == ".pdf":
        return header.startswith(b"%PDF-")
    if extension == ".mp3":
        return header.startswith(b"ID3") or (
            len(header) >= 2 and header[0] == 0xFF and header[1] & 0xE0 == 0xE0
        )
    if extension == ".wav":
        return len(header) >= 12 and header.startswith(b"RIFF") and header[8:12] == b"WAVE"
    if extension == ".ogg":
        return header.startswith(b"OggS")
    if extension == ".m4a":
        return len(header) >= 8 and header[4:8] == b"ftyp"
    return False


def log_audit(
    conn: DatabaseConnection,
    user_email: str,
    role: str,
    endpoint: str,
    action: str,
    status: str,
    details: str,
) -> str:
    status_code = int(status.split("_", maxsplit=1)[0])
    cursor = conn.execute(
        """
        INSERT INTO security_audit_logs (
            user_email, role, endpoint, action, http_status, details
        )
        VALUES (%s, %s, %s, %s, %s, %s)
        RETURNING id
        """,
        (user_email, role, endpoint, action, status_code, details),
    )
    return str(cursor.fetchone()["id"])


class LughaHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, format: str, *args) -> None:
        pass

    def _send_json(
        self, payload: dict, status: int = 200, set_cookie: str | None = None
    ) -> None:
        body = json.dumps(payload, default=json_default).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        if set_cookie:
            self.send_header("Set-Cookie", set_cookie)
        self.end_headers()
        self.wfile.write(body)

    def _read_json(self) -> dict:
        length = int(self.headers.get("Content-Length", "0") or "0")
        if length <= 0:
            return {}
        raw = self.rfile.read(length)
        try:
            return json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            return {}

    def _session_cookie(self, uid: str | None = None, auth_version: int = 0) -> str:
        if uid is None:
            cookie = (
                f"{SESSION_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Strict; "
                "Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT"
            )
        else:
            secure = "; Secure" if os.environ.get("NODE_ENV") == "production" else ""
            cookie = (
                f"{SESSION_COOKIE_NAME}={create_session_token(uid, auth_version)}; "
                "Path=/; HttpOnly; "
                f"SameSite=Strict; Max-Age={SESSION_MAX_AGE_SECONDS}{secure}"
            )
        return cookie

    def _authenticated_user(self) -> dict | None:
        if hasattr(self, "_authenticated_user_cache"):
            return self._authenticated_user_cache

        cookie = SimpleCookie()
        try:
            cookie.load(self.headers.get("Cookie", ""))
        except CookieError:
            self._authenticated_user_cache = None
            return None
        morsel = cookie.get(SESSION_COOKIE_NAME)
        claims = session_claims_from_token(morsel.value) if morsel else None
        if not claims:
            self._authenticated_user_cache = None
            return None
        uid, auth_version = claims

        with DB_LOCK:
            conn = get_conn()
            try:
                user = conn.execute(
                    """
                    SELECT id, uid, full_name, email, role, is_admin, is_active,
                           has_test_access, auth_session_version, created_at
                    FROM users
                    WHERE uid = %s AND is_active = TRUE
                    """,
                    (uid,),
                ).fetchone()
                if user and int(user["auth_session_version"]) != auth_version:
                    user = None
            finally:
                conn.close()
        self._authenticated_user_cache = user
        return user

    def _origin_is_same(self) -> bool:
        origin = self.headers.get("Origin")
        if not origin:
            return True
        try:
            parsed_origin = urlparse(origin)
        except ValueError:
            return False
        request_host = (
            self.headers.get("X-Forwarded-Host") or self.headers.get("Host") or ""
        )
        return (
            parsed_origin.scheme in {"http", "https"}
            and bool(request_host)
            and parsed_origin.netloc.casefold() == request_host.casefold()
        )

    def _actor_email(self) -> str:
        actor = self._authenticated_user()
        if not actor:
            raise RuntimeError("Authenticated user required for audit attribution.")
        return str(actor["email"])

    def _actor_user_id(self) -> int:
        actor = self._authenticated_user()
        if not actor:
            raise RuntimeError("Authenticated user required for actor attribution.")
        return int(actor["id"])

    def _require_tutor(self) -> bool:
        actor = self._authenticated_user()
        if not actor:
            self._send_json({"error": "Authentication required."}, status=401)
            return False
        if actor["role"] != "tutor" or not actor["is_admin"]:
            self._send_json({"error": "Tutor access required."}, status=HTTPStatus.FORBIDDEN)
            return False
        return True

    def _verify_paystack_payment(self, reference: str) -> None:
        actor = self._authenticated_user()
        if not actor:
            self._send_json({"error": "Authentication required."}, status=401)
            return
        if actor["role"] != "student":
            self._send_json({"error": "Student account required."}, status=403)
            return

        with DB_LOCK:
            conn = get_conn()
            try:
                payment = conn.execute(
                    """
                    SELECT * FROM api_payment_transactions
                    WHERE reference = %s AND student_id = %s
                    """,
                    (reference, actor["id"]),
                ).fetchone()
                if not payment:
                    self._send_json({"error": "Payment reference not found."}, status=404)
                    return
                if payment["status"] == "success":
                    enrollment = conn.execute(
                        """
                        SELECT e.* FROM enrollments e
                        LEFT JOIN subscription_periods sp
                          ON sp.enrollment_id = e.id
                        WHERE e.transaction_ref = %s OR sp.payment_reference = %s
                        ORDER BY e.updated_at DESC
                        LIMIT 1
                        """,
                        (reference, reference),
                    ).fetchone()
                    if enrollment:
                        self._send_json(
                            {
                                "status": "success",
                                "reference": reference,
                                "amount_kes": payment["amount_kes"],
                                "payment_method": payment["payment_method"],
                                "enrollment": row_to_enrollment(enrollment),
                            }
                        )
                        return
            finally:
                conn.close()

        try:
            response_json = paystack_request(f"transaction/verify/{reference}")
        except PaystackRequestError as error:
            self._send_json({"error": str(error)}, status=502)
            return

        verified = response_json.get("data")
        if response_json.get("status") is not True or not isinstance(verified, dict):
            self._send_json(
                {"status": "pending", "error": "Paystack has not confirmed this payment."},
                status=202,
            )
            return

        provider_status = str(verified.get("status") or "").lower()
        if provider_status != "success":
            with DB_LOCK:
                conn = get_conn()
                try:
                    conn.execute(
                        """
                        UPDATE api_payment_transactions
                        SET status = %s, provider_response = %s::jsonb
                        WHERE reference = %s AND student_id = %s
                        """,
                        (
                            provider_status or "pending",
                            json.dumps(
                                {
                                    "status": provider_status or "pending",
                                    "gateway_response": str(
                                        verified.get("gateway_response") or ""
                                    ),
                                }
                            ),
                            reference,
                            actor["id"],
                        ),
                    )
                    conn.commit()
                finally:
                    conn.close()
            self._send_json(
                {
                    "status": "pending",
                    "gateway_response": str(verified.get("gateway_response") or ""),
                    "error": "Payment is not confirmed yet. Complete checkout and verify again.",
                },
                status=202,
            )
            return

        with DB_LOCK:
            conn = get_conn()
            try:
                payment = conn.execute(
                    """
                    SELECT * FROM api_payment_transactions
                    WHERE reference = %s AND student_id = %s
                    FOR UPDATE
                    """,
                    (reference, actor["id"]),
                ).fetchone()
                if not payment:
                    self._send_json({"error": "Payment reference not found."}, status=404)
                    return
                if payment["status"] == "success":
                    conn.commit()
                    enrollment = conn.execute(
                        """
                        SELECT e.* FROM enrollments e
                        LEFT JOIN subscription_periods sp ON sp.enrollment_id = e.id
                        WHERE e.transaction_ref = %s OR sp.payment_reference = %s
                        ORDER BY e.updated_at DESC LIMIT 1
                        """,
                        (reference, reference),
                    ).fetchone()
                    if not enrollment:
                        self._send_json(
                            {"error": "Verified payment has no matching enrollment."},
                            status=500,
                        )
                        return
                    self._send_json(
                        {
                            "status": "success",
                            "reference": reference,
                            "amount_kes": payment["amount_kes"],
                            "payment_method": payment["payment_method"],
                            "enrollment": row_to_enrollment(enrollment),
                        }
                    )
                    return

                expected_amount = int(
                    (Decimal(payment["amount_kes"]) * 100).quantize(Decimal("1"))
                )
                try:
                    verified_amount = int(verified.get("amount") or 0)
                except (TypeError, ValueError):
                    verified_amount = -1
                if (
                    str(verified.get("reference") or "") != reference
                    or str(verified.get("currency") or "").upper() != "KES"
                    or verified_amount != expected_amount
                ):
                    conn.execute(
                        """
                        UPDATE api_payment_transactions
                        SET status = 'amount_mismatch', provider_response = %s::jsonb
                        WHERE reference = %s
                        """,
                        (
                            json.dumps({"status": "amount_mismatch"}),
                            reference,
                        ),
                    )
                    conn.commit()
                    self._send_json(
                        {"error": "Verified payment details do not match this checkout."},
                        status=409,
                    )
                    return

                channel = str(verified.get("channel") or "").lower()
                expected_channel = "card" if payment["payment_method"] == "visa" else "mobile_money"
                if channel != expected_channel:
                    conn.execute(
                        """
                        UPDATE api_payment_transactions
                        SET status = 'channel_mismatch', provider_response = %s::jsonb
                        WHERE reference = %s
                        """,
                        (
                            json.dumps({"status": "channel_mismatch"}),
                            reference,
                        ),
                    )
                    conn.commit()
                    self._send_json(
                        {"error": "The confirmed payment method does not match this checkout."},
                        status=409,
                    )
                    return

                course = conn.execute(
                    "SELECT * FROM courses WHERE id = %s", (payment["course_id"],)
                ).fetchone()
                if not course:
                    self._send_json({"error": "The selected course no longer exists."}, status=409)
                    return

                enrollment_id = ""
                period_start = None
                if payment["plan_type"] == "monthly_pass":
                    conn.execute(
                        "SELECT pg_advisory_xact_lock(%s, hashtext(%s))",
                        (int(actor["id"]), str(payment["course_id"])),
                    )
                    latest_period = conn.execute(
                        """
                        SELECT MAX(expires_at) AS latest_expiry FROM enrollments
                        WHERE student_id = %s AND course_id = %s
                          AND plan_type = 'monthly_pass' AND payment_status = 'completed'
                          AND expires_at > NOW()
                        """,
                        (actor["id"], payment["course_id"]),
                    ).fetchone()
                    existing_expiry = latest_period["latest_expiry"]
                    period_start = max(
                        datetime.now(timezone.utc),
                        existing_expiry
                        if existing_expiry is not None
                        else datetime.now(timezone.utc),
                    )
                    enrollment_id = f"enr_{uuid.uuid4()}"
                    enrollment = conn.execute(
                        """
                        INSERT INTO enrollments (
                            id, student_id, course_id, plan_type, amount_kes,
                            payment_method, transaction_ref, payment_status,
                            jitsi_room_url, is_ready_for_class, total_modules,
                            expires_at
                        )
                        VALUES (%s, %s, %s, 'monthly_pass', %s, %s, %s,
                                'completed', %s, TRUE, %s, %s)
                        RETURNING *
                        """,
                        (
                            enrollment_id,
                            actor["id"],
                            payment["course_id"],
                            payment["amount_kes"],
                            payment["payment_method"],
                            reference,
                            f"https://meet.jit.si/{course['jitsi_room_name']}",
                            course.get("lessons_count", 4),
                            period_start + timedelta(days=30),
                        ),
                    ).fetchone()
                    enrollment_id = str(enrollment["id"])
                else:
                    enrollment_id = f"enr_{uuid.uuid4()}"
                    enrollment = conn.execute(
                        """
                        INSERT INTO enrollments (
                            id, student_id, course_id, plan_type, amount_kes,
                            payment_method, transaction_ref, payment_status,
                            jitsi_room_url, is_ready_for_class, total_modules
                        )
                        VALUES (%s, %s, %s, 'per_session', %s, %s, %s,
                                'completed', %s, TRUE, %s)
                        RETURNING *
                        """,
                        (
                            enrollment_id,
                            actor["id"],
                            payment["course_id"],
                            payment["amount_kes"],
                            payment["payment_method"],
                            reference,
                            f"https://meet.jit.si/{course['jitsi_room_name']}",
                            course.get("lessons_count", 4),
                        ),
                    ).fetchone()

                if period_start is not None:
                    conn.execute(
                        """
                        INSERT INTO subscription_periods (
                            id, enrollment_id, payment_reference, starts_at, ends_at
                        )
                        VALUES (%s, %s, %s, %s, %s)
                        """,
                        (
                            f"period_{uuid.uuid4()}",
                            enrollment_id,
                            reference,
                            period_start,
                            enrollment["expires_at"],
                        ),
                    )

                conn.execute(
                    """
                    UPDATE api_payment_transactions
                    SET status = 'success', provider_response = %s::jsonb,
                        verified_at = NOW()
                    WHERE reference = %s
                    """,
                    (
                        json.dumps(
                            {
                                "status": "success",
                                "reference": reference,
                                "amount": expected_amount,
                                "currency": "KES",
                                "channel": channel,
                            }
                        ),
                        reference,
                    ),
                )
                conn.commit()
                self._send_json(
                    {
                        "status": "success",
                        "reference": reference,
                        "amount_kes": payment["amount_kes"],
                        "payment_method": payment["payment_method"],
                        "enrollment": row_to_enrollment(enrollment),
                    }
                )
            except Exception:
                conn.rollback()
                raise
            finally:
                conn.close()

    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        path = parsed.path

        if path == "/api/tutor/word-games":
            if not self._require_tutor():
                return
            course_id = str(parse_qs(parsed.query).get("course_id", [""])[0]).strip()
            if not course_id:
                self._send_json({"error": "course_id is required."}, status=400)
                return
            with DB_LOCK:
                conn = get_conn()
                try:
                    rows = conn.execute(
                        """
                        SELECT i.*, sm.media_url AS audio_url, sm.title AS audio_title
                        FROM word_game_items i
                        LEFT JOIN shared_materials sm
                          ON sm.id = i.audio_material_id AND sm.material_type = 'audio'
                        WHERE i.course_id = %s
                        ORDER BY i.created_at DESC
                        """,
                        (course_id,),
                    ).fetchall()
                    self._send_json({"items": [dict(row) for row in rows]})
                finally:
                    conn.close()
            return

        if path == "/api/student/word-games":
            actor = self._authenticated_user()
            if not actor:
                self._send_json({"error": "Authentication required."}, status=401)
                return
            if actor["role"] != "student":
                self._send_json({"error": "Student account required."}, status=403)
                return
            course_id = str(parse_qs(parsed.query).get("course_id", [""])[0]).strip()
            if not course_id:
                self._send_json({"error": "course_id is required."}, status=400)
                return
            with DB_LOCK:
                conn = get_conn()
                try:
                    course_access = conn.execute(
                        """
                        SELECT c.id, c.language_name, c.title
                        FROM courses c
                        WHERE c.id = %s AND c.audience = 'children'
                          AND EXISTS (
                              SELECT 1 FROM enrollments e
                              WHERE e.course_id = c.id AND e.student_id = %s
                                AND e.payment_status = 'completed'
                                AND (
                                    e.plan_type <> 'monthly_pass'
                                    OR e.expires_at > NOW()
                                )
                          )
                        """,
                        (course_id, actor["id"]),
                    ).fetchone()
                    if not course_access:
                        self._send_json(
                            {
                                "error": (
                                    "An active enrollment in this children’s course is required."
                                )
                            },
                            status=403,
                        )
                        return
                    rows = conn.execute(
                        """
                        SELECT i.id, i.course_id, i.target_word, i.english_translation,
                               i.clue, i.lang_code, sm.media_url AS audio_url
                        FROM word_game_items i
                        LEFT JOIN shared_materials sm
                          ON sm.id = i.audio_material_id AND sm.material_type = 'audio'
                        WHERE i.course_id = %s
                        ORDER BY i.created_at ASC, i.id ASC
                        """,
                        (course_id,),
                    ).fetchall()
                    self._send_json(
                        {
                            "course": dict(course_access),
                            "items": [dict(row) for row in rows],
                        }
                    )
                finally:
                    conn.close()
            return

        if path == "/api/materials":
            actor = self._authenticated_user()
            if not actor:
                self._send_json({"error": "Authentication required."}, status=401)
                return
            with DB_LOCK:
                conn = get_conn()
                try:
                    if actor["role"] == "tutor" and actor["is_admin"]:
                        materials = conn.execute(
                            "SELECT * FROM shared_materials ORDER BY created_at DESC"
                        ).fetchall()
                    else:
                        materials = conn.execute(
                            """
                            SELECT DISTINCT sm.*
                            FROM shared_materials sm
                            WHERE EXISTS (
                                   SELECT 1 FROM enrollments e
                                   WHERE e.course_id = sm.course_id
                                     AND e.student_id = %s
                                     AND e.payment_status = 'completed'
                                     AND (
                                         e.plan_type <> 'monthly_pass'
                                         OR e.expires_at > NOW()
                                     )
                               )
                            ORDER BY sm.created_at DESC
                            """,
                            (actor["id"],),
                        ).fetchall()
                    self._send_json({"materials": [dict(row) for row in materials]})
                finally:
                    conn.close()
            return

        material_file = re.fullmatch(r"/api/materials/([A-Za-z0-9_-]+)/file", path)
        if material_file:
            self._serve_shared_material_file(material_file.group(1))
            return

        if path == "/api/auth/session":
            actor = self._authenticated_user()
            if not actor:
                self._send_json({"error": "Authentication required."}, status=401)
                return
            self._send_json({"user": auth_user_payload(actor)})
            return

        if path == "/api/student/tests":
            actor = self._authenticated_user()
            if not actor:
                self._send_json({"error": "Authentication required."}, status=401)
                return
            if actor["role"] != "student":
                self._send_json({"error": "Student account required."}, status=403)
                return
            with DB_LOCK:
                conn = get_conn()
                try:
                    rows = conn.execute(
                        """
                        SELECT t.id, t.course_id, t.audience, t.title, t.description,
                               t.created_by, t.created_at,
                               tq.id AS question_id, tq.prompt, tq.options_json,
                               tq.correct_index
                        FROM tests t
                        LEFT JOIN test_questions tq ON tq.test_id = t.id
                        WHERE EXISTS (
                            SELECT 1 FROM enrollments e
                            WHERE e.student_id = %s AND e.course_id = t.course_id
                              AND e.payment_status = 'completed'
                              AND (
                                  e.plan_type <> 'monthly_pass'
                                  OR e.expires_at > NOW()
                              )
                        )
                        ORDER BY t.created_at DESC, tq.id ASC
                        """,
                        (actor["id"],),
                    ).fetchall()
                    tests_by_id: dict[str, dict] = {}
                    for row in rows:
                        test_id = str(row["id"])
                        test = tests_by_id.setdefault(
                            test_id,
                            {
                                "id": test_id,
                                "course_id": row["course_id"],
                                "audience": row["audience"],
                                "title": row["title"],
                                "description": row["description"],
                                "created_by": row["created_by"],
                                "created_at": row["created_at"],
                                "questions": [],
                            },
                        )
                        if row["question_id"] is None:
                            continue
                        options = row["options_json"]
                        if isinstance(options, str):
                            options = json.loads(options)
                        test["questions"].append(
                            {
                                "id": str(row["question_id"]),
                                "prompt": row["prompt"],
                                "options": options if isinstance(options, list) else [],
                                "correctIndex": int(row["correct_index"]),
                            }
                        )
                    self._send_json({"tests": list(tests_by_id.values())})
                finally:
                    conn.close()
            return

        if path == "/api/me/state":
            actor = self._authenticated_user()
            if not actor:
                self._send_json({"error": "Authentication required."}, status=401)
                return
            if actor["role"] != "student":
                self._send_json({"error": "Student account required."}, status=403)
                return
            with DB_LOCK:
                conn = get_conn()
                try:
                    enr_rows = conn.execute(
                        """
                        SELECT e.*, c.title AS course_title, c.language_name,
                               c.audience, c.jitsi_room_name,
                               u.uid AS student_uid, u.full_name AS student_name,
                               u.email AS student_email
                        FROM enrollments e
                        JOIN courses c ON c.id = e.course_id
                        JOIN users u ON u.id = e.student_id
                        WHERE e.student_id = %s AND e.payment_status = 'completed'
                          AND (
                              e.plan_type <> 'monthly_pass'
                              OR e.expires_at > NOW()
                          )
                        ORDER BY e.enrolled_at DESC
                        """,
                        (actor["id"],),
                    ).fetchall()
                    submissions = conn.execute(
                        """
                        SELECT * FROM audio_submissions
                        WHERE student_id = %s ORDER BY submitted_at DESC
                        """,
                        (actor["id"],),
                    ).fetchall()
                    sessions = conn.execute(
                        """
                        SELECT DISTINCT ls.*, c.language_name, c.audience
                        FROM live_sessions ls
                        JOIN courses c ON c.id = ls.course_id
                        WHERE EXISTS (
                            SELECT 1 FROM enrollments e
                            WHERE e.student_id = %s AND e.course_id = ls.course_id
                              AND e.payment_status = 'completed'
                              AND (
                                  e.plan_type <> 'monthly_pass'
                                  OR e.expires_at > NOW()
                              )
                        )
                        ORDER BY ls.session_date DESC, ls.updated_at DESC
                        """,
                        (actor["id"],),
                    ).fetchall()
                    self._send_json(
                        {
                            "enrollments": [row_to_enrollment(row) for row in enr_rows],
                            "submissions": [
                                row_to_audio_submission(row) for row in submissions
                            ],
                            "live_sessions": [dict(row) for row in sessions],
                        }
                    )
                finally:
                    conn.close()
            return

        if path == "/api/student/live-sessions":
            actor = self._authenticated_user()
            if not actor:
                self._send_json({"error": "Authentication required."}, status=401)
                return
            if actor["role"] != "student":
                self._send_json({"error": "Student account required."}, status=403)
                return
            with DB_LOCK:
                conn = get_conn()
                try:
                    sessions = conn.execute(
                        """
                        SELECT DISTINCT ls.*, c.language_name, c.audience
                        FROM live_sessions ls
                        JOIN courses c ON c.id = ls.course_id
                        WHERE EXISTS (
                            SELECT 1 FROM enrollments e
                            WHERE e.student_id = %s AND e.course_id = ls.course_id
                              AND e.payment_status = 'completed'
                              AND (
                                  e.plan_type <> 'monthly_pass'
                                  OR e.expires_at > NOW()
                              )
                        )
                        ORDER BY ls.session_date DESC, ls.updated_at DESC
                        """,
                        (actor["id"],),
                    ).fetchall()
                    self._send_json({"live_sessions": [dict(row) for row in sessions]})
                finally:
                    conn.close()
            return

        if path == "/api/student/makeups":
            actor = self._authenticated_user()
            if not actor:
                self._send_json({"error": "Authentication required."}, status=401)
                return
            if actor["role"] != "student":
                self._send_json({"error": "Student account required."}, status=403)
                return
            with DB_LOCK:
                conn = get_conn()
                try:
                    available = conn.execute(
                        """
                        SELECT sp.id AS credit_id, sp.ends_at, s.id AS missed_session_id,
                               s.topic AS missed_topic, s.session_date AS missed_date,
                               c.id AS course_id, c.title AS course_title
                        FROM subscription_periods sp
                        JOIN enrollments e ON e.id = sp.enrollment_id
                        JOIN class_attendance a
                          ON a.subscription_period_id = sp.id
                         AND a.attendance_status = 'absent'
                        JOIN live_sessions s ON s.id = a.session_id
                        JOIN courses c ON c.id = e.course_id
                        WHERE e.student_id = %s AND sp.makeup_status = 'available'
                          AND sp.ends_at > NOW()
                        ORDER BY sp.ends_at, s.session_date
                        """,
                        (actor["id"],),
                    ).fetchall()
                    requests = conn.execute(
                        """
                        SELECT sp.id AS credit_id, sp.makeup_status, sp.ends_at,
                               missed.id AS missed_session_id,
                               missed.topic AS missed_topic,
                               missed.session_date AS missed_date,
                               makeup.id AS makeup_session_id,
                               makeup.topic AS makeup_topic,
                               makeup.session_date AS makeup_date,
                               c.id AS course_id, c.title AS course_title
                        FROM subscription_periods sp
                        JOIN enrollments e ON e.id = sp.enrollment_id
                        JOIN courses c ON c.id = e.course_id
                        LEFT JOIN live_sessions missed ON missed.id = sp.missed_session_id
                        LEFT JOIN live_sessions makeup ON makeup.id = sp.makeup_session_id
                        WHERE e.student_id = %s
                          AND sp.makeup_status IN ('requested', 'scheduled')
                        ORDER BY sp.updated_at DESC
                        """,
                        (actor["id"],),
                    ).fetchall()
                    self._send_json(
                        {
                            "available": [dict(row) for row in available],
                            "requests": [dict(row) for row in requests],
                        }
                    )
                finally:
                    conn.close()
            return

        if path == "/api/tutor/makeups":
            if not self._require_tutor():
                return
            with DB_LOCK:
                conn = get_conn()
                try:
                    rows = conn.execute(
                        """
                        SELECT sp.id AS credit_id, sp.makeup_status, sp.ends_at,
                               missed.id AS missed_session_id,
                               missed.topic AS missed_topic,
                               missed.session_date AS missed_date,
                               makeup.id AS makeup_session_id,
                               makeup.topic AS makeup_topic,
                               makeup.session_date AS makeup_date,
                               c.id AS course_id, c.title AS course_title,
                               u.full_name AS student_name, u.email AS student_email
                        FROM subscription_periods sp
                        JOIN enrollments e ON e.id = sp.enrollment_id
                        JOIN users u ON u.id = e.student_id
                        JOIN courses c ON c.id = e.course_id
                        LEFT JOIN live_sessions missed ON missed.id = sp.missed_session_id
                        LEFT JOIN live_sessions makeup ON makeup.id = sp.makeup_session_id
                        WHERE sp.makeup_status IN ('requested', 'scheduled')
                        ORDER BY sp.updated_at DESC
                        """
                    ).fetchall()
                    self._send_json({"requests": [dict(row) for row in rows]})
                finally:
                    conn.close()
            return

        if path == "/api/tutor/attendance":
            if not self._require_tutor():
                return
            session_id = str(parse_qs(parsed.query).get("session_id", [""])[0]).strip()
            if not session_id:
                self._send_json({"error": "session_id is required."}, status=400)
                return
            with DB_LOCK:
                conn = get_conn()
                try:
                    session = conn.execute(
                        "SELECT * FROM live_sessions WHERE id = %s", (session_id,)
                    ).fetchone()
                    if not session:
                        self._send_json({"error": "Live session not found."}, status=404)
                        return
                    rows = conn.execute(
                        """
                        SELECT DISTINCT ON (e.student_id)
                               e.id AS enrollment_id, e.student_id,
                               e.is_test_access,
                               u.uid AS student_uid, u.full_name AS student_name,
                               u.email AS student_email, e.course_id,
                               COALESCE(a.attendance_status, 'unmarked') AS attendance_status
                        FROM enrollments e
                        JOIN users u ON u.id = e.student_id
                        LEFT JOIN class_attendance a
                          ON a.session_id = %s
                         AND a.enrollment_id = e.id
                        WHERE e.course_id = %s AND e.payment_status = 'completed'
                          AND (
                              e.plan_type <> 'monthly_pass'
                              OR EXISTS (
                                  SELECT 1 FROM subscription_periods sp
                                  WHERE sp.enrollment_id = e.id
                                    AND %s >=
                                        (sp.starts_at AT TIME ZONE 'Africa/Nairobi')::date
                                    AND %s <
                                        (sp.ends_at AT TIME ZONE 'Africa/Nairobi')::date
                              )
                          )
                        ORDER BY e.student_id,
                                 (e.plan_type = 'monthly_pass') DESC,
                                 e.enrolled_at DESC
                        """,
                        (
                            session_id,
                            session["course_id"],
                            session["session_date"],
                            session["session_date"],
                        ),
                    ).fetchall()
                    self._send_json(
                        {
                            "session": dict(session),
                            "students": [dict(row) for row in rows],
                        }
                    )
                finally:
                    conn.close()
            return

        if path == "/api/health":
            self._send_json(
                {
                    "status": "ok",
                    "runtime": "python-psycopg",
                    "database": database_name(),
                }
            )
            return

        if path == "/api/courses":
            with DB_LOCK:
                conn = get_conn()
                try:
                    rows = conn.execute("SELECT * FROM courses ORDER BY id ASC").fetchall()
                    self._send_json({"courses": [dict(r) for r in rows]})
                finally:
                    conn.close()
            return

        m_user = re.fullmatch(r"/api/user/(\d+)/state", path)
        if m_user:
            user_id = int(m_user.group(1))
            actor = self._authenticated_user()
            if not actor:
                self._send_json({"error": "Authentication required."}, status=401)
                return
            is_tutor = actor["role"] == "tutor" and actor["is_admin"]
            if not is_tutor and int(actor["id"]) != user_id:
                self._send_json({"error": "Access denied."}, status=HTTPStatus.FORBIDDEN)
                return
            with DB_LOCK:
                conn = get_conn()
                try:
                    user_row = conn.execute(
                        """
                        SELECT id, uid, full_name, email, role, is_admin, country_code,
                               is_active, last_login_at, created_at
                        FROM users WHERE id = %s
                        """,
                        (user_id,),
                    ).fetchone()
                    if not user_row:
                        self._send_json({"error": "User not found"}, status=404)
                        return
                    enr_rows = conn.execute(
                        "SELECT * FROM enrollments WHERE student_id = %s ORDER BY id DESC",
                        (user_id,),
                    ).fetchall()
                    enriched = []
                    for row in enr_rows:
                        enr = row_to_enrollment(row)
                        course_row = conn.execute(
                            "SELECT * FROM courses WHERE id = %s", (enr["course_id"],)
                        ).fetchone()
                        enr["course"] = dict(course_row) if course_row else None
                        enriched.append(enr)

                    subs = conn.execute(
                        "SELECT * FROM audio_submissions WHERE student_id = %s ORDER BY submitted_at DESC",
                        (user_id,),
                    ).fetchall()
                    self._send_json(
                        {
                            "user": dict(user_row),
                            "enrollments": enriched,
                            "submissions": [row_to_audio_submission(s) for s in subs],
                        }
                    )
                finally:
                    conn.close()
            return

        if path == "/api/tutor/live-students":
            if not self._require_tutor():
                return
            with DB_LOCK:
                conn = get_conn()
                try:
                    completed = conn.execute(
                        "SELECT * FROM enrollments WHERE payment_status = 'completed' ORDER BY id DESC"
                    ).fetchall()
                    ready_students = []
                    all_roster = []
                    for row in completed:
                        enr = row_to_enrollment(row)
                        student = conn.execute(
                            """
                            SELECT id, uid, full_name, email, role, is_admin,
                                   country_code, is_active, created_at
                            FROM users WHERE id = %s
                            """,
                            (enr["student_id"],),
                        ).fetchone()
                        course = conn.execute(
                            "SELECT * FROM courses WHERE id = %s", (enr["course_id"],)
                        ).fetchone()
                        s_dict = dict(student) if student else None
                        c_dict = dict(course) if course else None
                        if enr["is_ready_for_class"]:
                            ready_students.append(
                                {
                                    "enrollment_id": enr["id"],
                                    "student": s_dict,
                                    "course": c_dict,
                                    "enrolled_at": enr["enrolled_at"],
                                    "payment_ref": enr["transaction_ref"],
                                }
                            )
                        all_roster.append(
                            {
                                "enrollment_id": enr["id"],
                                "student": s_dict,
                                "course": c_dict,
                                "is_test_access": bool(enr.get("is_test_access", False)),
                                "is_ready": enr["is_ready_for_class"],
                                "enrolled_at": enr["enrolled_at"],
                                "payment_method": enr["payment_method"],
                                "transaction_ref": enr["transaction_ref"],
                                "payment_status": enr["payment_status"],
                                "preferred_time_slot": enr["preferred_time_slot"]
                                or "Tue & Thu: 18:00 - 19:00 EAT",
                                "next_live_session": enr["next_live_session"]
                                or "Today at 18:00 EAT",
                                "payment_verified_by_tutor": enr["payment_verified_by_tutor"],
                                "tutor_confirmation_notes": enr["tutor_confirmation_notes"]
                                or "Verified Daraja / Visa transaction.",
                            }
                        )
                    subs = conn.execute(
                        "SELECT * FROM audio_submissions ORDER BY submitted_at DESC"
                    ).fetchall()
                    self._send_json(
                        {
                            "ready_count": len(ready_students),
                            "ready_students": ready_students,
                            "all_roster": all_roster,
                            "audio_submissions": [
                                row_to_audio_submission(s) for s in subs
                            ],
                        }
                    )
                finally:
                    conn.close()
            return

        if path == "/api/tutor/workspace":
            if not self._require_tutor():
                return
            with DB_LOCK:
                conn = get_conn()
                try:
                    live_sessions = [
                        dict(r)
                        for r in conn.execute(
                            "SELECT * FROM live_sessions ORDER BY session_date DESC, updated_at DESC"
                        )
                    ]
                    email_notifications = [
                        dict(r)
                        for r in conn.execute(
                            "SELECT * FROM class_email_notifications ORDER BY sent_at DESC LIMIT 50"
                        )
                    ]
                    materials = [
                        dict(r)
                        for r in conn.execute(
                            "SELECT * FROM shared_materials ORDER BY created_at DESC"
                        )
                    ]
                    test_rows = [
                        dict(r)
                        for r in conn.execute("SELECT * FROM tests ORDER BY created_at DESC")
                    ]
                    question_rows = [
                        dict(r)
                        for r in conn.execute("SELECT * FROM test_questions ORDER BY id ASC")
                    ]
                    questions_by_test: dict[str, list[dict]] = {}
                    for q in question_rows:
                        tid = str(q["test_id"])
                        opts = q["options_json"]
                        if isinstance(opts, str):
                            opts = json.loads(opts)
                        questions_by_test.setdefault(tid, []).append(
                            {
                                "id": str(q["id"]),
                                "prompt": q["prompt"],
                                "options": opts if isinstance(opts, list) else [],
                                "correctIndex": int(q["correct_index"]),
                            }
                        )
                    tests_payload = [
                        {**t, "questions": questions_by_test.get(str(t["id"]), [])}
                        for t in test_rows
                    ]
                    ratings = [
                        dict(r)
                        for r in conn.execute(
                            "SELECT * FROM tutor_ratings ORDER BY created_at DESC"
                        )
                    ]
                    word_game_scores = [
                        dict(r)
                        for r in conn.execute(
                            """
                            SELECT score.*, u.uid AS student_uid,
                                   u.full_name AS student_name, c.title AS course_title
                            FROM word_game_scores score
                            JOIN users u ON u.id = score.student_id
                            LEFT JOIN courses c ON c.id = score.course_id
                            ORDER BY score.played_at DESC
                            """
                        )
                    ]
                    users = [
                        auth_user_payload(dict(r))
                        for r in conn.execute("SELECT * FROM users ORDER BY id ASC")
                    ]
                    audit_logs = [
                        dict(r)
                        for r in conn.execute(
                            "SELECT * FROM security_audit_logs ORDER BY created_at DESC LIMIT 100"
                        )
                    ]
                    self._send_json(
                        {
                            "live_sessions": live_sessions,
                            "email_notifications": email_notifications,
                            "materials": materials,
                            "tests": tests_payload,
                            "ratings": ratings,
                            "word_game_scores": word_game_scores,
                            "users": users,
                            "audit_logs": audit_logs,
                        }
                    )
                finally:
                    conn.close()
            return

        if path in {"/api/db/schema", "/api/django-files", "/api/django-archive"}:
            self._send_json({"error": "Endpoint not found"}, status=404)
            return

        if path == "/api/security/audit-logs":
            if not self._require_tutor():
                return
            with DB_LOCK:
                conn = get_conn()
                try:
                    logs = [
                        dict(r)
                        for r in conn.execute(
                            "SELECT * FROM security_audit_logs ORDER BY created_at DESC"
                        )
                    ]
                    self._send_json({"logs": logs})
                finally:
                    conn.close()
            return

        if path.startswith("/public/"):
            rel = path[len("/public/") :].lstrip("/")
            self._serve_static_file(PUBLIC_DIR, rel)
            return

        if DIST_DIR.exists():
            rel = path.lstrip("/") or "index.html"
            target = (DIST_DIR / rel).resolve()
            if target.is_file() and str(target).startswith(str(DIST_DIR.resolve())):
                self._serve_file_bytes(target)
                return
            index_file = DIST_DIR / "index.html"
            if index_file.is_file():
                self._serve_file_bytes(index_file)
                return

        self._send_json({"error": "Endpoint not found"}, status=404)

    def _serve_static_file(self, base_dir: Path, rel: str) -> None:
        target = (base_dir / rel).resolve()
        if not target.is_file() or not str(target).startswith(str(base_dir.resolve())):
            self._send_json({"error": "File not found"}, status=404)
            return
        self._serve_file_bytes(target)

    def _serve_file_bytes(self, file_path: Path) -> None:
        data = file_path.read_bytes()
        ctype, _ = mimetypes.guess_type(str(file_path))
        self.send_response(200)
        self.send_header("Content-Type", ctype or "application/octet-stream")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def _serve_shared_material_file(self, material_id: str) -> None:
        actor = self._authenticated_user()
        if not actor:
            self._send_json({"error": "Authentication required."}, status=401)
            return

        with DB_LOCK:
            conn = get_conn()
            try:
                material = conn.execute(
                    """
                    SELECT id, course_id, material_type, file_name
                    FROM shared_materials WHERE id = %s
                    """,
                    (material_id,),
                ).fetchone()
                if not material:
                    self._send_json({"error": "Material not found."}, status=404)
                    return

                is_tutor = actor["role"] == "tutor" and actor["is_admin"]
                if not is_tutor:
                    enrollment = conn.execute(
                        """
                        SELECT 1 FROM enrollments
                        WHERE (
                            student_id = %s AND course_id = %s
                            AND payment_status = 'completed'
                            AND (
                                plan_type <> 'monthly_pass'
                                OR expires_at > NOW()
                            )
                        )
                        """,
                        (actor["id"], material["course_id"]),
                    ).fetchone()
                    if not enrollment:
                        self._send_json(
                            {"error": "Completed enrollment required."}, status=403
                        )
                        return
            finally:
                conn.close()

        filename = Path(str(material["file_name"])).name
        extension = Path(filename).suffix.lower()
        content_types = {
            ".pdf": "application/pdf",
            ".mp3": "audio/mpeg",
            ".wav": "audio/wav",
            ".ogg": "audio/ogg",
            ".m4a": "audio/mp4",
        }
        content_type = content_types.get(extension)
        if not content_type:
            self._send_json({"error": "Media file not found."}, status=404)
            return

        file_path = (MATERIALS_MEDIA_DIR / f"{material_id}{extension}").resolve()
        if not file_path.is_file() or MATERIALS_MEDIA_DIR not in file_path.parents:
            self._send_json({"error": "Media file not found."}, status=404)
            return

        file_size = file_path.stat().st_size
        start = 0
        end = file_size - 1
        status = 200
        range_header = self.headers.get("Range", "").strip()
        if range_header:
            range_match = re.fullmatch(r"bytes=(\d*)-(\d*)", range_header)
            if not range_match or file_size == 0:
                self.send_response(416)
                self.send_header("Content-Range", f"bytes */{file_size}")
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
            start_text, end_text = range_match.groups()
            if not start_text:
                suffix_length = int(end_text or "0")
                start = max(0, file_size - suffix_length)
            else:
                start = int(start_text)
                end = int(end_text) if end_text else file_size - 1
            end = min(end, file_size - 1)
            if start >= file_size or start > end:
                self.send_response(416)
                self.send_header("Content-Range", f"bytes */{file_size}")
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
            status = 206

        length = end - start + 1
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(length))
        self.send_header("Accept-Ranges", "bytes")
        self.send_header(
            "Content-Disposition",
            f'inline; filename="resource{extension}"; filename*=UTF-8\'\'{quote(filename, safe="")}',
        )
        self.send_header("Cache-Control", "private, no-store, max-age=0")
        self.send_header("X-Content-Type-Options", "nosniff")
        if status == 206:
            self.send_header("Content-Range", f"bytes {start}-{end}/{file_size}")
        self.end_headers()

        with file_path.open("rb") as media_file:
            media_file.seek(start)
            remaining = length
            while remaining:
                chunk = media_file.read(min(UPLOAD_CHUNK_SIZE, remaining))
                if not chunk:
                    break
                self.wfile.write(chunk)
                remaining -= len(chunk)

    def _upload_shared_material(self, parsed_path) -> None:
        if not self._origin_is_same():
            self.close_connection = True
            self._send_json({"error": "Cross-origin request rejected."}, status=403)
            return
        if not self._require_tutor():
            self.close_connection = True
            return

        if self.headers.get("Transfer-Encoding", "").lower() == "chunked":
            self.close_connection = True
            self._send_json(
                {"error": "A known upload length is required; please retry the upload."},
                status=411,
            )
            return

        try:
            content_length = int(self.headers.get("Content-Length", "0") or "0")
        except ValueError:
            content_length = 0
        if content_length <= 0:
            self.close_connection = True
            self._send_json({"error": "The selected file is empty."}, status=400)
            return

        try:
            params = parse_qs(
                parsed_path.query, keep_blank_values=True, max_num_fields=12
            )
        except ValueError:
            self.close_connection = True
            self._send_json({"error": "Invalid upload metadata."}, status=400)
            return

        def param(name: str) -> str:
            return params.get(name, [""])[0].strip()

        course_id = param("course_id")
        material_type = param("material_type").lower()
        title = param("title")
        description = param("description")
        filename = Path(unquote(param("file_name")).replace("\\", "/")).name
        extension = Path(filename).suffix.lower()
        allowed_extensions = {
            "audio": {".mp3", ".wav", ".ogg", ".m4a"},
            "pdf": {".pdf"},
        }
        if (
            material_type not in allowed_extensions
            or extension not in allowed_extensions.get(material_type, set())
            or not course_id
            or len(course_id) > 64
            or not title
            or len(title) > 200
            or len(description) > 5000
            or not filename
            or len(filename) > 255
        ):
            self.close_connection = True
            self._send_json(
                {"error": "Provide a valid audio or PDF file, course, and title."},
                status=400,
            )
            return

        with DB_LOCK:
            conn = get_conn()
            try:
                course = conn.execute(
                    "SELECT id FROM courses WHERE id = %s", (course_id,)
                ).fetchone()
            finally:
                conn.close()
        if not course:
            self.close_connection = True
            self._send_json({"error": "Course not found."}, status=404)
            return

        material_id = f"mat_upload_{uuid.uuid4().hex}"
        temp_path = MATERIALS_MEDIA_DIR / f".{material_id}.tmp"
        file_path = MATERIALS_MEDIA_DIR / f"{material_id}{extension}"
        try:
            MATERIALS_MEDIA_DIR.mkdir(parents=True, exist_ok=True)
            remaining = content_length
            first_bytes = b""
            with temp_path.open("xb") as media_file:
                while remaining:
                    chunk = self.rfile.read(min(UPLOAD_CHUNK_SIZE, remaining))
                    if not chunk:
                        raise OSError("Upload ended before all file bytes were received.")
                    if not first_bytes:
                        first_bytes = chunk[:16]
                    media_file.write(chunk)
                    remaining -= len(chunk)
            if not _valid_shared_material_signature(extension, first_bytes):
                temp_path.unlink(missing_ok=True)
                self._send_json(
                    {
                        "error": "The file contents do not match the selected audio or PDF type."
                    },
                    status=400,
                )
                return
            temp_path.replace(file_path)
        except OSError as error:
            temp_path.unlink(missing_ok=True)
            print(f"Unable to store uploaded material: {error}")
            self._send_json(
                {"error": "Unable to store the uploaded file. Check server storage."},
                status=500,
            )
            return

        media_url = f"/api/materials/{material_id}/file"
        try:
            with DB_LOCK:
                conn = get_conn()
                try:
                    row = conn.execute(
                        """
                        INSERT INTO shared_materials (
                            id, course_id, material_type, title, description,
                            file_name, media_url, duration_label, uploaded_by, created_at
                        )
                        VALUES (%s, %s, %s, %s, %s, %s, %s, NULL, %s, NOW())
                        RETURNING *
                        """,
                        (
                            material_id,
                            course_id,
                            material_type,
                            title,
                            description,
                            filename,
                            media_url,
                            self._actor_user_id(),
                        ),
                    ).fetchone()
                    conn.commit()
                except Exception:
                    conn.rollback()
                    raise
                finally:
                    conn.close()
        except psycopg.Error as error:
            file_path.unlink(missing_ok=True)
            print(f"Unable to save uploaded material metadata: {error}")
            self._send_json(
                {
                    "error": "The file was received, but its resource record could not be saved."
                },
                status=500,
            )
            return

        self._send_json({"success": True, "material": dict(row)}, status=201)

    def do_POST(self) -> None:
        parsed = urlparse(self.path)
        path = parsed.path
        if path == "/api/tutor/materials/upload":
            self._upload_shared_material(parsed)
            return

        body = self._read_json()

        if not self._origin_is_same():
            self._send_json({"error": "Cross-origin request rejected."}, status=403)
            return

        if path == "/api/auth/logout":
            self._send_json(
                {"success": True},
                set_cookie=self._session_cookie(),
            )
            return

        if path in {"/api/payments/mpesa/stkpush", "/api/payments/visa/charge"}:
            self._send_json(
                {"error": "Unverified legacy payment endpoints are disabled."},
                status=HTTPStatus.GONE,
            )
            return

        if path == "/api/paystack/verify":
            reference = str(body.get("reference") or "").strip()
            if not reference or len(reference) > 120:
                self._send_json({"error": "A valid payment reference is required."}, status=400)
                return
            self._verify_paystack_payment(reference)
            return

        if path == "/api/paystack/initialize":
            actor = self._authenticated_user()
            if not actor:
                self._send_json({"error": "Authentication required."}, status=401)
                return
            if actor["role"] != "student":
                self._send_json({"error": "Student account required."}, status=403)
                return

            course_id = str(body.get("courseId") or "").strip()
            plan_type = str(body.get("planType") or "").strip()
            payment_method = str(body.get("paymentMethod") or "").strip()
            if (
                not course_id
                or plan_type not in {"per_session", "monthly_pass"}
                or payment_method not in {"mpesa", "visa"}
            ):
                self._send_json(
                    {"error": "Choose a valid course, plan, and payment method."},
                    status=400,
                )
                return

            with DB_LOCK:
                conn = get_conn()
                try:
                    course = conn.execute(
                        """
                        SELECT id, per_session_price_kes, monthly_pass_price_kes
                        FROM courses WHERE id = %s
                        """,
                        (course_id,),
                    ).fetchone()
                finally:
                    conn.close()
            if not course:
                self._send_json({"error": "Course not found."}, status=404)
                return

            amount = Decimal(
                course[
                    "monthly_pass_price_kes"
                    if plan_type == "monthly_pass"
                    else "per_session_price_kes"
                ]
            ).quantize(Decimal("0.01"))
            if amount <= 0:
                self._send_json(
                    {"error": "This course does not have a payable price configured."},
                    status=400,
                )
                return

            reference = f"lugha-{uuid.uuid4().hex}"
            init_payload = {
                "email": actor["email"],
                "amount": str(int((amount * 100).quantize(Decimal("1")))),
                "currency": "KES",
                "reference": reference,
                "channels": ["card"] if payment_method == "visa" else ["mobile_money"],
            }
            callback_url = os.environ.get("PAYSTACK_CALLBACK_URL", "").strip()
            if callback_url:
                init_payload["callback_url"] = callback_url
            with DB_LOCK:
                conn = get_conn()
                try:
                    conn.execute(
                        """
                        INSERT INTO api_payment_transactions (
                            reference, student_id, course_id, plan_type,
                            amount_kes, payment_method
                        )
                        VALUES (%s, %s, %s, %s, %s, %s)
                        """,
                        (
                            reference,
                            actor["id"],
                            course_id,
                            plan_type,
                            amount,
                            payment_method,
                        ),
                    )
                    conn.commit()
                finally:
                    conn.close()
            try:
                response_json = paystack_request("transaction/initialize", init_payload)
            except PaystackRequestError as error:
                with DB_LOCK:
                    conn = get_conn()
                    try:
                        conn.execute(
                            """
                            UPDATE api_payment_transactions
                            SET status = 'initialization_failed'
                            WHERE reference = %s
                            """,
                            (reference,),
                        )
                        conn.commit()
                    finally:
                        conn.close()
                self._send_json({"error": str(error)}, status=502)
                return

            payment_data = response_json.get("data")
            if (
                response_json.get("status") is not True
                or not isinstance(payment_data, dict)
                or not payment_data.get("authorization_url")
                or payment_data.get("reference") != reference
            ):
                with DB_LOCK:
                    conn = get_conn()
                    try:
                        conn.execute(
                            """
                            UPDATE api_payment_transactions
                            SET status = 'initialization_failed',
                                provider_response = %s::jsonb
                            WHERE reference = %s
                            """,
                            (
                                json.dumps({"status": "initialization_failed"}),
                                reference,
                            ),
                        )
                        conn.commit()
                    finally:
                        conn.close()
                self._send_json(
                    {"error": "Paystack could not initialize this checkout."},
                    status=502,
                )
                return

            with DB_LOCK:
                conn = get_conn()
                try:
                    conn.execute(
                        """
                        UPDATE api_payment_transactions
                        SET status = 'initialized',
                            provider_response = %s::jsonb
                        WHERE reference = %s
                        """,
                        (
                            json.dumps({"status": "initialized"}),
                            reference,
                        ),
                    )
                    conn.commit()
                finally:
                    conn.close()
            self._send_json(
                {
                    "authorization_url": str(payment_data["authorization_url"]),
                    "reference": reference,
                },
                status=201,
            )
            return

        if path == "/api/tutor/word-games":
            if not self._require_tutor():
                return
            course_id = str(body.get("course_id") or "").strip()
            target_word = str(body.get("target_word") or "").strip()
            english_translation = str(body.get("english_translation") or "").strip()
            clue = str(body.get("clue") or "").strip()
            lang_code = str(body.get("lang_code") or "").strip()
            audio_material_id = str(body.get("audio_material_id") or "").strip() or None
            if (
                not course_id
                or len(course_id) > 64
                or not target_word
                or len(target_word) > 120
                or not english_translation
                or len(english_translation) > 120
                or len(clue) > 240
                or not re.fullmatch(r"[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8}){0,2}", lang_code)
                or len(lang_code) > 20
            ):
                self._send_json(
                    {
                        "error": (
                            "Provide a target word, English meaning, valid language code, "
                            "and a clue under 240 characters."
                        )
                    },
                    status=400,
                )
                return
            with DB_LOCK:
                conn = get_conn()
                try:
                    course = conn.execute(
                        "SELECT id, audience FROM courses WHERE id = %s",
                        (course_id,),
                    ).fetchone()
                    if not course or course["audience"] != "children":
                        self._send_json(
                            {"error": "Choose an existing children’s course."}, status=400
                        )
                        return
                    item_count = conn.execute(
                        "SELECT COUNT(*) AS item_count FROM word_game_items WHERE course_id = %s",
                        (course_id,),
                    ).fetchone()["item_count"]
                    if item_count >= 30:
                        self._send_json(
                            {
                                "error": (
                                    "This course already has 30 game words. Remove a word before adding another."
                                )
                            },
                            status=409,
                        )
                        return
                    if audio_material_id:
                        audio_material = conn.execute(
                            """
                            SELECT id FROM shared_materials
                            WHERE id = %s AND course_id = %s AND material_type = 'audio'
                            """,
                            (audio_material_id, course_id),
                        ).fetchone()
                        if not audio_material:
                            self._send_json(
                                {
                                    "error": (
                                        "Choose an audio recording uploaded for this course."
                                    )
                                },
                                status=400,
                            )
                            return
                    item_id = f"word_{uuid.uuid4().hex}"
                    try:
                        conn.execute(
                            """
                            INSERT INTO word_game_items (
                                id, course_id, target_word, english_translation,
                                clue, lang_code, audio_material_id, created_by
                            )
                            VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
                            """,
                            (
                                item_id,
                                course_id,
                                target_word,
                                english_translation,
                                clue,
                                lang_code,
                                audio_material_id,
                                self._actor_user_id(),
                            ),
                        )
                    except psycopg.errors.UniqueViolation:
                        conn.rollback()
                        self._send_json(
                            {"error": "That target word already exists in this course."},
                            status=409,
                        )
                        return
                    item = conn.execute(
                        """
                        SELECT i.*, sm.media_url AS audio_url, sm.title AS audio_title
                        FROM word_game_items i
                        LEFT JOIN shared_materials sm
                          ON sm.id = i.audio_material_id AND sm.material_type = 'audio'
                        WHERE i.id = %s
                        """,
                        (item_id,),
                    ).fetchone()
                    conn.commit()
                    self._send_json({"success": True, "item": dict(item)}, status=201)
                finally:
                    conn.close()
            return

        if path == "/api/tutor/word-games/delete":
            if not self._require_tutor():
                return
            item_id = str(body.get("item_id") or "").strip()
            if not item_id:
                self._send_json({"error": "item_id is required."}, status=400)
                return
            with DB_LOCK:
                conn = get_conn()
                try:
                    deleted = conn.execute(
                        "DELETE FROM word_game_items WHERE id = %s RETURNING id",
                        (item_id,),
                    ).fetchone()
                    if not deleted:
                        self._send_json({"error": "Game word not found."}, status=404)
                        return
                    conn.commit()
                    self._send_json({"success": True})
                finally:
                    conn.close()
            return

        if path == "/api/student/word-games/score":
            actor = self._authenticated_user()
            if not actor:
                self._send_json({"error": "Authentication required."}, status=401)
                return
            if actor["role"] != "student":
                self._send_json({"error": "Student account required."}, status=403)
                return
            course_id = str(body.get("course_id") or "").strip()
            score = body.get("score")
            pairs_matched = body.get("pairs_matched")
            if (
                not course_id
                or type(score) is not int
                or type(pairs_matched) is not int
                or not 1 <= pairs_matched <= 30
                or score != pairs_matched * 25
            ):
                self._send_json({"error": "A valid completed game score is required."}, status=400)
                return
            with DB_LOCK:
                conn = get_conn()
                try:
                    course = conn.execute(
                        """
                        SELECT c.id, c.language_name, c.title
                        FROM courses c
                        WHERE c.id = %s AND c.audience = 'children'
                          AND EXISTS (
                              SELECT 1 FROM enrollments e
                              WHERE e.course_id = c.id AND e.student_id = %s
                                AND e.payment_status = 'completed'
                                AND (
                                    e.plan_type <> 'monthly_pass'
                                    OR e.expires_at > NOW()
                                )
                          )
                        """,
                        (course_id, actor["id"]),
                    ).fetchone()
                    if not course:
                        self._send_json(
                            {
                                "error": (
                                    "An active enrollment in this children’s course is required."
                                )
                            },
                            status=403,
                        )
                        return
                    row = conn.execute(
                        """
                        INSERT INTO word_game_scores (
                            id, student_id, course_id, language_name,
                            score, pairs_matched, played_at
                        )
                        VALUES (%s, %s, %s, %s, %s, %s, NOW())
                        RETURNING *
                        """,
                        (
                            f"wg_{uuid.uuid4().hex}",
                            actor["id"],
                            course_id,
                            course["language_name"],
                            score,
                            pairs_matched,
                        ),
                    ).fetchone()
                    conn.commit()
                    self._send_json(
                        {
                            "success": True,
                            "score": {
                                **dict(row),
                                "student_uid": actor["uid"],
                                "student_name": actor["full_name"],
                                "course_title": course["title"],
                            },
                        },
                        status=201,
                    )
                finally:
                    conn.close()
            return

        if path == "/api/student/makeups/request":
            actor = self._authenticated_user()
            if not actor:
                self._send_json({"error": "Authentication required."}, status=401)
                return
            if actor["role"] != "student":
                self._send_json({"error": "Student account required."}, status=403)
                return
            session_id = str(body.get("session_id") or "").strip()
            if not session_id:
                self._send_json({"error": "session_id is required."}, status=400)
                return
            with DB_LOCK:
                conn = get_conn()
                try:
                    credit = conn.execute(
                        """
                        SELECT sp.id
                        FROM subscription_periods sp
                        JOIN enrollments e ON e.id = sp.enrollment_id
                        JOIN class_attendance a
                          ON a.subscription_period_id = sp.id
                         AND a.session_id = %s
                         AND a.attendance_status = 'absent'
                        JOIN live_sessions s ON s.id = a.session_id
                        WHERE e.student_id = %s AND sp.makeup_status = 'available'
                          AND sp.ends_at > NOW() AND s.status <> 'cancelled'
                        ORDER BY sp.ends_at
                        LIMIT 1
                        FOR UPDATE OF sp
                        """,
                        (session_id, actor["id"]),
                    ).fetchone()
                    if not credit:
                        self._send_json(
                            {
                                "error": (
                                    "No active make-up credit is available for that missed class."
                                )
                            },
                            status=409,
                        )
                        return
                    updated = conn.execute(
                        """
                        UPDATE subscription_periods
                        SET makeup_status = 'requested', missed_session_id = %s,
                            requested_at = NOW(), updated_at = NOW()
                        WHERE id = %s
                        RETURNING id, makeup_status, missed_session_id
                        """,
                        (session_id, credit["id"]),
                    ).fetchone()
                    conn.commit()
                    self._send_json({"success": True, "request": dict(updated)})
                finally:
                    conn.close()
            return

        if path == "/api/tutor/attendance":
            if not self._require_tutor():
                return
            session_id = str(body.get("session_id") or "").strip()
            records = body.get("records")
            if not session_id or not isinstance(records, list) or not records:
                self._send_json(
                    {"error": "session_id and at least one attendance record are required."},
                    status=400,
                )
                return
            with DB_LOCK:
                conn = get_conn()
                try:
                    session = conn.execute(
                        "SELECT * FROM live_sessions WHERE id = %s FOR UPDATE",
                        (session_id,),
                    ).fetchone()
                    if not session:
                        self._send_json({"error": "Live session not found."}, status=404)
                        return
                    if session["status"] == "cancelled":
                        self._send_json(
                            {"error": "Cancelled classes cannot have attendance records."},
                            status=409,
                        )
                        return
                    if session["status"] != "completed":
                        self._send_json(
                            {
                                "error": (
                                    "Mark the session completed before recording attendance."
                                )
                            },
                            status=409,
                        )
                        return
                    actor_id = self._actor_user_id()
                    for record in records:
                        if not isinstance(record, dict):
                            self._send_json(
                                {"error": "Each attendance record must be an object."},
                                status=400,
                            )
                            return
                        enrollment_id = str(record.get("enrollment_id") or "").strip()
                        attendance_status = str(record.get("status") or "").strip()
                        if not enrollment_id or attendance_status not in {"present", "absent"}:
                            self._send_json(
                                {"error": "Each record needs an enrollment_id and valid status."},
                                status=400,
                            )
                            return
                        enrollment = conn.execute(
                            """
                            SELECT id, student_id FROM enrollments
                            WHERE id = %s AND course_id = %s
                              AND payment_status = 'completed'
                              AND (
                                  plan_type <> 'monthly_pass'
                                  OR EXISTS (
                                      SELECT 1 FROM subscription_periods sp
                                      WHERE sp.enrollment_id = enrollments.id
                                        AND %s >=
                                            (sp.starts_at AT TIME ZONE 'Africa/Nairobi')::date
                                        AND %s <
                                            (sp.ends_at AT TIME ZONE 'Africa/Nairobi')::date
                                  )
                              )
                            """,
                            (
                                enrollment_id,
                                session["course_id"],
                                session["session_date"],
                                session["session_date"],
                            ),
                        ).fetchone()
                        if not enrollment:
                            self._send_json(
                                {"error": "An attendance record references an inactive enrollment."},
                                status=409,
                            )
                            return
                        period = conn.execute(
                            """
                            SELECT id FROM subscription_periods
                            WHERE enrollment_id = %s
                              AND %s >= (starts_at AT TIME ZONE 'Africa/Nairobi')::date
                              AND %s < (ends_at AT TIME ZONE 'Africa/Nairobi')::date
                            ORDER BY starts_at DESC LIMIT 1
                            """,
                            (
                                enrollment_id,
                                session["session_date"],
                                session["session_date"],
                            ),
                        ).fetchone()
                        if attendance_status == "present" and period:
                            makeup = conn.execute(
                                """
                                SELECT makeup_status FROM subscription_periods
                                WHERE id = %s AND missed_session_id = %s
                                """,
                                (period["id"], session_id),
                            ).fetchone()
                            if makeup and makeup["makeup_status"] in {"scheduled", "used"}:
                                self._send_json(
                                    {
                                        "error": (
                                            "Attendance cannot be changed after a make-up "
                                            "has been scheduled or used."
                                        )
                                    },
                                    status=409,
                                )
                                return
                            if makeup and makeup["makeup_status"] == "requested":
                                conn.execute(
                                    """
                                    UPDATE subscription_periods
                                    SET makeup_status = 'available', missed_session_id = NULL,
                                        makeup_session_id = NULL, requested_at = NULL,
                                        updated_at = NOW()
                                    WHERE id = %s
                                    """,
                                    (period["id"],),
                                )
                        conn.execute(
                            """
                            INSERT INTO class_attendance (
                                session_id, enrollment_id, student_id,
                                attendance_status, subscription_period_id, marked_by
                            )
                            VALUES (%s, %s, %s, %s, %s, %s)
                            ON CONFLICT (session_id, enrollment_id) DO UPDATE SET
                                attendance_status = EXCLUDED.attendance_status,
                                subscription_period_id = EXCLUDED.subscription_period_id,
                                marked_by = EXCLUDED.marked_by,
                                marked_at = NOW()
                            """,
                            (
                                session_id,
                                enrollment_id,
                                enrollment["student_id"],
                                attendance_status,
                                period["id"] if period else None,
                                actor_id,
                            ),
                        )
                    conn.commit()
                    self._send_json({"success": True})
                except Exception:
                    conn.rollback()
                    raise
                finally:
                    conn.close()
            return

        if path == "/api/tutor/makeups/update":
            if not self._require_tutor():
                return
            credit_id = str(body.get("credit_id") or "").strip()
            action = str(body.get("action") or "").strip()
            if not credit_id or action not in {"schedule", "complete"}:
                self._send_json(
                    {"error": "credit_id and a valid action are required."}, status=400
                )
                return
            with DB_LOCK:
                conn = get_conn()
                try:
                    credit = conn.execute(
                        """
                        SELECT sp.*, e.course_id
                        FROM subscription_periods sp
                        JOIN enrollments e ON e.id = sp.enrollment_id
                        WHERE sp.id = %s FOR UPDATE OF sp
                        """,
                        (credit_id,),
                    ).fetchone()
                    if not credit:
                        self._send_json({"error": "Make-up request not found."}, status=404)
                        return
                    if action == "schedule":
                        session_id = str(body.get("makeup_session_id") or "").strip()
                        session = conn.execute(
                            """
                            SELECT id, status FROM live_sessions
                            WHERE id = %s AND course_id = %s
                              AND session_date >= CURRENT_DATE AND status = 'scheduled'
                            """,
                            (session_id, credit["course_id"]),
                        ).fetchone()
                        if (
                            credit["makeup_status"] not in {"requested", "scheduled"}
                            or not session
                            or session["status"] == "cancelled"
                        ):
                            self._send_json(
                                {
                                    "error": (
                                        "Choose a future scheduled class in the same course "
                                        "for an open make-up request."
                                    )
                                },
                                status=409,
                            )
                            return
                        conn.execute(
                            """
                            UPDATE subscription_periods
                            SET makeup_status = 'scheduled', makeup_session_id = %s,
                                updated_at = NOW()
                            WHERE id = %s
                            """,
                            (session_id, credit_id),
                        )
                    else:
                        makeup_session_id = credit["makeup_session_id"]
                        session = conn.execute(
                            "SELECT status FROM live_sessions WHERE id = %s",
                            (makeup_session_id,),
                        ).fetchone()
                        if (
                            credit["makeup_status"] != "scheduled"
                            or not session
                            or session["status"] != "completed"
                        ):
                            self._send_json(
                                {"error": "Mark the scheduled make-up class completed first."},
                                status=409,
                            )
                            return
                        conn.execute(
                            """
                            UPDATE subscription_periods
                            SET makeup_status = 'used', updated_at = NOW()
                            WHERE id = %s
                            """,
                            (credit_id,),
                        )
                    conn.commit()
                    self._send_json({"success": True})
                finally:
                    conn.close()
            return

        if path == "/api/auth/register":
            full_name = str(body.get("fullName") or "").strip()
            email = str(body.get("email") or "").strip().lower()
            password = body.get("password")
            if (
                not full_name
                or len(full_name) > 150
                or not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", email)
                or len(email) > 200
                or not isinstance(password, str)
                or not 6 <= len(password) <= 1024
            ):
                self._send_json(
                    {"error": "Enter a valid name, email, and password of at least 6 characters."},
                    status=400,
                )
                return

            password_hash = hash_password(password)
            user_uid = f"student-{uuid.uuid4()}"
            with DB_LOCK:
                conn = get_conn()
                try:
                    row = conn.execute(
                        """
                        INSERT INTO users (uid, full_name, email, password_hash, role)
                        VALUES (%s, %s, %s, %s, 'student')
                        RETURNING uid, full_name, email, role, is_admin, is_active,
                                  has_test_access, auth_session_version, created_at
                        """,
                        (user_uid, full_name, email, password_hash),
                    ).fetchone()
                    conn.commit()
                    self._send_json(
                        {"user": auth_user_payload(row)},
                        status=201,
                        set_cookie=self._session_cookie(
                            row["uid"], int(row["auth_session_version"])
                        ),
                    )
                except psycopg.errors.UniqueViolation:
                    conn.rollback()
                    self._send_json(
                        {"error": "An account with this email already exists."},
                        status=409,
                    )
                finally:
                    conn.close()
            return

        if path == "/api/auth/login":
            email = str(body.get("email") or "").strip().lower()
            password = body.get("password")
            if not email or not isinstance(password, str) or not password:
                self._send_json(
                    {"error": "Enter your email address and password."}, status=400
                )
                return

            with DB_LOCK:
                conn = get_conn()
                try:
                    row = conn.execute(
                        """
                        SELECT uid, full_name, email, role, is_admin, is_active,
                               has_test_access, auth_session_version,
                               created_at, last_login_at, password_hash
                        FROM users
                        WHERE LOWER(email) = %s AND role = 'student'
                        """,
                        (email,),
                    ).fetchone()
                    if not row or not verify_password(password, row["password_hash"]):
                        self._send_json(
                            {"error": "Invalid student email or password."}, status=401
                        )
                        return
                    if not row["is_active"]:
                        self._send_json(
                            {"error": "This student account has been suspended."},
                            status=403,
                        )
                        return

                    conn.execute(
                        "UPDATE users SET last_login_at = NOW() WHERE uid = %s",
                        (row["uid"],),
                    )
                    conn.commit()
                    self._send_json(
                        {"user": auth_user_payload(row)},
                        set_cookie=self._session_cookie(
                            row["uid"], int(row["auth_session_version"])
                        ),
                    )
                finally:
                    conn.close()
            return

        if path == "/api/auth/tutor-login":
            email = str(body.get("email") or "").strip().lower()
            password = str(body.get("password") or "")
            secret_pin = str(body.get("pin") or body.get("secretKey") or "").strip()

            if not email or not password or not secret_pin:
                self._send_json(
                    {"error": "Admin Email, Password, and 6-digit Security PIN are all required."},
                    status=400,
                )
                return

            now_ts = time.time()
            with TUTOR_LOGIN_LOCK:
                record = TUTOR_FAILED_ATTEMPTS.get(email)
                if record and float(record.get("locked_until", 0)) > now_ts:
                    remaining = int(float(record["locked_until"]) - now_ts) + 1
                    self._send_json(
                        {
                            "error": f"Too many failed attempts. Portal locked for {remaining}s.",
                            "retry_after_seconds": remaining,
                        },
                        status=429,
                    )
                    return

            def _record_tutor_failure(reason: str) -> None:
                with TUTOR_LOGIN_LOCK:
                    rec = TUTOR_FAILED_ATTEMPTS.setdefault(email, {"count": 0, "locked_until": 0.0})
                    if float(rec.get("locked_until", 0)) <= time.time() and int(rec.get("count", 0)) >= MAX_TUTOR_ATTEMPTS:
                        rec["count"] = 0
                    rec["count"] = int(rec.get("count", 0)) + 1
                    if int(rec["count"]) >= MAX_TUTOR_ATTEMPTS:
                        rec["locked_until"] = time.time() + TUTOR_LOCKOUT_SECONDS

                with DB_LOCK:
                    c = get_conn()
                    try:
                        log_audit(
                            c,
                            user_email=email,
                            role="tutor_admin",
                            endpoint="/api/auth/tutor-login",
                            action="TUTOR_3FA_LOGIN_FAILED",
                            status="401_UNAUTHORIZED",
                            details=reason,
                        )
                        c.commit()
                    finally:
                        c.close()

            with DB_LOCK:
                conn = get_conn()
                try:
                    row = conn.execute(
                        """
                        SELECT uid, full_name, email, role, is_admin, is_active,
                               has_test_access, auth_session_version,
                               created_at, last_login_at, password_hash, admin_pin_hash
                        FROM users
                        WHERE LOWER(email) = %s AND role = 'tutor' AND is_admin = TRUE
                        """,
                        (email,),
                    ).fetchone()

                    if not row:
                        _record_tutor_failure("Unknown tutor/admin email or non-admin role.")
                        self._send_json(
                            {"error": "Invalid Admin Email, Password, or Security PIN."},
                            status=401,
                        )
                        return

                    if not row["is_active"]:
                        _record_tutor_failure("Attempted login to suspended tutor/admin account.")
                        self._send_json(
                            {"error": "This tutor/admin account is disabled."},
                            status=403,
                        )
                        return

                    password_ok = verify_password(password, row["password_hash"])
                    pin_ok = bool(row["admin_pin_hash"]) and verify_password(
                        secret_pin, row["admin_pin_hash"]
                    )

                    if not (password_ok and pin_ok):
                        _record_tutor_failure("Failed password or 6-digit security PIN verification.")
                        self._send_json(
                            {"error": "Invalid Admin Email, Password, or Security PIN."},
                            status=401,
                        )
                        return

                    with TUTOR_LOGIN_LOCK:
                        TUTOR_FAILED_ATTEMPTS.pop(email, None)

                    conn.execute(
                        "UPDATE users SET last_login_at = NOW() WHERE uid = %s",
                        (row["uid"],),
                    )
                    log_audit(
                        conn,
                        user_email=row["email"],
                        role="tutor_admin",
                        endpoint="/api/auth/tutor-login",
                        action="TUTOR_3FA_LOGIN_SUCCESS",
                        status="200_OK",
                        details=f"3-Factor Tutor/Admin verification succeeded for {row['full_name']}.",
                    )
                    conn.commit()
                    self._send_json(
                        {"user": auth_user_payload(row)},
                        set_cookie=self._session_cookie(
                            row["uid"], int(row["auth_session_version"])
                        ),
                    )
                finally:
                    conn.close()
            return

        if path == "/api/student/readiness":
            actor = self._authenticated_user()
            if not actor:
                self._send_json({"error": "Authentication required."}, status=401)
                return
            if actor["role"] != "student":
                self._send_json({"error": "Student account required."}, status=403)
                return
            student_id = int(actor["id"])
            course_id = str(body.get("course_id") or "")
            is_ready = body.get("is_ready")
            if not course_id or not isinstance(is_ready, bool):
                self._send_json(
                    {"error": "course_id and a boolean is_ready value are required."},
                    status=400,
                )
                return
            with DB_LOCK:
                conn = get_conn()
                try:
                    row = conn.execute(
                        """
                        SELECT id FROM enrollments
                        WHERE student_id = %s AND course_id = %s
                          AND payment_status = 'completed'
                        """,
                        (student_id, course_id),
                    ).fetchone()
                    if not row:
                        self._send_json(
                            {"error": "Enrollment not found for student and course"},
                            status=404,
                        )
                        return
                    conn.execute(
                        "UPDATE enrollments SET is_ready_for_class = %s WHERE id = %s",
                        (is_ready, row["id"]),
                    )
                    conn.commit()
                    self._send_json(
                        {
                            "success": True,
                            "enrollment_id": row["id"],
                            "is_ready_for_class": bool(is_ready),
                            "timestamp": datetime.now(timezone.utc).isoformat(),
                        }
                    )
                finally:
                    conn.close()
            return

        if path == "/api/student/preferred-slot":
            actor = self._authenticated_user()
            if not actor:
                self._send_json({"error": "Authentication required."}, status=401)
                return
            if actor["role"] != "student":
                self._send_json({"error": "Student account required."}, status=403)
                return
            student_id = int(actor["id"])
            course_id = str(body.get("course_id") or "")
            slot_label = str(body.get("slot_label") or "").strip()
            next_time = str(body.get("next_time") or "").strip()
            if not course_id or len(slot_label) > 150 or len(next_time) > 150:
                self._send_json(
                    {"error": "A valid course_id and schedule values are required."},
                    status=400,
                )
                return
            with DB_LOCK:
                conn = get_conn()
                try:
                    row = conn.execute(
                        """
                        SELECT id FROM enrollments
                        WHERE student_id = %s AND course_id = %s
                          AND payment_status = 'completed'
                        """,
                        (student_id, course_id),
                    ).fetchone()
                    if not row:
                        self._send_json({"error": "Enrollment not found"}, status=404)
                        return
                    conn.execute(
                        """
                        UPDATE enrollments
                        SET preferred_slot = %s, next_live_session = %s
                        WHERE id = %s
                        """,
                        (slot_label, next_time, row["id"]),
                    )
                    conn.commit()
                    updated = conn.execute(
                        "SELECT * FROM enrollments WHERE id = %s", (row["id"],)
                    ).fetchone()
                    enr = row_to_enrollment(updated)
                    self._send_json(
                        {
                            "success": True,
                            "enrollment": enr,
                            "preferred_time_slot": enr["preferred_time_slot"],
                            "next_live_session": enr["next_live_session"],
                        }
                    )
                finally:
                    conn.close()
            return

        if path == "/api/tutor/verify-payment":
            if not self._require_tutor():
                return
            enrollment_id = str(body.get("enrollment_id") or "")
            action = (body.get("action") or "verify").strip().lower()
            notes = body.get("notes")
            if action not in {"verify", "revoke"}:
                self._send_json({"error": "Action must be 'verify' or 'revoke'"}, status=400)
                return
            with DB_LOCK:
                conn = get_conn()
                try:
                    row = conn.execute(
                        "SELECT * FROM enrollments WHERE id = %s", (enrollment_id,)
                    ).fetchone()
                    if not row:
                        self._send_json({"error": "Enrollment record not found"}, status=404)
                        return
                    if bool(row.get("is_test_access", False)):
                        self._send_json(
                            {
                                "error": (
                                    "Manage test access from Admin & Security; it is not a payment enrollment."
                                )
                            },
                            status=409,
                        )
                        return
                    if action == "verify":
                        payment_status = "completed"
                        verified = True
                        final_notes = (
                            notes
                            or "Payment manually certified by Tutor. Access granted."
                        )
                    else:
                        payment_status = "revoked"
                        verified = False
                        final_notes = notes or "Access suspended or flagged by Tutor."

                    conn.execute(
                        """
                        UPDATE enrollments
                        SET payment_status = %s, payment_verified_by_tutor = %s, tutor_confirmation_notes = %s
                        WHERE id = %s
                        """,
                        (payment_status, verified, final_notes, enrollment_id),
                    )
                    log_audit(
                        conn,
                        user_email=self._actor_email(),
                        role="tutor",
                        endpoint="/api/tutor/verify-payment",
                        action=(
                            "TUTOR_PAYMENT_VERIFIED"
                            if action == "verify"
                            else "TUTOR_ACCESS_REVOKED"
                        ),
                        status="200_OK",
                        details=f"Enrollment #{enrollment_id}: {action.upper()} action taken. Status: {payment_status}. Notes: {final_notes}",
                    )
                    conn.commit()
                    enr = row_to_enrollment(
                        conn.execute(
                            "SELECT * FROM enrollments WHERE id = %s", (enrollment_id,)
                        ).fetchone()
                    )
                    self._send_json(
                        {
                            "success": True,
                            "enrollment": enr,
                            "message": (
                                "Payment confirmed by tutor. Student access verified."
                                if action == "verify"
                                else "Student access suspended."
                            ),
                        }
                    )
                finally:
                    conn.close()
            return

        if path == "/api/tutor/live-sessions":
            if not self._require_tutor():
                return
            course_id = str(body.get("course_id") or "").strip()
            session_date = str(body.get("session_date") or "").strip()
            start_time_eat = str(body.get("start_time_eat") or "").strip()
            end_time_eat = str(body.get("end_time_eat") or "").strip()
            topic = str(body.get("topic") or "").strip()
            status_val = str(body.get("status") or "scheduled").strip()
            if status_val not in {"scheduled", "live_now", "completed", "cancelled"}:
                status_val = "scheduled"

            if not course_id or not session_date or not start_time_eat or not end_time_eat or not topic:
                self._send_json(
                    {"error": "course_id, session_date, start_time_eat, end_time_eat, and topic are required."},
                    status=400,
                )
                return

            with DB_LOCK:
                conn = get_conn()
                try:
                    course = conn.execute(
                        "SELECT id, title, jitsi_room_name FROM courses WHERE id = %s",
                        (course_id,),
                    ).fetchone()
                    if not course:
                        self._send_json({"error": "Course not found"}, status=404)
                        return

                    session_id = str(body.get("id") or f"live_{int(time.time() * 1000)}_{random.randint(100, 999)}")
                    jitsi_room_url = (
                        str(body.get("jitsi_room_url") or "").strip()
                        or f"https://meet.jit.si/{course['jitsi_room_name']}"
                    )
                    actor_id = self._actor_user_id()

                    row = conn.execute(
                        """
                        INSERT INTO live_sessions (
                            id, course_id, session_date, start_time_eat, end_time_eat,
                            topic, jitsi_room_url, status, updated_by, updated_at
                        )
                        VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, NOW())
                        ON CONFLICT (id) DO UPDATE SET
                            course_id = EXCLUDED.course_id,
                            session_date = EXCLUDED.session_date,
                            start_time_eat = EXCLUDED.start_time_eat,
                            end_time_eat = EXCLUDED.end_time_eat,
                            topic = EXCLUDED.topic,
                            jitsi_room_url = EXCLUDED.jitsi_room_url,
                            status = EXCLUDED.status,
                            updated_by = EXCLUDED.updated_by,
                            updated_at = NOW()
                        RETURNING *
                        """,
                        (
                            session_id,
                            course_id,
                            session_date,
                            start_time_eat,
                            end_time_eat,
                            topic,
                            jitsi_room_url,
                            status_val,
                            actor_id,
                        ),
                    ).fetchone()

                    log_audit(
                        conn,
                        user_email=self._actor_email(),
                        role="tutor",
                        endpoint="/api/tutor/live-sessions",
                        action="LIVE_SESSION_SCHEDULE_PUBLISHED",
                        status="200_OK",
                        details=f"Published session '{topic}' for course {course_id} on {session_date} ({start_time_eat}-{end_time_eat} EAT).",
                    )
                    conn.commit()
                    self._send_json({"success": True, "session": dict(row)}, status=201)
                finally:
                    conn.close()
            return

        if path == "/api/tutor/live-sessions/status":
            if not self._require_tutor():
                return
            session_id = str(body.get("session_id") or "").strip()
            status_val = str(body.get("status") or "").strip()
            if not session_id or status_val not in {
                "scheduled",
                "live_now",
                "completed",
                "cancelled",
            }:
                self._send_json({"error": "Valid session_id and status are required."}, status=400)
                return

            with DB_LOCK:
                conn = get_conn()
                try:
                    actor_id = self._actor_user_id()
                    row = conn.execute(
                        """
                        UPDATE live_sessions
                        SET status = %s, updated_by = %s, updated_at = NOW()
                        WHERE id = %s
                        RETURNING *
                        """,
                        (status_val, actor_id, session_id),
                    ).fetchone()
                    if not row:
                        self._send_json({"error": "Live session not found"}, status=404)
                        return
                    conn.commit()
                    self._send_json({"success": True, "session": dict(row)})
                finally:
                    conn.close()
            return

        if path == "/api/tutor/class-emails":
            if not self._require_tutor():
                return
            course_id = str(body.get("course_id") or "").strip()
            recipient_email = str(body.get("recipient_email") or "").strip()
            recipient_name = str(body.get("recipient_name") or "").strip()
            subject = str(body.get("subject") or "").strip()
            message_body = str(body.get("message_body") or "").strip()
            class_time_info = str(body.get("class_time_info") or "").strip()

            if not course_id or not recipient_email or not subject or not message_body:
                self._send_json(
                    {"error": "course_id, recipient_email, subject, and message_body are required."},
                    status=400,
                )
                return

            with DB_LOCK:
                conn = get_conn()
                try:
                    course = conn.execute(
                        "SELECT id FROM courses WHERE id = %s", (course_id,)
                    ).fetchone()
                    if not course:
                        self._send_json({"error": "Course not found"}, status=404)
                        return

                    notif_id = f"email_{int(time.time() * 1000)}_{random.randint(100, 999)}"
                    actor_id = self._actor_user_id()
                    row = conn.execute(
                        """
                        INSERT INTO class_email_notifications (
                            id, course_id, recipient_email, recipient_name,
                            subject, message_body, class_time_info, sent_by, sent_at
                        )
                        VALUES (%s, %s, %s, %s, %s, %s, %s, %s, NOW())
                        RETURNING *
                        """,
                        (
                            notif_id,
                            course_id,
                            recipient_email,
                            recipient_name or recipient_email,
                            subject,
                            message_body,
                            class_time_info or "Scheduled Live Session",
                            actor_id,
                        ),
                    ).fetchone()
                    conn.commit()
                    self._send_json({"success": True, "notification": dict(row)}, status=201)
                finally:
                    conn.close()
            return

        if path == "/api/tutor/materials":
            if not self._require_tutor():
                return
            course_id = str(body.get("course_id") or "").strip()
            material_type = str(body.get("material_type") or "image").strip().lower()
            title = str(body.get("title") or "").strip()
            description = str(body.get("description") or "").strip()
            file_name = str(body.get("file_name") or "").strip()
            media_url = str(body.get("media_url") or "").strip()
            duration_label = body.get("duration_label")

            if material_type not in {"pdf", "audio", "image"} or not course_id or not title or not file_name or not media_url:
                self._send_json(
                    {"error": "course_id, material_type (pdf|audio|image), title, file_name, and media_url are required."},
                    status=400,
                )
                return

            with DB_LOCK:
                conn = get_conn()
                try:
                    course = conn.execute(
                        "SELECT id FROM courses WHERE id = %s", (course_id,)
                    ).fetchone()
                    if not course:
                        self._send_json({"error": "Course not found"}, status=404)
                        return

                    mat_id = f"mat_{int(time.time() * 1000)}_{random.randint(100, 999)}"
                    actor_id = self._actor_user_id()
                    row = conn.execute(
                        """
                        INSERT INTO shared_materials (
                            id, course_id, material_type, title, description,
                            file_name, media_url, duration_label, uploaded_by, created_at
                        )
                        VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, NOW())
                        RETURNING *
                        """,
                        (
                            mat_id,
                            course_id,
                            material_type,
                            title,
                            description,
                            file_name,
                            media_url,
                            duration_label,
                            actor_id,
                        ),
                    ).fetchone()
                    conn.commit()
                    self._send_json({"success": True, "material": dict(row)}, status=201)
                finally:
                    conn.close()
            return

        if path == "/api/tutor/tests":
            if not self._require_tutor():
                return
            course_id = str(body.get("course_id") or "").strip()
            audience = str(body.get("audience") or "adult").strip().lower()
            title = str(body.get("title") or "").strip()
            description = str(body.get("description") or "").strip()
            questions = body.get("questions") or []

            if audience not in {"adult", "children"} or not course_id or not title or not isinstance(questions, list) or len(questions) == 0:
                self._send_json(
                    {"error": "course_id, audience (adult|children), title, and at least one question are required."},
                    status=400,
                )
                return

            with DB_LOCK:
                conn = get_conn()
                try:
                    course = conn.execute(
                        "SELECT id FROM courses WHERE id = %s", (course_id,)
                    ).fetchone()
                    if not course:
                        self._send_json({"error": "Course not found"}, status=404)
                        return

                    test_id = f"test_{int(time.time() * 1000)}_{random.randint(100, 999)}"
                    actor_id = self._actor_user_id()
                    test_row = conn.execute(
                        """
                        INSERT INTO tests (
                            id, course_id, audience, title, description, created_by, created_at
                        )
                        VALUES (%s, %s, %s, %s, %s, %s, NOW())
                        RETURNING *
                        """,
                        (test_id, course_id, audience, title, description, actor_id),
                    ).fetchone()

                    saved_questions = []
                    for q in questions:
                        if not isinstance(q, dict):
                            continue
                        prompt = str(q.get("prompt") or "").strip()
                        options = q.get("options") or []
                        correct_index = int(q.get("correctIndex") or q.get("correct_index") or 0)
                        if not prompt or not isinstance(options, list) or len(options) < 2:
                            continue
                        q_row = conn.execute(
                            """
                            INSERT INTO test_questions (
                                test_id, prompt, options_json, correct_index
                            )
                            VALUES (%s, %s, %s::jsonb, %s)
                            RETURNING id, prompt, options_json, correct_index
                            """,
                            (
                                test_id,
                                prompt,
                                json.dumps(options),
                                max(0, min(correct_index, len(options) - 1)),
                            ),
                        ).fetchone()
                        opts_val = q_row["options_json"]
                        if isinstance(opts_val, str):
                            opts_val = json.loads(opts_val)
                        saved_questions.append(
                            {
                                "id": str(q_row["id"]),
                                "prompt": q_row["prompt"],
                                "options": opts_val,
                                "correctIndex": int(q_row["correct_index"]),
                            }
                        )

                    conn.commit()
                    self._send_json(
                        {
                            "success": True,
                            "test": {**dict(test_row), "questions": saved_questions},
                        },
                        status=201,
                    )
                finally:
                    conn.close()
            return

        if path == "/api/tutor/users/toggle-suspend":
            if not self._require_tutor():
                return
            uid = str(body.get("uid") or "").strip()
            if not uid:
                self._send_json({"error": "uid is required."}, status=400)
                return

            with DB_LOCK:
                conn = get_conn()
                try:
                    user_row = conn.execute(
                        "SELECT id, uid, email, role, is_active FROM users WHERE uid = %s",
                        (uid,),
                    ).fetchone()
                    if not user_row:
                        self._send_json({"error": "User not found"}, status=404)
                        return
                    if user_row["role"] == "tutor":
                        self._send_json(
                            {"error": "Tutor/Admin accounts cannot be suspended here."},
                            status=400,
                        )
                        return

                    next_active = not bool(user_row["is_active"])
                    updated = conn.execute(
                        """
                        UPDATE users
                        SET is_active = %s
                        WHERE id = %s
                        RETURNING uid, full_name, email, role, is_admin, is_active,
                                  has_test_access, created_at
                        """,
                        (next_active, user_row["id"]),
                    ).fetchone()

                    log_audit(
                        conn,
                        user_email=self._actor_email(),
                        role="tutor_admin",
                        endpoint="/api/tutor/users/toggle-suspend",
                        action="STUDENT_REACTIVATED" if next_active else "STUDENT_SUSPENDED",
                        status="200_OK",
                        details=f"{'Reactivated' if next_active else 'Suspended'} student account {user_row['email']}.",
                    )
                    conn.commit()
                    self._send_json({"success": True, "user": auth_user_payload(updated)})
                finally:
                    conn.close()
            return

        if path == "/api/tutor/users/toggle-test-access":
            if not self._require_tutor():
                return
            uid = str(body.get("uid") or "").strip()
            if not uid:
                self._send_json({"error": "uid is required."}, status=400)
                return

            with DB_LOCK:
                conn = get_conn()
                try:
                    user = conn.execute(
                        """
                        SELECT id, uid, email, full_name, role, is_active, has_test_access
                        FROM users WHERE uid = %s FOR UPDATE
                        """,
                        (uid,),
                    ).fetchone()
                    if not user:
                        self._send_json({"error": "Student account not found."}, status=404)
                        return
                    if user["role"] != "student":
                        self._send_json(
                            {"error": "Test course access can only be assigned to student accounts."},
                            status=400,
                        )
                        return

                    enable_test_access = not bool(user["has_test_access"])
                    if enable_test_access:
                        existing_test_user = conn.execute(
                            """
                            SELECT email FROM users
                            WHERE has_test_access = TRUE AND id <> %s
                            LIMIT 1
                            """,
                            (user["id"],),
                        ).fetchone()
                        if existing_test_user:
                            self._send_json(
                                {
                                    "error": (
                                        "Only one student test account can be active. "
                                        "Remove access from the current test account first."
                                    )
                                },
                                status=409,
                            )
                            return
                        courses = conn.execute(
                            """
                            SELECT id, jitsi_room_name, lessons_count
                            FROM courses ORDER BY id ASC
                            """
                        ).fetchall()
                        if not courses:
                            self._send_json(
                                {"error": "Create at least one course before granting test access."},
                                status=409,
                            )
                            return
                        for course in courses:
                            active_enrollment = conn.execute(
                                """
                                SELECT id FROM enrollments
                                WHERE student_id = %s AND course_id = %s
                                  AND payment_status = 'completed'
                                  AND (
                                      plan_type <> 'monthly_pass'
                                      OR expires_at > NOW()
                                  )
                                LIMIT 1
                                """,
                                (user["id"], course["id"]),
                            ).fetchone()
                            if active_enrollment:
                                continue
                            conn.execute(
                                """
                                INSERT INTO enrollments (
                                    id, student_id, course_id, plan_type, amount_kes,
                                    payment_method, transaction_ref, payment_status,
                                    jitsi_room_url, is_ready_for_class, total_modules,
                                    is_test_access
                                )
                                VALUES (
                                    %s, %s, %s, 'per_session', 0,
                                    'mpesa', %s, 'completed', %s, FALSE, %s, TRUE
                                )
                                """,
                                (
                                    f"test_{uuid.uuid4().hex}",
                                    user["id"],
                                    course["id"],
                                    f"TEST-{uuid.uuid4().hex}",
                                    f"https://meet.jit.si/{course['jitsi_room_name']}",
                                    course["lessons_count"],
                                ),
                            )
                    else:
                        conn.execute(
                            """
                            DELETE FROM enrollments
                            WHERE student_id = %s AND is_test_access = TRUE
                            """,
                            (user["id"],),
                        )

                    updated = conn.execute(
                        """
                        UPDATE users SET has_test_access = %s
                        WHERE id = %s
                        RETURNING uid, full_name, email, role, is_admin, is_active,
                                  has_test_access, created_at
                        """,
                        (enable_test_access, user["id"]),
                    ).fetchone()
                    action = (
                        "STUDENT_TEST_ACCESS_GRANTED"
                        if enable_test_access
                        else "STUDENT_TEST_ACCESS_REVOKED"
                    )
                    log_audit(
                        conn,
                        user_email=self._actor_email(),
                        role="tutor_admin",
                        endpoint="/api/tutor/users/toggle-test-access",
                        action=action,
                        status="200_OK",
                        details=(
                            f"{'Granted' if enable_test_access else 'Revoked'} full course test "
                            f"access for student {user['email']}."
                        ),
                    )
                    test_enrollments = [
                        dict(row)
                        for row in conn.execute(
                            """
                            SELECT e.*, c.title AS course_title, c.language_name,
                                   c.audience, c.jitsi_room_name,
                                   u.uid AS student_uid, u.full_name AS student_name,
                                   u.email AS student_email
                            FROM enrollments e
                            JOIN courses c ON c.id = e.course_id
                            JOIN users u ON u.id = e.student_id
                            WHERE e.student_id = %s AND e.is_test_access = TRUE
                            ORDER BY c.id ASC
                            """,
                            (user["id"],),
                        ).fetchall()
                    ]
                    conn.commit()
                    self._send_json(
                        {
                            "success": True,
                            "user": auth_user_payload(updated),
                            "test_enrollments": test_enrollments,
                        }
                    )
                except psycopg.errors.UniqueViolation:
                    conn.rollback()
                    self._send_json(
                        {
                            "error": (
                                "Only one student test account can be active. "
                                "Remove access from the current test account first."
                            )
                        },
                        status=409,
                    )
                except Exception:
                    conn.rollback()
                    raise
                finally:
                    conn.close()
            return

        if path == "/api/tutor/users/credentials":
            if not self._require_tutor():
                return
            actor = self._authenticated_user()
            target_uid = str(body.get("target_uid") or "").strip()
            admin_password = body.get("admin_password")
            admin_pin = body.get("admin_pin")
            new_password = body.get("new_password", "")
            generate_pin = body.get("generate_pin")
            if (
                not target_uid
                or len(target_uid) > 128
                or not isinstance(admin_password, str)
                or not admin_password
                or not isinstance(admin_pin, str)
                or not admin_pin
                or not isinstance(new_password, str)
                or (new_password and not 12 <= len(new_password) <= 1024)
                or type(generate_pin) is not bool
                or (not new_password and not generate_pin)
            ):
                self._send_json(
                    {
                        "error": (
                            "Choose a tutor and provide your current password and PIN. "
                            "Enter a new password of at least 12 characters or generate a new PIN."
                        )
                    },
                    status=400,
                )
                return

            generated_pin = None
            if generate_pin:
                disallowed_pins = {"000000", "111111", "123456", "654321", "999999"}
                while generated_pin is None or generated_pin in disallowed_pins:
                    generated_pin = f"{secrets.randbelow(1_000_000):06d}"

            if not actor:
                self._send_json({"error": "Authentication required."}, status=401)
                return

            with DB_LOCK:
                conn = get_conn()
                try:
                    admin = conn.execute(
                        """
                        SELECT password_hash, admin_pin_hash
                        FROM users
                        WHERE id = %s AND role = 'tutor' AND is_admin = TRUE
                          AND is_active = TRUE
                        """,
                        (actor["id"],),
                    ).fetchone()
                    if (
                        not admin
                        or not verify_password(admin_password, admin["password_hash"])
                        or not verify_password(admin_pin, admin["admin_pin_hash"] or "")
                    ):
                        log_audit(
                            conn,
                            user_email=actor["email"],
                            role="tutor_admin",
                            endpoint="/api/tutor/users/credentials",
                            action="TUTOR_CREDENTIAL_UPDATE_REJECTED",
                            status="403_FORBIDDEN",
                            details="Credential update rejected because re-authentication failed.",
                        )
                        conn.commit()
                        self._send_json(
                            {"error": "Current administrator password or PIN is incorrect."},
                            status=403,
                        )
                        return

                    target = conn.execute(
                        """
                        SELECT id, uid, full_name, email, role
                        FROM users WHERE uid = %s FOR UPDATE
                        """,
                        (target_uid,),
                    ).fetchone()
                    if not target:
                        self._send_json({"error": "Tutor account not found."}, status=404)
                        return
                    if target["role"] != "tutor":
                        self._send_json(
                            {"error": "Credential resets are restricted to tutor accounts."},
                            status=400,
                        )
                        return

                    password_hash = hash_password(new_password) if new_password else None
                    pin_hash = hash_password(generated_pin) if generated_pin else None
                    updated = conn.execute(
                        """
                        UPDATE users
                        SET password_hash = COALESCE(%s, password_hash),
                            admin_pin_hash = COALESCE(%s, admin_pin_hash),
                            auth_session_version = auth_session_version + 1
                        WHERE id = %s
                        RETURNING uid, full_name, email
                        """,
                        (password_hash, pin_hash, target["id"]),
                    ).fetchone()
                    changed = []
                    if password_hash:
                        changed.append("password")
                    if pin_hash:
                        changed.append("security PIN")
                    log_audit(
                        conn,
                        user_email=actor["email"],
                        role="tutor_admin",
                        endpoint="/api/tutor/users/credentials",
                        action="TUTOR_CREDENTIALS_UPDATED",
                        status="200_OK",
                        details=(
                            f"Updated {' and '.join(changed)} for tutor {target['email']}; "
                            "existing sessions were invalidated."
                        ),
                    )
                    conn.commit()
                    self._send_json(
                        {
                            "success": True,
                            "target_user": {
                                "uid": updated["uid"],
                                "fullName": updated["full_name"],
                                "email": updated["email"],
                            },
                            "password_changed": bool(password_hash),
                            "generated_pin": generated_pin,
                        },
                        set_cookie=(
                            self._session_cookie()
                            if target["uid"] == actor["uid"]
                            else None
                        ),
                    )
                except Exception:
                    conn.rollback()
                    raise
                finally:
                    conn.close()
            return

        if path == "/api/tutor/users/create-tutor":
            if not self._require_tutor():
                return
            full_name = str(body.get("fullName") or body.get("full_name") or "").strip()
            email = str(body.get("email") or "").strip().lower()
            password = str(body.get("password") or "")
            admin_pin = str(body.get("adminPin") or body.get("admin_pin") or "").strip()

            if (
                not full_name
                or len(full_name) > 150
                or not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", email)
                or len(password) < 6
                or len(admin_pin) < 4
            ):
                self._send_json(
                    {"error": "Provide full name, valid email, 6+ char password, and 4+ digit PIN."},
                    status=400,
                )
                return

            with DB_LOCK:
                conn = get_conn()
                try:
                    tutor_uid = f"tutor-{uuid.uuid4()}"
                    row = conn.execute(
                        """
                        INSERT INTO users (
                            uid, full_name, email, password_hash, role,
                            is_admin, admin_pin_hash, is_active
                        )
                        VALUES (%s, %s, %s, %s, 'tutor', TRUE, %s, TRUE)
                        RETURNING uid, full_name, email, role, is_admin, is_active, created_at
                        """,
                        (
                            tutor_uid,
                            full_name,
                            email,
                            hash_password(password),
                            hash_password(admin_pin),
                        ),
                    ).fetchone()
                    log_audit(
                        conn,
                        user_email=self._actor_email(),
                        role="tutor_admin",
                        endpoint="/api/tutor/users/create-tutor",
                        action="TUTOR_ADMIN_PROVISIONED",
                        status="201_CREATED",
                        details=f"Authorized new Tutor & Admin account for {email}.",
                    )
                    conn.commit()
                    self._send_json({"success": True, "user": auth_user_payload(row)}, status=201)
                except psycopg.errors.UniqueViolation:
                    conn.rollback()
                    self._send_json(
                        {"error": "An account with this email already exists."},
                        status=409,
                    )
                finally:
                    conn.close()
            return

        if path == "/api/tutor/curriculum/update-pdf":
            if not self._require_tutor():
                return
            course_id = str(body.get("course_id") or "")
            pdf_name = body.get("pdf_name")
            notes = body.get("notes") or "Updated lesson plan"
            with DB_LOCK:
                conn = get_conn()
                try:
                    course = conn.execute(
                        "SELECT * FROM courses WHERE id = %s", (course_id,)
                    ).fetchone()
                    if not course:
                        self._send_json({"error": "Course not found"}, status=404)
                        return
                    new_pdf = pdf_name or course["pdf_title"]
                    conn.execute(
                        "UPDATE courses SET pdf_title = %s WHERE id = %s",
                        (new_pdf, course_id),
                    )
                    log_audit(
                        conn,
                        user_email=self._actor_email(),
                        role="tutor",
                        endpoint="/api/tutor/curriculum/update-pdf",
                        action="CURRICULUM_PDF_UPDATED",
                        status="200_OK",
                        details=f"Course #{course_id} ({course['title']}) PDF updated to '{new_pdf}'. Notes: {notes}",
                    )
                    conn.commit()
                    updated = dict(
                        conn.execute(
                            "SELECT * FROM courses WHERE id = %s", (course_id,)
                        ).fetchone()
                    )
                    self._send_json(
                        {
                            "success": True,
                            "course": updated,
                            "message": f"Curriculum PDF successfully updated for {updated['title']}. Students can view immediately.",
                        }
                    )
                finally:
                    conn.close()
            return

        if path == "/api/audio/submit":
            actor = self._authenticated_user()
            if not actor:
                self._send_json({"error": "Authentication required."}, status=401)
                return
            if actor["role"] != "student":
                self._send_json({"error": "Student account required."}, status=403)
                return
            student_id = actor["id"]
            course_id = body.get("course_id")
            if not course_id:
                self._send_json({"error": "Course is required"}, status=400)
                return
            student_id = int(student_id)
            course_id = str(course_id)
            phrase = body.get("phrase") or "Jambo, habari yako?"
            language = body.get("language") or "Swahili"
            audio_base64 = body.get("audio_base64") or "data:audio/wav;base64,sample"
            score = random.randint(85, 98)
            feedback = (
                "High accuracy native cadence detected."
                if score > 90
                else "Tone is good, focus on nasal vowel stress."
            )
            sub_id = f"sub_{int(time.time() * 1000)}"
            submitted_at = now_str()

            with DB_LOCK:
                conn = get_conn()
                try:
                    enrollment = conn.execute(
                        """
                        SELECT 1 FROM enrollments
                        WHERE student_id = %s AND course_id = %s
                          AND payment_status = 'completed'
                        """,
                        (student_id, course_id),
                    ).fetchone()
                    if not enrollment:
                        self._send_json({"error": "Completed enrollment required."}, status=403)
                        return
                    conn.execute(
                        """
                        INSERT INTO audio_submissions (
                            id, student_id, course_id, phrase, language,
                            audio_url, accuracy_score, tutor_feedback, submitted_at
                        ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)
                        """,
                        (
                            sub_id,
                            student_id,
                            course_id,
                            phrase,
                            language,
                            audio_base64,
                            score,
                            feedback,
                            submitted_at,
                        ),
                    )
                    conn.commit()
                    row = row_to_audio_submission(
                        conn.execute(
                            "SELECT * FROM audio_submissions WHERE id = %s", (sub_id,)
                        ).fetchone()
                    )
                    self._send_json({"success": True, "submission": row})
                finally:
                    conn.close()
            return

        if path == "/api/tutor/audio-feedback":
            if not self._require_tutor():
                return
            submission_id = body.get("submission_id")
            feedback_text = body.get("feedback_text") or ""
            with DB_LOCK:
                conn = get_conn()
                try:
                    row = conn.execute(
                        "SELECT id FROM audio_submissions WHERE id = %s", (submission_id,)
                    ).fetchone()
                    if not row:
                        self._send_json({"error": "Submission not found"}, status=404)
                        return
                    conn.execute(
                        """
                        UPDATE audio_submissions
                        SET tutor_feedback = %s, tutor_audio_url = 'tutor_pronunciation_correction.mp3'
                        WHERE id = %s
                        """,
                        (feedback_text, submission_id),
                    )
                    conn.commit()
                    updated = row_to_audio_submission(
                        conn.execute(
                            "SELECT * FROM audio_submissions WHERE id = %s",
                            (submission_id,),
                        ).fetchone()
                    )
                    self._send_json({"success": True, "submission": updated})
                finally:
                    conn.close()
            return

        self._send_json({"error": "Endpoint not found"}, status=404)


def run_server() -> None:
    session_signing_key()
    init_db()
    host = os.environ.get("PYTHON_HOST", "127.0.0.1")
    port = int(os.environ.get("PYTHON_PORT", "8765"))
    server = ThreadingHTTPServer((host, port), LughaHandler)
    print(
        f"LughaSmart backend listening on http://{host}:{port} "
        f"(PostgreSQL: {database_name()})",
        flush=True,
    )
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    run_server()