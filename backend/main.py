"""FastAPI application entry point, routes, and startup seeding for HealthTrack."""

from __future__ import annotations

from contextlib import asynccontextmanager
from datetime import datetime, time, timedelta, timezone
from pathlib import Path

from fastapi import Depends, FastAPI, HTTPException, status
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from sqlalchemy import func
from sqlalchemy.exc import IntegrityError, OperationalError
from sqlalchemy.orm import Session

from backend.database import Base, SessionLocal, engine, get_db
from backend.models import SymptomRecord
from backend.schemas import DailyAveragePoint, SymptomCreate, SymptomResponse

FRONTEND_DIR = Path(__file__).resolve().parent.parent / "frontend"


def _normalize_patient_id(patient_id: str) -> str:
    """Validate and strip path parameter patient_id."""
    cleaned = patient_id.strip()
    if not cleaned:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="patient_id must not be empty or whitespace-only.",
        )
    if len(cleaned) > 64:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="patient_id must be at most 64 characters.",
        )
    return cleaned


def generate_unique_utc_timestamp(db: Session, patient_id: str) -> datetime:
    """Generate a naive UTC datetime strictly newer than any stored timestamp for patient_id."""
    now_utc = datetime.now(timezone.utc).replace(tzinfo=None)
    latest = (
        db.query(func.max(SymptomRecord.timestamp))
        .filter(SymptomRecord.patient_id == patient_id)
        .scalar()
    )
    if latest is not None:
        if latest.tzinfo is not None:
            latest = latest.astimezone(timezone.utc).replace(tzinfo=None)
        if now_utc <= latest:
            now_utc = latest + timedelta(microseconds=1)
    return now_utc


def seed_initial_data(db: Session) -> None:
    """Seed sample symptom records for patient P001 if none exist yet."""
    existing = (
        db.query(SymptomRecord.id)
        .filter(SymptomRecord.patient_id == "P001")
        .first()
    )
    if existing is not None:
        return

    now_utc = datetime.now(timezone.utc).replace(tzinfo=None, microsecond=0)
    today_midnight = datetime.combine(now_utc.date(), time.min)

    # Six records across five distinct UTC dates (two on day -4 to demonstrate daily averaging).
    samples = [
        (today_midnight - timedelta(days=10) + timedelta(hours=9), "Morning tension headache and mild neck stiffness", 4),
        (today_midnight - timedelta(days=7) + timedelta(hours=14), "Fatigue and persistent low-grade fever", 6),
        (today_midnight - timedelta(days=4) + timedelta(hours=8, minutes=30), "Sharp migraine with light sensitivity", 8),
        (today_midnight - timedelta(days=4) + timedelta(hours=19, minutes=15), "Headache easing after rest and hydration", 4),
        (today_midnight - timedelta(days=2) + timedelta(hours=11), "Mild sinus pressure during morning walk", 3),
        (today_midnight - timedelta(days=1) + timedelta(hours=16), "Dull temple ache after screen work", 5),
    ]

    for ts, description, severity in samples:
        db.add(
            SymptomRecord(
                patient_id="P001",
                description=description,
                severity=severity,
                timestamp=ts,
            )
        )
    db.commit()


@asynccontextmanager
async def lifespan(_: FastAPI):
    """Initialize database schema and idempotently seed sample data on startup."""
    Base.metadata.create_all(bind=engine)
    with SessionLocal() as db:
        seed_initial_data(db)
    yield


app = FastAPI(
    title="HealthTrack API",
    description="Patient symptom tracking and 30-day UTC daily severity analytics API.",
    version="1.0.0",
    lifespan=lifespan,
)


@app.get("/health", tags=["System"])
def health_check() -> dict[str, str]:
    """Simple liveness endpoint."""
    return {"status": "ok"}


@app.post(
    "/symptoms",
    response_model=SymptomResponse,
    status_code=status.HTTP_201_CREATED,
    tags=["Symptoms"],
)
def create_symptom(
    payload: SymptomCreate,
    db: Session = Depends(get_db),
) -> SymptomRecord:
    """Create and persist a patient symptom record with a unique server UTC timestamp."""
    for _ in range(5):
        record = SymptomRecord(
            patient_id=payload.patient_id,
            description=payload.description,
            severity=payload.severity,
            timestamp=generate_unique_utc_timestamp(db, payload.patient_id),
        )
        db.add(record)
        try:
            db.commit()
            db.refresh(record)
            return record
        except IntegrityError:
            db.rollback()
        except OperationalError:
            db.rollback()
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="Database is temporarily unavailable. Please retry.",
            )
    raise HTTPException(
        status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
        detail="Could not generate a unique timestamp for the symptom record.",
    )


@app.get(
    "/symptoms/{patient_id}",
    response_model=list[SymptomResponse],
    tags=["Symptoms"],
)
def get_patient_symptoms(
    patient_id: str,
    db: Session = Depends(get_db),
) -> list[SymptomRecord]:
    """Return all symptom records for a patient ordered by ascending UTC timestamp."""
    clean_patient_id = _normalize_patient_id(patient_id)
    return (
        db.query(SymptomRecord)
        .filter(SymptomRecord.patient_id == clean_patient_id)
        .order_by(SymptomRecord.timestamp.asc())
        .all()
    )


@app.get(
    "/analytics/daily-average/{patient_id}",
    response_model=list[DailyAveragePoint],
    tags=["Analytics"],
)
def get_daily_average_severity(
    patient_id: str,
    db: Session = Depends(get_db),
) -> list[DailyAveragePoint]:
    """Return daily average severity over the last 30 UTC days, grouped and sorted ascending."""
    clean_patient_id = _normalize_patient_id(patient_id)
    today_utc = datetime.now(timezone.utc).date()
    cutoff_utc = datetime.combine(today_utc - timedelta(days=29), time.min)

    date_expr = func.date(SymptomRecord.timestamp)
    rows = (
        db.query(
            date_expr.label("utc_date"),
            func.avg(SymptomRecord.severity).label("avg_severity"),
            func.count(SymptomRecord.id).label("record_count"),
        )
        .filter(
            SymptomRecord.patient_id == clean_patient_id,
            SymptomRecord.timestamp >= cutoff_utc,
        )
        .group_by(date_expr)
        .order_by(date_expr.asc())
        .all()
    )

    return [
        DailyAveragePoint(
            date=str(row.utc_date),
            average_severity=round(float(row.avg_severity), 2),
            record_count=int(row.record_count),
        )
        for row in rows
    ]


if FRONTEND_DIR.exists():
    app.mount("/static", StaticFiles(directory=str(FRONTEND_DIR)), name="static")


@app.get("/", include_in_schema=False)
def serve_dashboard() -> FileResponse:
    """Serve the single-page HealthTrack frontend dashboard."""
    index_path = FRONTEND_DIR / "index.html"
    if not index_path.exists():
        raise HTTPException(status_code=404, detail="Frontend dashboard not found.")
    return FileResponse(index_path)
