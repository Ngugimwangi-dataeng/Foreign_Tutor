import io
import os
import tempfile
import unittest
from decimal import Decimal
from pathlib import Path
from unittest.mock import patch
from urllib.parse import urlencode, urlparse

import psycopg

from backend.app import (
    LEGACY_DEFAULT_TUTOR_PASSWORD,
    LEGACY_DEFAULT_TUTOR_PIN,
    UPLOAD_CHUNK_SIZE,
    SESSION_MAX_AGE_SECONDS,
    LughaHandler,
    _valid_shared_material_signature,
    auth_user_payload,
    create_session_token,
    hash_password,
    session_claims_from_token,
    session_signing_key,
    session_uid_from_token,
    verify_password,
)


class SessionTokenTests(unittest.TestCase):
    def test_student_payload_cannot_report_admin_privilege(self):
        payload = auth_user_payload(
            {
                "uid": "student-test",
                "full_name": "Test Student",
                "email": "test.student@example.com",
                "role": "student",
                "is_admin": True,
                "is_active": True,
                "has_test_access": True,
                "created_at": "2026-01-01",
            }
        )
        self.assertEqual(payload["role"], "student")
        self.assertFalse(payload["isAdmin"])

    def test_valid_session_token_returns_uid(self):
        with patch.dict(os.environ, {"AUTH_SESSION_SECRET": "k" * 32}):
            token = create_session_token("student-123")
            self.assertEqual(session_uid_from_token(token), "student-123")

    def test_tampered_session_token_is_rejected(self):
        with patch.dict(os.environ, {"AUTH_SESSION_SECRET": "k" * 32}):
            token = create_session_token("student-123")
            tampered_token = token[:-1] + ("A" if token[-1] != "A" else "B")
            self.assertIsNone(session_uid_from_token(tampered_token))

    def test_auth_version_is_signed_into_session_token(self):
        with patch.dict(os.environ, {"AUTH_SESSION_SECRET": "k" * 32}):
            token = create_session_token("tutor-123", auth_version=4)
            self.assertEqual(session_claims_from_token(token), ("tutor-123", 4))

    def test_older_auth_version_is_rejected_after_credential_reset(self):
        user = {
            "id": 7,
            "uid": "tutor-123",
            "full_name": "Tutor",
            "email": "tutor@example.test",
            "role": "tutor",
            "is_admin": True,
            "is_active": True,
            "has_test_access": False,
            "auth_session_version": 5,
            "created_at": "2026-01-01",
        }
        with (
            patch.dict(os.environ, {"AUTH_SESSION_SECRET": "k" * 32}),
            patch("backend.app.get_conn", return_value=_FakeSessionVersionConnection(user)),
        ):
            stale_request = _FakeSessionVersionRequest(
                create_session_token("tutor-123", auth_version=4)
            )
            current_request = _FakeSessionVersionRequest(
                create_session_token("tutor-123", auth_version=5)
            )

            self.assertIsNone(LughaHandler._authenticated_user(stale_request))
            self.assertEqual(
                LughaHandler._authenticated_user(current_request)["uid"],
                "tutor-123",
            )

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


class SharedMaterialUploadTests(unittest.TestCase):
    def test_supported_audio_and_pdf_signatures_are_recognized(self):
        samples = {
            ".pdf": b"%PDF-1.7",
            ".mp3": b"ID3\x04",
            ".wav": b"RIFF\x00\x00\x00\x00WAVE",
            ".ogg": b"OggS\x00",
            ".m4a": b"\x00\x00\x00\x18ftypM4A ",
        }
        for extension, header in samples.items():
            with self.subTest(extension=extension):
                self.assertTrue(_valid_shared_material_signature(extension, header))

    def test_extension_and_file_signature_must_match(self):
        self.assertFalse(_valid_shared_material_signature(".pdf", b"ID3\x04"))
        self.assertFalse(_valid_shared_material_signature(".mp3", b"not audio"))
        self.assertFalse(_valid_shared_material_signature(".exe", b"MZ"))

    def test_upload_streams_pdf_to_private_storage(self):
        payload = b"%PDF-1.7" + b"x" * (UPLOAD_CHUNK_SIZE + 100)
        request = _FakeUploadRequest(payload)
        query = urlencode(
            {
                "course_id": "course-1",
                "material_type": "pdf",
                "title": "Vocabulary notes",
                "description": "Lesson handout",
                "file_name": "notes.pdf",
            }
        )

        with tempfile.TemporaryDirectory() as storage_dir:
            with (
                patch("backend.app.MATERIALS_MEDIA_DIR", Path(storage_dir)),
                patch(
                    "backend.app.get_conn",
                    side_effect=[_FakeUploadConnection(), _FakeUploadConnection()],
                ),
            ):
                LughaHandler._upload_shared_material(
                    request,
                    urlparse(f"/api/tutor/materials/upload?{query}"),
                )

            self.assertEqual(request.response[1], 201)
            material = request.response[0]["material"]
            stored_file = Path(storage_dir) / f"{material['id']}.pdf"
            self.assertEqual(stored_file.stat().st_size, len(payload))
            self.assertEqual(material["media_url"], f"/api/materials/{material['id']}/file")

    def test_upload_rejects_mismatched_file_content(self):
        request = _FakeUploadRequest(b"not a PDF")
        query = urlencode(
            {
                "course_id": "course-1",
                "material_type": "pdf",
                "title": "Vocabulary notes",
                "file_name": "notes.pdf",
            }
        )

        with tempfile.TemporaryDirectory() as storage_dir:
            with (
                patch("backend.app.MATERIALS_MEDIA_DIR", Path(storage_dir)),
                patch("backend.app.get_conn", return_value=_FakeUploadConnection()),
            ):
                LughaHandler._upload_shared_material(
                    request,
                    urlparse(f"/api/tutor/materials/upload?{query}"),
                )

            self.assertEqual(request.response[1], 400)
            self.assertEqual(os.listdir(storage_dir), [])


class PaymentFlowTests(unittest.TestCase):
    def test_paystack_initialization_uses_course_price_and_authenticated_student(self):
        request = _FakePaymentRequest(
            "/api/paystack/initialize",
            {
                "courseId": "course-1",
                "planType": "monthly_pass",
                "paymentMethod": "mpesa",
                "amountKes": 1,
                "studentUid": "another-student",
            },
        )
        course_connection = _FakePaymentConnection(
            {"id": "course-1", "monthly_pass_price_kes": Decimal("9600.00")}
        )
        insert_connection = _FakePaymentConnection()
        update_connection = _FakePaymentConnection()
        gateway_payload = {}

        def fake_paystack_request(_endpoint, payload):
            gateway_payload.update(payload)
            return {
                "status": True,
                "data": {
                    "authorization_url": "https://checkout.paystack.com/example",
                    "reference": payload["reference"],
                },
            }

        with (
            patch(
                "backend.app.get_conn",
                side_effect=[course_connection, insert_connection, update_connection],
            ),
            patch("backend.app.paystack_request", side_effect=fake_paystack_request),
        ):
            LughaHandler.do_POST(request)

        self.assertEqual(request.response[1], 201)
        self.assertEqual(gateway_payload["amount"], "960000")
        self.assertEqual(gateway_payload["email"], "student@example.test")
        self.assertNotIn("metadata", gateway_payload)
        self.assertEqual(insert_connection.insert_params[1], 12)
        self.assertEqual(insert_connection.insert_params[4], Decimal("9600.00"))

    def test_paystack_amount_mismatch_does_not_activate_enrollment(self):
        payment = {
            "reference": "lugha_test_ref",
            "student_id": 12,
            "course_id": "course-1",
            "plan_type": "monthly_pass",
            "amount_kes": Decimal("9600.00"),
            "payment_method": "mpesa",
            "status": "initialized",
        }
        first_connection = _FakePaymentConnection(payment)
        verification_connection = _FakePaymentConnection(payment)
        request = _FakePaymentRequest(
            "/api/paystack/verify", {"reference": "lugha_test_ref"}
        )

        with (
            patch(
                "backend.app.get_conn",
                side_effect=[first_connection, verification_connection],
            ),
            patch(
                "backend.app.paystack_request",
                return_value={
                    "status": True,
                    "data": {
                        "status": "success",
                        "reference": "lugha_test_ref",
                        "amount": 100,
                        "currency": "KES",
                        "channel": "mobile_money",
                    },
                },
            ),
        ):
            LughaHandler.do_POST(request)

        self.assertEqual(request.response[1], 409)
        self.assertFalse(
            any("INSERT INTO enrollments" in query for query, _ in verification_connection.queries)
        )


class WordGameApiTests(unittest.TestCase):
    def test_tutor_can_add_word_with_audio_from_the_same_course(self):
        connection = _FakeWordGameConnection(
            course={"id": "kids-fr", "audience": "children"},
            audio_material={"id": "audio-1"},
            item={
                "id": "word-1",
                "course_id": "kids-fr",
                "target_word": "pomme",
                "english_translation": "apple",
                "clue": "A fruit",
                "lang_code": "fr-FR",
                "audio_material_id": "audio-1",
                "audio_title": "Pomme recording",
            },
        )
        request = _FakeWordGameRequest(
            "/api/tutor/word-games",
            {
                "course_id": "kids-fr",
                "target_word": "pomme",
                "english_translation": "apple",
                "clue": "A fruit",
                "lang_code": "fr-FR",
                "audio_material_id": "audio-1",
            },
            role="tutor",
        )

        with patch("backend.app.get_conn", return_value=connection):
            LughaHandler.do_POST(request)

        self.assertEqual(request.response[1], 201)
        self.assertEqual(request.response[0]["item"]["audio_title"], "Pomme recording")
        self.assertIn(
            ("audio-1", "kids-fr"),
            [params for query, params in connection.queries if "material_type = 'audio'" in query],
        )

    def test_tutor_cannot_attach_audio_from_another_course(self):
        connection = _FakeWordGameConnection(
            course={"id": "kids-fr", "audience": "children"},
            audio_material=None,
        )
        request = _FakeWordGameRequest(
            "/api/tutor/word-games",
            {
                "course_id": "kids-fr",
                "target_word": "pomme",
                "english_translation": "apple",
                "lang_code": "fr-FR",
                "audio_material_id": "audio-from-other-course",
            },
            role="tutor",
        )

        with patch("backend.app.get_conn", return_value=connection):
            LughaHandler.do_POST(request)

        self.assertEqual(request.response[1], 400)
        self.assertFalse(any("INSERT INTO word_game_items" in query for query, _ in connection.queries))

    def test_duplicate_target_word_returns_conflict(self):
        connection = _FakeWordGameConnection(
            course={"id": "kids-fr", "audience": "children"},
            duplicate_word=True,
        )
        request = _FakeWordGameRequest(
            "/api/tutor/word-games",
            {
                "course_id": "kids-fr",
                "target_word": "pomme",
                "english_translation": "apple",
                "lang_code": "fr-FR",
            },
            role="tutor",
        )

        with patch("backend.app.get_conn", return_value=connection):
            LughaHandler.do_POST(request)

        self.assertEqual(request.response[1], 409)

    def test_tutor_cannot_add_more_than_thirty_game_words(self):
        connection = _FakeWordGameConnection(
            course={"id": "kids-fr", "audience": "children"},
            word_item_count=30,
        )
        request = _FakeWordGameRequest(
            "/api/tutor/word-games",
            {
                "course_id": "kids-fr",
                "target_word": "pomme",
                "english_translation": "apple",
                "lang_code": "fr-FR",
            },
            role="tutor",
        )

        with patch("backend.app.get_conn", return_value=connection):
            LughaHandler.do_POST(request)

        self.assertEqual(request.response[1], 409)
        self.assertFalse(any("INSERT INTO word_game_items" in query for query, _ in connection.queries))

    def test_student_completed_score_is_persisted_for_active_children_course(self):
        connection = _FakeWordGameConnection(
            accessible_course={
                "id": "kids-fr",
                "language_name": "French",
                "title": "French for Kids",
            },
            score={
                "id": "score-1",
                "student_id": 12,
                "course_id": "kids-fr",
                "language_name": "French",
                "score": 50,
                "pairs_matched": 2,
                "played_at": "2026-01-02",
            },
        )
        request = _FakeWordGameRequest(
            "/api/student/word-games/score",
            {"course_id": "kids-fr", "score": 50, "pairs_matched": 2},
        )

        with patch("backend.app.get_conn", return_value=connection):
            LughaHandler.do_POST(request)

        self.assertEqual(request.response[1], 201)
        self.assertEqual(request.response[0]["score"]["course_title"], "French for Kids")
        score_insert = next(
            (query, params)
            for query, params in connection.queries
            if "INSERT INTO word_game_scores" in query
        )
        self.assertEqual(score_insert[1][2:6], ("kids-fr", "French", 50, 2))

    def test_invalid_or_inaccessible_score_is_rejected(self):
        invalid_request = _FakeWordGameRequest(
            "/api/student/word-games/score",
            {"course_id": "kids-fr", "score": 775, "pairs_matched": 31},
        )
        with patch("backend.app.get_conn") as get_conn:
            LughaHandler.do_POST(invalid_request)
        self.assertEqual(invalid_request.response[1], 400)
        get_conn.assert_not_called()

        connection = _FakeWordGameConnection(accessible_course=None)
        inaccessible_request = _FakeWordGameRequest(
            "/api/student/word-games/score",
            {"course_id": "kids-fr", "score": 25, "pairs_matched": 1},
        )
        with patch("backend.app.get_conn", return_value=connection):
            LughaHandler.do_POST(inaccessible_request)
        self.assertEqual(inaccessible_request.response[1], 403)
        self.assertFalse(any("INSERT INTO word_game_scores" in query for query, _ in connection.queries))


class TestStudentAccessApiTests(unittest.TestCase):
    def test_tutor_grants_all_course_access_without_creating_revenue(self):
        connection = _FakeTestAccessConnection(
            user={
                "id": 18,
                "uid": "student-test",
                "email": "student@example.test",
                "full_name": "Test Student",
                "role": "student",
                "is_active": True,
                "is_admin": False,
                "has_test_access": False,
                "created_at": "2026-01-01",
            },
            courses=[
                {"id": "adult-fr", "jitsi_room_name": "adult-room", "lessons_count": 8},
                {"id": "kids-fr", "jitsi_room_name": "kids-room", "lessons_count": 5},
            ],
        )
        request = _FakeTestAccessRequest({"uid": "student-test"})

        with patch("backend.app.get_conn", return_value=connection):
            LughaHandler.do_POST(request)

        self.assertEqual(request.response[1], 200)
        self.assertTrue(request.response[0]["user"]["hasTestAccess"])
        self.assertEqual(len(connection.enrollment_inserts), 2)
        for query, params in connection.enrollment_inserts:
            self.assertIn("'per_session', 0", query)
            self.assertIn("is_test_access", query)
            self.assertIn("TEST-", params[3])
        self.assertEqual(len(request.response[0]["test_enrollments"]), 2)

    def test_tutor_revokes_test_enrollments_without_touching_paid_enrollments(self):
        connection = _FakeTestAccessConnection(
            user={
                "id": 18,
                "uid": "student-test",
                "email": "student@example.test",
                "full_name": "Test Student",
                "role": "student",
                "is_active": True,
                "is_admin": False,
                "has_test_access": True,
                "created_at": "2026-01-01",
            }
        )
        request = _FakeTestAccessRequest({"uid": "student-test"})

        with patch("backend.app.get_conn", return_value=connection):
            LughaHandler.do_POST(request)

        self.assertEqual(request.response[1], 200)
        self.assertFalse(request.response[0]["user"]["hasTestAccess"])
        self.assertTrue(
            any(
                "DELETE FROM enrollments" in query
                and "is_test_access = TRUE" in query
                for query, _ in connection.queries
            )
        )

    def test_only_one_test_student_can_be_enabled_at_a_time(self):
        connection = _FakeTestAccessConnection(
            user={
                "id": 18,
                "uid": "student-test",
                "email": "student@example.test",
                "full_name": "Test Student",
                "role": "student",
                "is_active": True,
                "is_admin": False,
                "has_test_access": False,
                "created_at": "2026-01-01",
            },
            existing_test_user={"email": "another@example.test"},
        )
        request = _FakeTestAccessRequest({"uid": "student-test"})

        with patch("backend.app.get_conn", return_value=connection):
            LughaHandler.do_POST(request)

        self.assertEqual(request.response[1], 409)
        self.assertEqual(connection.enrollment_inserts, [])


class StudentTestsApiTests(unittest.TestCase):
    def test_student_receives_tests_for_active_enrollments_with_questions(self):
        connection = _FakeStudentTestsConnection(
            [
                {
                    "id": "test_123",
                    "course_id": "adult-fr",
                    "audience": "adult",
                    "title": "French basics",
                    "description": "Greetings",
                    "created_by": 7,
                    "created_at": "2026-12-20",
                    "question_id": 1,
                    "prompt": "Bonjour means?",
                    "options_json": ["Hello", "Goodbye"],
                    "correct_index": 0,
                }
            ]
        )
        request = _FakeStudentTestsRequest()

        with patch("backend.app.get_conn", return_value=connection):
            LughaHandler.do_GET(request)

        self.assertEqual(request.response[1], 200)
        self.assertEqual(
            request.response[0]["tests"][0]["questions"],
            [
                {
                    "id": "1",
                    "prompt": "Bonjour means?",
                    "options": ["Hello", "Goodbye"],
                    "correctIndex": 0,
                }
            ],
        )
        query, params = connection.queries[0]
        self.assertIn("e.student_id = %s", query)
        self.assertIn("e.payment_status = 'completed'", query)
        self.assertEqual(params, (12,))


class TutorCredentialApiTests(unittest.TestCase):
    def test_admin_can_reset_tutor_password_and_generate_hashed_pin(self):
        connection = _FakeTutorCredentialsConnection()
        request = _FakeTutorCredentialsRequest(
            "/api/tutor/users/credentials",
            {
                "target_uid": "tutor-target",
                "admin_password": "current-admin-password",
                "admin_pin": "246810",
                "new_password": "a-strong-new-password",
                "generate_pin": True,
            },
        )

        with (
            patch("backend.app.get_conn", return_value=connection),
            patch("backend.app.hash_password", side_effect=lambda secret: f"hashed:{secret}"),
            patch(
                "backend.app.verify_password",
                side_effect=lambda secret, stored: stored == f"hashed:{secret}",
            ),
        ):
            LughaHandler.do_POST(request)

        self.assertEqual(request.response[1], 200)
        generated_pin = request.response[0]["generated_pin"]
        self.assertRegex(generated_pin, r"^\d{6}$")
        self.assertEqual(connection.target["password_hash"], "hashed:a-strong-new-password")
        self.assertEqual(connection.target["admin_pin_hash"], f"hashed:{generated_pin}")
        self.assertEqual(connection.target["auth_session_version"], 1)
        self.assertNotIn("a-strong-new-password", repr(connection.audit_params))
        self.assertNotIn(generated_pin, repr(connection.audit_params))

    def test_credential_reset_requires_current_admin_password_and_pin(self):
        connection = _FakeTutorCredentialsConnection()
        request = _FakeTutorCredentialsRequest(
            "/api/tutor/users/credentials",
            {
                "target_uid": "tutor-target",
                "admin_password": "wrong-password",
                "admin_pin": "000000",
                "new_password": "a-strong-new-password",
                "generate_pin": False,
            },
        )

        with (
            patch("backend.app.get_conn", return_value=connection),
            patch("backend.app.hash_password", side_effect=lambda secret: f"hashed:{secret}"),
            patch("backend.app.verify_password", return_value=False),
        ):
            LughaHandler.do_POST(request)

        self.assertEqual(request.response[1], 403)
        self.assertEqual(connection.target["auth_session_version"], 0)
        self.assertFalse(any("UPDATE users" in query for query, _ in connection.queries))


class _FakePaymentRequest:
    def __init__(self, path, body=None):
        self.path = path
        self.body = body or {}
        self.response = None

    def _read_json(self):
        return self.body

    def _origin_is_same(self):
        return True

    def _authenticated_user(self):
        return {
            "id": 12,
            "uid": "student-12",
            "email": "student@example.test",
            "role": "student",
        }

    def _verify_paystack_payment(self, reference):
        return LughaHandler._verify_paystack_payment(self, reference)

    def _send_json(self, payload, status=200, **_kwargs):
        self.response = (payload, status)


class _FakePaymentConnection:
    def __init__(self, row=None):
        self.row = row
        self.queries = []
        self.insert_params = None

    def execute(self, query, params=()):
        self.queries.append((query, params))
        if "SELECT id, per_session_price_kes, monthly_pass_price_kes" in query:
            return _FakePaymentCursor(self.row)
        if "SELECT * FROM api_payment_transactions" in query:
            return _FakePaymentCursor(self.row)
        if "INSERT INTO api_payment_transactions" in query:
            self.insert_params = params
        return _FakePaymentCursor(self.row)

    def commit(self):
        pass

    def rollback(self):
        pass

    def close(self):
        pass


class _FakePaymentCursor:
    def __init__(self, row):
        self.row = row

    def fetchone(self):
        return self.row


class _FakeWordGameRequest:
    def __init__(self, path, body, role="student"):
        self.path = path
        self.body = body
        self.role = role
        self.response = None

    def _read_json(self):
        return self.body

    def _origin_is_same(self):
        return True

    def _authenticated_user(self):
        return {
            "id": 12,
            "uid": "student-12",
            "full_name": "Student Example",
            "role": self.role,
            "is_admin": self.role == "tutor",
        }

    def _require_tutor(self):
        if self.role == "tutor":
            return True
        self._send_json({"error": "Tutor access required."}, status=403)
        return False

    def _actor_user_id(self):
        return 12

    def _send_json(self, payload, status=200, **_kwargs):
        self.response = (payload, status)


class _FakeWordGameConnection:
    def __init__(
        self,
        course=None,
        audio_material=None,
        item=None,
        accessible_course=None,
        score=None,
        duplicate_word=False,
        word_item_count=0,
    ):
        self.course = course
        self.audio_material = audio_material
        self.item = item
        self.accessible_course = accessible_course
        self.score = score
        self.duplicate_word = duplicate_word
        self.word_item_count = word_item_count
        self.queries = []

    def execute(self, query, params=()):
        self.queries.append((query, params))
        if "SELECT id, audience FROM courses" in query:
            return _FakeWordGameCursor(self.course)
        if "SELECT COUNT(*) AS item_count FROM word_game_items" in query:
            return _FakeWordGameCursor({"item_count": self.word_item_count})
        if "SELECT id FROM shared_materials" in query:
            return _FakeWordGameCursor(self.audio_material)
        if "INSERT INTO word_game_items" in query:
            if self.duplicate_word:
                raise psycopg.errors.UniqueViolation("duplicate target word")
            return _FakeWordGameCursor(None)
        if "SELECT i.*, sm.media_url AS audio_url" in query:
            return _FakeWordGameCursor(self.item)
        if "SELECT c.id, c.language_name, c.title" in query:
            return _FakeWordGameCursor(self.accessible_course)
        if "INSERT INTO word_game_scores" in query:
            return _FakeWordGameCursor(self.score)
        return _FakeWordGameCursor(None)

    def commit(self):
        pass

    def rollback(self):
        pass

    def close(self):
        pass


class _FakeWordGameCursor:
    def __init__(self, row):
        self.row = row

    def fetchone(self):
        return self.row


class _FakeTestAccessRequest:
    def __init__(self, body):
        self.path = "/api/tutor/users/toggle-test-access"
        self.body = body
        self.response = None

    def _read_json(self):
        return self.body

    def _origin_is_same(self):
        return True

    def _require_tutor(self):
        return True

    def _actor_email(self):
        return "tutor@example.test"

    def _send_json(self, payload, status=200, **_kwargs):
        self.response = (payload, status)


class _FakeStudentTestsRequest:
    path = "/api/student/tests"

    def __init__(self):
        self.response = None

    def _authenticated_user(self):
        return {"id": 12, "role": "student"}

    def _send_json(self, payload, status=200, **_kwargs):
        self.response = (payload, status)


class _FakeStudentTestsConnection:
    def __init__(self, rows):
        self.rows = rows
        self.queries = []

    def execute(self, query, params=()):
        self.queries.append((query, params))
        return _FakeStudentTestsCursor(self.rows)

    def close(self):
        pass


class _FakeStudentTestsCursor:
    def __init__(self, rows):
        self.rows = rows

    def fetchall(self):
        return self.rows


class _FakeTestAccessConnection:
    def __init__(self, user, courses=None, existing_test_user=None):
        self.user = user
        self.courses = courses or []
        self.existing_test_user = existing_test_user
        self.enrollment_inserts = []
        self.test_enrollments = []
        self.queries = []

    def execute(self, query, params=()):
        self.queries.append((query, params))
        if "SELECT id, uid, email, full_name, role, is_active, has_test_access" in query:
            return _FakeWordGameCursor(self.user)
        if "SELECT email FROM users" in query and "has_test_access = TRUE" in query:
            return _FakeWordGameCursor(self.existing_test_user)
        if "SELECT id, jitsi_room_name, lessons_count" in query:
            return _FakeTestAccessCursor(self.courses)
        if "INSERT INTO enrollments" in query:
            self.enrollment_inserts.append((query, params))
            self.test_enrollments.append(
                {
                    "id": params[0],
                    "student_id": params[1],
                    "course_id": params[2],
                    "transaction_ref": params[3],
                    "jitsi_room_url": params[4],
                    "is_test_access": True,
                }
            )
            return _FakeWordGameCursor(None)
        if "UPDATE users SET has_test_access" in query:
            self.user["has_test_access"] = params[0]
            return _FakeWordGameCursor(self.user)
        if "SELECT e.*, c.title AS course_title" in query:
            return _FakeTestAccessCursor(self.test_enrollments)
        if "INSERT INTO security_audit_logs" in query:
            return _FakeWordGameCursor({"id": 1})
        return _FakeWordGameCursor(None)

    def commit(self):
        pass

    def rollback(self):
        pass

    def close(self):
        pass


class _FakeTestAccessCursor:
    def __init__(self, rows):
        self.rows = rows

    def fetchall(self):
        return self.rows


class _FakeTutorCredentialsRequest:
    def __init__(self, path, body):
        self.path = path
        self.body = body
        self.response = None

    def _read_json(self):
        return self.body

    def _origin_is_same(self):
        return True

    def _require_tutor(self):
        return True

    def _authenticated_user(self):
        return {
            "id": 7,
            "uid": "tutor-admin",
            "email": "admin@example.test",
            "role": "tutor",
            "is_admin": True,
        }

    def _send_json(self, payload, status=200, **kwargs):
        self.response = (payload, status, kwargs)

    def _session_cookie(self):
        return "session=; Max-Age=0"


class _FakeSessionVersionRequest:
    def __init__(self, token):
        self.headers = {"Cookie": f"lugha_session={token}"}


class _FakeSessionVersionConnection:
    def __init__(self, user):
        self.user = user

    def execute(self, _query, _params=()):
        return _FakeWordGameCursor(self.user)

    def close(self):
        pass


class _FakeTutorCredentialsConnection:
    def __init__(self):
        self.admin = {
            "password_hash": "hashed:current-admin-password",
            "admin_pin_hash": "hashed:246810",
        }
        self.target = {
            "id": 20,
            "uid": "tutor-target",
            "full_name": "Target Tutor",
            "email": "target@example.test",
            "role": "tutor",
            "password_hash": "old-password-hash",
            "admin_pin_hash": "old-pin-hash",
            "auth_session_version": 0,
        }
        self.audit_params = ()
        self.queries = []

    def execute(self, query, params=()):
        self.queries.append((query, params))
        if "SELECT password_hash, admin_pin_hash" in query:
            return _FakeWordGameCursor(self.admin)
        if "SELECT id, uid, full_name, email, role" in query:
            return _FakeWordGameCursor(self.target)
        if "UPDATE users" in query:
            password_hash, pin_hash, _target_id = params
            if password_hash:
                self.target["password_hash"] = password_hash
            if pin_hash:
                self.target["admin_pin_hash"] = pin_hash
            self.target["auth_session_version"] += 1
            return _FakeWordGameCursor(
                {
                    "uid": self.target["uid"],
                    "full_name": self.target["full_name"],
                    "email": self.target["email"],
                }
            )
        if "INSERT INTO security_audit_logs" in query:
            self.audit_params = params
            return _FakeWordGameCursor({"id": 1})
        return _FakeWordGameCursor(None)

    def commit(self):
        pass

    def rollback(self):
        pass

    def close(self):
        pass


class _FakeUploadRequest:
    def __init__(self, payload: bytes):
        self.headers = {"Content-Length": str(len(payload))}
        self.rfile = io.BytesIO(payload)
        self.close_connection = False
        self.response = None

    def _origin_is_same(self):
        return True

    def _require_tutor(self):
        return True

    def _actor_user_id(self):
        return 7

    def _send_json(self, payload, status=200):
        self.response = (payload, status)


class _FakeUploadCursor:
    def __init__(self, row):
        self.row = row

    def fetchone(self):
        return self.row


class _FakeUploadConnection:
    def execute(self, query, params=()):
        if "SELECT id FROM courses" in query:
            return _FakeUploadCursor({"id": params[0]})
        return _FakeUploadCursor(
            {
                "id": params[0],
                "course_id": params[1],
                "material_type": params[2],
                "title": params[3],
                "description": params[4],
                "file_name": params[5],
                "media_url": params[6],
            }
        )

    def commit(self):
        pass

    def rollback(self):
        pass

    def close(self):
        pass


if __name__ == "__main__":
    unittest.main()
