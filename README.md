# HealthTrack

HealthTrack is a full-stack patient symptom tracking and 30-day UTC severity analytics web application built with FastAPI, SQLite, SQLAlchemy, Pydantic, vanilla HTML/CSS/JavaScript, and Chart.js.

---

## 1. Overview & Problem Statement

Patients managing recurring or evolving symptoms often struggle to recall symptom timing, intensity, and progression between clinical visits, while healthcare providers need concise chronological logs and trend summaries rather than scattered notes.

HealthTrack provides a lightweight, self-hosted web interface where patients can:
- Record symptom entries with validated descriptions and `1–10` severity scores.
- Inspect their chronological symptom history (oldest entries first, newest entries at the bottom).
- Review daily average severity trends across the last 30 UTC days to support clear discussions with clinicians.

---

## 2. Key Features

- **Validated Symptom Logging (`POST /symptoms`)**: Rejects empty/whitespace-only patient IDs and descriptions, enforces `1–10` strict integer severity (rejecting booleans, floats, strings, and out-of-range numbers), and assigns unique server-generated UTC timestamps scoped per patient.
- **Patient-Isolated Chronological History (`GET /symptoms/{patient_id}`)**: Returns only the requested patient's records sorted ascending by UTC timestamp.
- **30-Day UTC Daily Average Analytics (`GET /analytics/daily-average/{patient_id}`)**: Aggregates daily mean severity and record counts per UTC calendar date over the last 30 days (`today - 29 days` at `00:00:00 UTC` through today).
- **Idempotent Startup Seeding**: Automatically seeds 6 sample records for `P001` across 5 distinct UTC dates on startup without duplicating rows across restarts.
- **Healthcare SaaS Dashboard**: Responsive sidebar layout, patient selector (`P001`, `P002`, `P003`, or custom ID), 4 dynamic KPI summary cards, a full 30-day UTC Chart.js trend line chart (`spanGaps: true`), symptom entry form with a `1–10` slider, chronological history table, loading indicators, success/error toasts, inline validation alerts, and stale-request protection.

---

## 3. Technology Stack & Rationale

| Layer | Technology | Why It Was Selected |
| --- | --- | --- |
| Backend API | **FastAPI** | Fast development, automatic OpenAPI/Swagger UI (`/docs`), clean dependency injection (`Depends(get_db)`), and native Pydantic integration. |
| ASGI Server | **Uvicorn** | Lightweight, standard ASGI server supporting hot reload (`--reload`) during local development. |
| Database | **SQLite** | Zero-configuration persistent relational storage in a single local file (`healthtrack.db`), ideal for fast setup and isolated temporary test DBs. |
| ORM | **SQLAlchemy 2.x** | Parameterized queries, declarative table constraints (`CheckConstraint`, `UniqueConstraint`), and clean session lifecycle management. |
| Validation | **Pydantic v2** | Explicit request/response schemas and `mode="before"` strict validation to prevent silent coercion of booleans or strings into integers. |
| Frontend | **HTML5, CSS3, Vanilla JS** | Zero build step, fast load times, full control over accessibility, responsive CSS grid/sidebar layout, and direct `fetch` error handling. |
| Visualization | **Chart.js (v4.4.7 CDN)** | Clean, responsive line charts with custom tooltips, gap bridging (`spanGaps: true`), and readable X-axis date auto-skipping. |
| Testing | **Pytest + FastAPI `TestClient` (`httpx`)** | Concise fixture-based testing with per-test temporary SQLite databases (`tmp_path`) that leave local data untouched. |

---

## 4. Project Folder Structure

```text
HealthTrack/
├── backend/
│   ├── database.py      # SQLAlchemy engine, SessionLocal, Base, and get_db dependency
│   ├── main.py          # FastAPI app, lifespan seeding, API routes, and static serving
│   ├── models.py        # SymptomRecord ORM model and database constraints
│   └── schemas.py       # Pydantic v2 input validation and UTC response serialization
├── frontend/
│   ├── index.html       # Responsive dashboard markup, sidebar, KPIs, chart, form, table
│   ├── script.js        # API integration, race guard, Chart.js 30-day axis, UI feedback
│   └── style.css        # White/blue/teal healthcare SaaS styling and mobile drawer rules
├── tests/
│   └── test_api.py      # 25 automated API, validation, constraint, and analytics tests
├── .gitignore
├── README.md
└── requirements.txt
```

---

## 5. System Architecture & Data Flow

1. **Static Serving**: FastAPI mounts `frontend/` at `/static` and serves `frontend/index.html` at `GET /`.
2. **Startup Lifecycle**: On startup (`lifespan`), SQLAlchemy runs `Base.metadata.create_all(bind=engine)` and calls `seed_initial_data(db)` to insert 6 sample entries for `P001` only if `P001` has zero existing records.
3. **Logging Flow (`POST /symptoms`)**:
   - Browser submits `{ patient_id, description, severity }`.
   - `SymptomCreate` trims and validates string lengths and ensures `severity` is a non-boolean integer in `1..10`.
   - `generate_unique_utc_timestamp(db, patient_id)` queries `MAX(timestamp)` for that `patient_id` and bumps by `1 µs` if `now_utc <= latest`, inside a `5`-attempt `IntegrityError` retry loop (and returns `503` on `OperationalError`).
   - Saved record is returned with `201 Created` and an ISO-8601 UTC `Z` timestamp.
4. **Dashboard Read Flow**:
   - `loadPatientDashboard` increments a monotonic sequence token (`state.loadSeq`) and issues parallel `GET /symptoms/{patient_id}` and `GET /analytics/daily-average/{patient_id}` requests.
   - Out-of-order responses whose `seq !== state.loadSeq` are discarded to prevent stale patient data from overwriting newer selections.
   - All-time KPIs and the chronological table render from `/symptoms/{patient_id}`; the Chart.js trend chart maps `/analytics/daily-average/{patient_id}` onto a continuous 30-day UTC calendar axis (`today - 29` to `today`).

---

## 6. Database Schema

Table: `symptoms` (`backend/models.py`)

| Column | Type | Constraints / Indexes | Description |
| --- | --- | --- | --- |
| `id` | `INTEGER` | Primary Key, `autoincrement`, indexed | Unique sequential log identifier |
| `patient_id` | `VARCHAR(64)` | `NOT NULL`, indexed | Patient identifier (trimmed, 1–64 chars) |
| `description` | `TEXT` | `NOT NULL` | Patient-reported symptom description (trimmed, 1–1000 chars) |
| `severity` | `INTEGER` | `NOT NULL`, `CHECK (severity >= 1 AND severity <= 10)` | Symptom intensity score from `1` (mild) to `10` (severe) |
| `timestamp` | `DATETIME` | `NOT NULL`, indexed | Server-generated naive UTC timestamp |

**Table Constraints**:
- `ck_symptom_severity_range`: `CHECK (severity >= 1 AND severity <= 10)`
- `uq_symptom_patient_timestamp`: `UNIQUE (patient_id, timestamp)` — guarantees timestamp uniqueness per patient without coupling unrelated patients.

---

## 7. API Endpoints

Interactive Swagger UI is available at `http://127.0.0.1:8000/docs`.

### `POST /symptoms`
Create a symptom entry.

- **Request**:
  ```json
  {
    "patient_id": "P001",
    "description": "Sharp migraine with light sensitivity",
    "severity": 8
  }
  ```
- **Success Response (`201 Created`)**:
  ```json
  {
    "id": 7,
    "patient_id": "P001",
    "description": "Sharp migraine with light sensitivity",
    "severity": 8,
    "timestamp": "2026-12-18T00:25:00.123456Z"
  }
  ```
- **Validation Error (`422 Unprocessable Content`)**: Returned for empty/whitespace `patient_id` or `description`, `patient_id` > 64 chars, `description` > 1000 chars, or non-integer / boolean / out-of-range `severity`.

### `GET /symptoms/{patient_id}`
Retrieve all symptom logs for `patient_id`, sorted ascending by `timestamp` (oldest first, newest last).

- **Response (`200 OK`)**: JSON array of `SymptomResponse` objects (`[]` when no records exist).
- **Error (`422`)**: Returned if `patient_id` is whitespace-only or exceeds 64 characters.

### `GET /analytics/daily-average/{patient_id}`
Retrieve daily average severity for `patient_id` over the last 30 UTC calendar days, grouped by UTC date (`YYYY-MM-DD`) and sorted ascending.

- **Response (`200 OK`)**:
  ```json
  [
    {
      "date": "2026-12-13",
      "average_severity": 6.0,
      "record_count": 2
    }
  ]
  ```

### `GET /health`
- **Response (`200 OK`)**: `{"status": "ok"}`

---

## 8. Setup, Installation & Running on Windows

### Prerequisites
- Python 3.10+ (verified on Python 3.14.4)

### Virtual Environment & Dependency Installation
Open a terminal in the project root (`HealthTrack/`):

1. Create a virtual environment:
   ```cmd
   python -m venv venv
   ```
2. Activate the virtual environment:
   - **Command Prompt (`cmd.exe`)**:
     ```cmd
     venv\Scripts\activate.bat
     ```
   - **PowerShell** (if `Activate.ps1` is blocked by execution policy, invoke executables inside `venv\Scripts\` directly as shown below):
     ```powershell
     .\venv\Scripts\Activate.ps1
     ```
3. Install dependencies:
   ```cmd
   pip install -r requirements.txt
   ```
   *(Or in PowerShell without activation: `.\venv\Scripts\python.exe -m pip install -r requirements.txt`)*

### Start the Application
From the project root:
- **With activated `venv` (`cmd.exe`)**:
  ```cmd
  uvicorn backend.main:app --reload
  ```
- **Without script activation (PowerShell)**:
  ```powershell
  .\venv\Scripts\uvicorn.exe backend.main:app --reload
  ```
- **Via Python module mode**:
  ```cmd
  python -m uvicorn backend.main:app --reload
  ```

Open `http://127.0.0.1:8000/` for the dashboard and `http://127.0.0.1:8000/docs` for Swagger API docs.

---

## 9. Sample Patient & Demonstration Instructions

- **`P001` (Pre-seeded on startup)**: Automatically receives 6 sample records spanning 5 distinct UTC dates (including two entries on day `-4` with severities `8` and `4`, producing a `6.0` daily average).
- **`P002` / `P003` / Custom IDs**: Start empty so you can demonstrate empty states (table message + empty chart overlay), log new entries via the slider form, observe chronological insertion at the bottom of the table, and watch the 30-day trend chart and KPI cards update live.
- **Note on recreating the SQLite schema**: `Base.metadata.create_all` does not alter existing tables. If upgrading from an older `healthtrack.db`, stop the server, delete `healthtrack.db`, and restart so SQLite creates the current `uq_symptom_patient_timestamp` schema.

---

## 10. Automated Testing

Run the test suite from the project root:
```powershell
.\venv\Scripts\python.exe -m pytest -v
```
*(Or `python -m pytest -v` / `pytest -v` in an activated environment.)*

The suite in `tests/test_api.py` contains **25 test cases** using an isolated temporary SQLite database per test (`tmp_path`) via `app.dependency_overrides[get_db]`, covering:
- Valid `POST /symptoms` submission, whitespace trimming, and UTC `Z` formatting
- Rejection of empty/whitespace-only `patient_id` and `description` (`422`)
- Rejection of invalid `severity` values (`0`, `11`, `-3`, `True`, `False`, `"5"`, `5.5`, `None`) (`422`)
- Rejection of `patient_id` longer than 64 characters on `GET` routes (`422`)
- Patient data isolation on `GET /symptoms/{patient_id}` and `/analytics/daily-average/{patient_id}`
- Ascending timestamp sorting, rapid-insert uniqueness, `future + 1 µs` timestamp bumping, and cross-patient timestamp isolation
- Composite `UNIQUE(patient_id, timestamp)` constraint (different patients can share a timestamp; same patient raises `IntegrityError`)
- `IntegrityError` collision retry recovery via monkeypatched timestamp generator
- 30-day UTC boundary edges (`today - 29` at `00:00:00` included vs `today - 30` at `23:59:59` excluded)
- Empty history responses (`200 OK` with `[]`), idempotent `P001` seeding, and `/` HTML serving

---

## 11. Input Validation & Error Handling

- **Backend**: Pydantic v2 validators normalize and validate `patient_id`, `description`, and strict integer `severity` before database writes. Path parameters pass through `_normalize_patient_id` (`422` on blank or `> 64` chars). Database `IntegrityError` retries up to 5 times; `OperationalError` rolls back and returns `503 Service Unavailable`.
- **Frontend**: Client-side checks catch blank fields or out-of-range severity before network calls and render inline validation alerts (`#form-inline-error`). HTTP `4xx`/`5xx` API responses and `fetch` network failures (`TypeError`) trigger user-friendly error banners and error toasts, and reset stale KPI/chart views rather than showing outdated patient data.

---

## 12. Design Decisions & Limitations

- **Per-Patient Unique UTC Timestamps**: Scoped uniqueness via `UNIQUE(patient_id, timestamp)` (`uq_symptom_patient_timestamp`) and filtered `MAX(timestamp)` queries by `patient_id` because the requirement specifies unique timestamps for a single patient's logs and a global unique constraint would couple unrelated patients. `create_symptom` retries collisions up to 5 times and converts `OperationalError` to HTTP `503`.
- **All-Time KPIs vs. 30-Day Chart**: Summary cards (`Total Logs`, `Average Severity`) explicitly label themselves as `all time` so users do not confuse lifetime summary metrics with the 30-day UTC trend chart.
- **Full 30-Day Chart Axis**: The Chart.js trend line plots all 30 UTC days (`today - 29` through `today`) with `spanGaps: true` and `autoSkip: true` (`maxTicksLimit: 10`), making sparse vs. dense logging periods visually honest.
- **Client-Side Keyword Heuristic for "Most Frequent Symptom"**: Computed in `frontend/script.js` from exact description counts first and non-stopword recurring words second (no backend NLP/ML dependency).
- **Intentional Limitations**: No user authentication, role-based access control, external EHR/FHIR integrations, or database migration tool (Alembic), per assessment scope. Chart.js loads from jsDelivr CDN (if offline, the frontend displays a graceful fallback notice while table and KPIs still function).

---

## 13. Future Improvements

- Add Alembic migrations for zero-downtime schema evolution.
- Add pagination and date-range filtering to `GET /symptoms/{patient_id}` for patients with long histories.
- Bundle Chart.js locally under `frontend/` for full offline operation.
- Add export options (CSV/PDF clinician summary report) and optional authentication.

---

## 14. AI Usage

- **Tools Used**: ChatGPT and Google Antigravity were used for AI-assisted coding, file generation, and debugging.
- **Parts Touched**: Backend scaffolding (`backend/`), SQLAlchemy/Pydantic schemas and constraints, the responsive HTML/CSS/JS + Chart.js dashboard (`frontend/`), the `pytest` suite (`tests/test_api.py`), and `README.md`.
- **Verification & Changes Made**:
  - All generated code was reviewed line by line and tested locally against Python `3.14.4`.
  - Executed the `25`-test `pytest` suite against isolated temporary SQLite databases (`python -m pytest -v`) and ran mutation checks (temporarily removing the `now_utc <= latest` bump, analytics `patient_id` filter, and `MAX(timestamp)` `patient_id` filter) to verify the tests catch regressions.
  - Performed live `uvicorn` server checks (`/`, `/docs`, `/symptoms`, `/analytics/daily-average`, persistence across restarts) and headless Chrome UI checks, fixing an inline SVG favicon `404`, stale KPI/chart/banner state on errors, mobile `min-width: 0` grid overflow, stale-response race protection (`state.loadSeq`), and continuous 30-day UTC chart rendering.
