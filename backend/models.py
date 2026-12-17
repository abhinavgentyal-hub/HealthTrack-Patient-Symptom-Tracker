"""SQLAlchemy ORM models for HealthTrack."""

from __future__ import annotations

from sqlalchemy import CheckConstraint, Column, DateTime, Integer, String, Text, UniqueConstraint

from backend.database import Base


class SymptomRecord(Base):
    """Persistent patient symptom entry with server-generated unique UTC timestamp."""

    __tablename__ = "symptoms"
    __table_args__ = (
        CheckConstraint("severity >= 1 AND severity <= 10", name="ck_symptom_severity_range"),
        UniqueConstraint("patient_id", "timestamp", name="uq_symptom_patient_timestamp"),
    )

    id = Column(Integer, primary_key=True, index=True, autoincrement=True)
    patient_id = Column(String(64), nullable=False, index=True)
    description = Column(Text, nullable=False)
    severity = Column(Integer, nullable=False)
    timestamp = Column(DateTime, nullable=False, index=True)
