"""Automated API and validation tests for HealthTrack using an isolated temporary SQLite DB."""

from __future__ import annotations

import sys
from datetime import datetime, time, timedelta, timezone
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import sessionmaker

# Ensure project root is importable when invoking `pytest` directly.
PROJECT_ROOT = Path(__file__).resolve().parent.parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from backend.database import Base, get_db  # noqa: E402
from backend.main import app, seed_initial_data  # noqa: E402
from backend.models import SymptomRecord  # noqa: E402


@pytest.fixture()
def test_env(tmp_path: Path):
    """Provide a TestClient and SQLAlchemy session factory backed by a temporary SQLite file."""
    db_file = tmp_path / "test_healthtrack.db"
    test_engine = create_engine(
        f"sqlite:///{db_file}",
        connect_args={"check_same_thread": False},
    )
    TestingSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=test_engine)
    Base.metadata.create_all(bind=test_engine)

    def override_get_db():
        db = TestingSessionLocal()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = override_get_db
    client = TestClient(app)
    try:
        yield client, TestingSessionLocal
    finally:
        app.dependency_overrides.clear()
        test_engine.dispose()


def test_valid_symptom_submission(test_env):
    """Valid payload creates a persisted record with HTTP 201 and a UTC timestamp."""
    client, _ = test_env
    response = client.post(
        "/symptoms",
        json={
            "patient_id": "  P010  ",
            "description": "  Mild migraine behind right eye  ",
            "severity": 6,
        },
    )

    assert response.status_code == 201
    data = response.json()
    assert data["id"] >= 1
    assert data["patient_id"] == "P010"
    assert data["description"] == "Mild migraine behind right eye"
    assert data["severity"] == 6
    assert data["timestamp"].endswith("Z")

    # Verify timestamp parses cleanly as UTC ISO-8601.
    parsed = datetime.fromisoformat(data["timestamp"])
    assert parsed.tzinfo == timezone.utc


@pytest.mark.parametrize(
    "payload",
    [
        {"patient_id": "P001", "description": "", "severity": 5},
        {"patient_id": "P001", "description": "   \t\n  ", "severity": 5},
        {"patient_id": "", "description": "Headache", "severity": 5},
        {"patient_id": "   ", "description": "Headache", "severity": 5},
    ],
)
def test_empty_and_whitespace_inputs_rejected(test_env, payload):
    """Empty and whitespace-only patient IDs or descriptions must be rejected with 422."""
    client, _ = test_env
    response = client.post("/symptoms", json=payload)
    assert response.status_code == 422


@pytest.mark.parametrize(
    "bad_severity",
    [0, 11, -3, True, False, "5", 5.5, None],
)
def test_invalid_severity_values_rejected(test_env, bad_severity):
    """Severity 0, 11, booleans, floats, strings, and null must be rejected with 422."""
    client, _ = test_env
    response = client.post(
        "/symptoms",
        json={
            "patient_id": "P001",
            "description": "Dizziness",
            "severity": bad_severity,
        },
    )
    assert response.status_code == 422


def test_patient_isolation(test_env):
    """GET /symptoms/{patient_id} must return only records belonging to that patient."""
    client, _ = test_env
    r1 = client.post("/symptoms", json={"patient_id": "P100", "description": "Cough", "severity": 3})
    r2 = client.post("/symptoms", json={"patient_id": "P200", "description": "Fever", "severity": 7})
    r3 = client.post("/symptoms", json={"patient_id": "P100", "description": "Fatigue", "severity": 5})

    assert r1.status_code == 201
    assert r2.status_code == 201
    assert r3.status_code == 201

    p100_records = client.get("/symptoms/P100").json()
    p200_records = client.get("/symptoms/P200").json()

    assert len(p100_records) == 2
    assert all(rec["patient_id"] == "P100" for rec in p100_records)
    assert [rec["description"] for rec in p100_records] == ["Cough", "Fatigue"]

    assert len(p200_records) == 1
    assert p200_records[0]["patient_id"] == "P200"
    assert p200_records[0]["description"] == "Fever"


def test_timestamp_sorting_and_uniqueness(test_env):
    """Records must have unique UTC timestamps and be returned in ascending timestamp order."""
    client, SessionLocal = test_env
    base_time = datetime.now(timezone.utc).replace(tzinfo=None, microsecond=0) - timedelta(days=3)

    # Insert older and intermediate timestamps out of chronological insertion order.
    with SessionLocal() as db:
        db.add_all(
            [
                SymptomRecord(
                    patient_id="P300",
                    description="Second chronologically",
                    severity=5,
                    timestamp=base_time + timedelta(hours=4),
                ),
                SymptomRecord(
                    patient_id="P300",
                    description="First chronologically",
                    severity=2,
                    timestamp=base_time,
                ),
            ]
        )
        db.commit()

    # Rapid consecutive API submissions must still receive strictly unique ascending timestamps.
    r_a = client.post("/symptoms", json={"patient_id": "P300", "description": "Third", "severity": 7})
    r_b = client.post("/symptoms", json={"patient_id": "P300", "description": "Fourth", "severity": 8})
    assert r_a.status_code == 201
    assert r_b.status_code == 201

    history = client.get("/symptoms/P300")
    assert history.status_code == 200
    rows = history.json()

    assert [row["description"] for row in rows] == [
        "First chronologically",
        "Second chronologically",
        "Third",
        "Fourth",
    ]
    timestamps = [row["timestamp"] for row in rows]
    assert len(set(timestamps)) == len(timestamps)
    parsed_times = [datetime.fromisoformat(ts) for ts in timestamps]
    assert parsed_times == sorted(parsed_times)


def test_empty_history(test_env):
    """Patients with no records return empty lists from both history and analytics endpoints."""
    client, _ = test_env

    symptoms_res = client.get("/symptoms/P_NONEXISTENT")
    assert symptoms_res.status_code == 200
    assert symptoms_res.json() == []

    analytics_res = client.get("/analytics/daily-average/P_NONEXISTENT")
    assert analytics_res.status_code == 200
    assert analytics_res.json() == []


def test_daily_average_analytics_last_30_days(test_env):
    """Daily averages group by UTC date, sort ascending, and exclude records older than 30 days."""
    client, SessionLocal = test_env
    now_utc = datetime.now(timezone.utc).replace(tzinfo=None, microsecond=0)
    today_midnight = datetime.combine(now_utc.date(), datetime.min.time())

    day_old_excluded = today_midnight - timedelta(days=35) + timedelta(hours=12)
    day_5_ago = today_midnight - timedelta(days=5)
    day_2_ago = today_midnight - timedelta(days=2)

    with SessionLocal() as db:
        db.add_all(
            [
                SymptomRecord(patient_id="P400", description="Old record", severity=10, timestamp=day_old_excluded),
                SymptomRecord(patient_id="P400", description="Day -5 morning", severity=4, timestamp=day_5_ago + timedelta(hours=8)),
                SymptomRecord(patient_id="P400", description="Day -5 evening", severity=8, timestamp=day_5_ago + timedelta(hours=20)),
                SymptomRecord(patient_id="P400", description="Day -2 single", severity=3, timestamp=day_2_ago + timedelta(hours=14)),
            ]
        )
        db.commit()

    res = client.get("/analytics/daily-average/P400")
    assert res.status_code == 200
    points = res.json()

    assert len(points) == 2
    assert points[0] == {
        "date": day_5_ago.strftime("%Y-%m-%d"),
        "average_severity": 6.0,
        "record_count": 2,
    }
    assert points[1] == {
        "date": day_2_ago.strftime("%Y-%m-%d"),
        "average_severity": 3.0,
        "record_count": 1,
    }


def test_seed_initial_data_is_idempotent(test_env):
    """Seeding creates >= 5 distinct records for P001 and does not duplicate on repeated runs."""
    _, SessionLocal = test_env
    with SessionLocal() as db:
        seed_initial_data(db)
        first_count = db.query(SymptomRecord).filter(SymptomRecord.patient_id == "P001").count()
        seed_initial_data(db)
        second_count = db.query(SymptomRecord).filter(SymptomRecord.patient_id == "P001").count()
        timestamps = [
            row.timestamp
            for row in db.query(SymptomRecord).filter(SymptomRecord.patient_id == "P001").all()
        ]

    assert first_count >= 5
    assert second_count == first_count
    assert len(set(timestamps)) == first_count


def test_frontend_dashboard_served(test_env):
    """Root path serves the HealthTrack dashboard HTML."""
    client, _ = test_env
    res = client.get("/")
    assert res.status_code == 200
    assert "HealthTrack" in res.text


def test_future_timestamp_gets_plus_one_microsecond(test_env):
    """New POST for a patient with a future timestamp receives future + 1 microsecond."""
    client, SessionLocal = test_env
    future_ts = datetime.now(timezone.utc).replace(tzinfo=None, microsecond=0) + timedelta(hours=1)

    with SessionLocal() as db:
        db.add(
            SymptomRecord(
                patient_id="P_FUTURE",
                description="Future baseline",
                severity=4,
                timestamp=future_ts,
            )
        )
        db.commit()

    res = client.post(
        "/symptoms",
        json={"patient_id": "P_FUTURE", "description": "Follow-up", "severity": 5},
    )
    assert res.status_code == 201
    returned_ts = datetime.fromisoformat(res.json()["timestamp"]).replace(tzinfo=None)
    assert returned_ts == future_ts + timedelta(microseconds=1)


def test_collision_retry_recovers_on_integrity_error(test_env, monkeypatch):
    """Consecutive POSTs recover from timestamp collisions via the retry loop."""
    client, _ = test_env
    base_ts = datetime.now(timezone.utc).replace(tzinfo=None, microsecond=0)
    ts_iter = iter([base_ts, base_ts, base_ts, base_ts + timedelta(microseconds=1)])
    monkeypatch.setattr("backend.main.generate_unique_utc_timestamp", lambda _db, _pid: next(ts_iter))

    r1 = client.post("/symptoms", json={"patient_id": "P_RETRY", "description": "First", "severity": 3})
    r2 = client.post("/symptoms", json={"patient_id": "P_RETRY", "description": "Second", "severity": 6})

    assert r1.status_code == 201
    assert r2.status_code == 201
    assert r1.json()["timestamp"] != r2.json()["timestamp"]


def test_per_patient_timestamp_uniqueness_constraint(test_env):
    """Different patients may share a timestamp, but the same patient cannot."""
    _, SessionLocal = test_env
    shared_ts = datetime.now(timezone.utc).replace(tzinfo=None, microsecond=0)

    with SessionLocal() as db:
        db.add_all(
            [
                SymptomRecord(patient_id="P_UNIQ_A", description="A1", severity=3, timestamp=shared_ts),
                SymptomRecord(patient_id="P_UNIQ_B", description="B1", severity=5, timestamp=shared_ts),
            ]
        )
        db.commit()

        db.add(SymptomRecord(patient_id="P_UNIQ_A", description="A2", severity=7, timestamp=shared_ts))
        with pytest.raises(IntegrityError):
            db.commit()
        db.rollback()


def test_cross_patient_timestamp_isolation(test_env):
    """A future timestamp on patient A must not shift patient B's generated timestamp."""
    client, SessionLocal = test_env
    now_before = datetime.now(timezone.utc).replace(tzinfo=None)
    future_ts = now_before.replace(microsecond=0) + timedelta(hours=1)

    with SessionLocal() as db:
        db.add(
            SymptomRecord(
                patient_id="P_ISO_A",
                description="Future entry",
                severity=4,
                timestamp=future_ts,
            )
        )
        db.commit()

    res = client.post(
        "/symptoms",
        json={"patient_id": "P_ISO_B", "description": "Current entry", "severity": 6},
    )
    assert res.status_code == 201
    returned_ts = datetime.fromisoformat(res.json()["timestamp"]).replace(tzinfo=None)
    assert abs((returned_ts - now_before).total_seconds()) < 15
    assert returned_ts < future_ts - timedelta(minutes=30)


def test_analytics_isolation_and_window_edges(test_env):
    """Analytics includes today-29 00:00 UTC, excludes today-30 23:59:59, and isolates patients."""
    client, SessionLocal = test_env
    today_utc = datetime.now(timezone.utc).date()
    included_ts = datetime.combine(today_utc - timedelta(days=29), time.min)
    excluded_ts = datetime.combine(today_utc - timedelta(days=30), time(23, 59, 59))
    other_patient_ts = datetime.combine(today_utc - timedelta(days=1), time(12, 0, 0))

    with SessionLocal() as db:
        db.add_all(
            [
                SymptomRecord(patient_id="P_EDGE_X", description="Included edge", severity=7, timestamp=included_ts),
                SymptomRecord(patient_id="P_EDGE_X", description="Excluded edge", severity=9, timestamp=excluded_ts),
                SymptomRecord(patient_id="P_EDGE_Y", description="Other patient", severity=2, timestamp=other_patient_ts),
            ]
        )
        db.commit()

    res = client.get("/analytics/daily-average/P_EDGE_X")
    assert res.status_code == 200
    assert res.json() == [
        {
            "date": (today_utc - timedelta(days=29)).strftime("%Y-%m-%d"),
            "average_severity": 7.0,
            "record_count": 1,
        }
    ]


def test_patient_id_over_64_chars_rejected_on_get(test_env):
    """GET endpoints reject patient_id values longer than 64 characters with HTTP 422."""
    client, _ = test_env
    long_id = "P" * 65

    assert client.get(f"/symptoms/{long_id}").status_code == 422
    assert client.get(f"/analytics/daily-average/{long_id}").status_code == 422
