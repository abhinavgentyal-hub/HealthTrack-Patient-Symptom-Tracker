"""Pydantic request and response schemas for HealthTrack."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

from pydantic import BaseModel, ConfigDict, field_serializer, field_validator


class SymptomCreate(BaseModel):
    """Validated payload for creating a new symptom record."""

    patient_id: str
    description: str
    severity: int

    @field_validator("patient_id", mode="before")
    @classmethod
    def validate_patient_id(cls, value: Any) -> str:
        """Ensure patient_id is a non-empty, non-whitespace string within length bounds."""
        if not isinstance(value, str):
            raise ValueError("patient_id must be a string.")
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("patient_id must not be empty or whitespace-only.")
        if len(cleaned) > 64:
            raise ValueError("patient_id must be at most 64 characters.")
        return cleaned

    @field_validator("description", mode="before")
    @classmethod
    def validate_description(cls, value: Any) -> str:
        """Ensure description is a non-empty, non-whitespace string within length bounds."""
        if not isinstance(value, str):
            raise ValueError("description must be a string.")
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("description must not be empty or whitespace-only.")
        if len(cleaned) > 1000:
            raise ValueError("description must be at most 1000 characters.")
        return cleaned

    @field_validator("severity", mode="before")
    @classmethod
    def validate_severity(cls, value: Any) -> int:
        """Ensure severity is an integer from 1 to 10, rejecting booleans and other types."""
        if isinstance(value, bool) or not isinstance(value, int):
            raise ValueError("severity must be an integer between 1 and 10.")
        if value < 1 or value > 10:
            raise ValueError("severity must be between 1 and 10.")
        return value


class SymptomResponse(BaseModel):
    """Serialized symptom record returned by the API."""

    model_config = ConfigDict(from_attributes=True)

    id: int
    patient_id: str
    description: str
    severity: int
    timestamp: datetime

    @field_serializer("timestamp")
    def serialize_timestamp(self, value: datetime) -> str:
        """Format UTC timestamps consistently in ISO-8601 with trailing Z."""
        utc_dt = (
            value.replace(tzinfo=timezone.utc)
            if value.tzinfo is None
            else value.astimezone(timezone.utc)
        )
        return utc_dt.isoformat().replace("+00:00", "Z")


class DailyAveragePoint(BaseModel):
    """Daily average severity aggregate for a single UTC calendar date."""

    date: str
    average_severity: float
    record_count: int
