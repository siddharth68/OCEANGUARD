# Ocean Guard

**AI-Assisted Marine Oil-Spill Detection & Maritime Investigation Platform**

Ocean Guard detects potential oil slicks in Sentinel-1 SAR satellite imagery, models backward and forward drift using real cached wind and ocean-current fields, reconstructs nearby AIS vessel traffic around the estimated origin window, ranks vessels by investigative relevance with transparent contributing factors, and generates exportable investigation reports.

Everything runs locally and offline on a standard laptop—no Docker, no cloud service, no login at runtime, and no GPU required.

```text
IoU_oil 0.8891 on Zenodo validation tiles  ·  Offline-first FastAPI + Leaflet  ·  Full CPU run in ~25–45 s
```

---

## Interface overview

Ocean Guard uses a clean, light-first environmental monitoring workspace organized around a deep-navy sidebar and five purpose-built views backed by one shared interactive Leaflet map engine.

### 1. Overview
Immediate situational picture for the selected scene: monitoring area, observation date, detection status, estimated spill area, environmental forcing, relevant AIS vessels, geographic overview map, concise analysis summary, evidence counts, and recent saved runs.

![Overview](docs/screenshots/overview.png)

### 2. Satellite Analysis
Sentinel-1 SAR imagery is the centerpiece, with three comparison modes (**Split compare** curtain slider, **Side by side**, and **Map overlay**), mask opacity control, optional Sentinel-2 optical context layer (labeled with acquisition offset), detection metadata, validation metrics, and an interactive polygon table.

![Satellite Analysis](docs/screenshots/satellite-analysis.png)

### 3. Spill Movement
Scientific map-first drift visualization clearly distinguishing the **estimated origin zone**, **historical backtrack (hindcast)**, and **forecast trajectory**, paired with wind/current forcing details, ordered drift milestones, shoreline overlap status, and the `hindcast_hourly` ensemble spread chart.

![Spill Movement](docs/screenshots/spill-movement.png)

### 4. Vessel Investigation
Impartial maritime investigation workspace displaying AIS vessel tracks (with dashed red segments for non-reporting gaps), a synchronized playback time scrubber, searchable candidate vessels table, and a detail inspector showing speed, heading, closest approach, contributing factor breakdown, and observed indicators.

![Vessel Investigation](docs/screenshots/vessel-investigation.png)

### 5. Reports
Report management workspace for generating, previewing, and exporting each run as an **Oil Spill Investigation Report** (HTML or PDF via `reportlab`), **GeoJSON**, or **Job JSON**, alongside a consistent saved-runs table showing the detector used (`U-Net` / `dB baseline`).

![Reports](docs/screenshots/reports.png)

Reference details (runtime status, system configuration, scene provenance, scoring weights, run notes & limitations, and pipeline execution timing trace) live in the slide-over **Method & Data** drawer at the bottom of the sidebar.

---

## Capabilities

| Stage | What Ocean Guard does | Primary module |
| --- | --- | --- |
| **Detection** | `UnetPlusPlus` (`timm-efficientnet-b0`) tiled segmentation over 512 px tiles with cosine-tapered stitching; automatic fallback to a `-22 dB` dark-patch baseline when no checkpoint/PyTorch runtime is available | `app/ml/infer.py`, `app/ml/fallback.py` |
| **Clean-scene handling** | Measures scene backscatter contrast span and reports uniform water honestly instead of forcing polygons | `app/ml/infer.py` |
| **Characterization** | Local azimuthal equidistant projection to compute area, perimeter, length, width, orientation, compactness, contrast, confidence, and centroid | `app/geo/geometry.py`, `app/geo/crs.py` |
| **Optical context** | Optional Sentinel-2 L2A corroboration chip overlay with acquisition time-offset caveat (context only, never used for detection) | `app/eo/corroborate.py` |
| **Drift modeling** | RK2 Lagrangian ensemble (50 particles) backward (hindcast) and forward (forecast) through cached metocean cubes, producing origin zones, cones, and coastline overlap flags | `app/drift/advection.py`, `app/drift/cone.py`, `app/drift/fields.py`, `app/drift/land.py` |
| **AIS reconstruction** | MarineCadastre-schema SQLite ingestion, 1-minute resampling, gap detection, and dead-reckoning flagging | `app/ais/ingest.py`, `app/ais/interpolate.py` |
| **Vessel investigation** | Spatio-temporal filtering around the origin zone and weighted scoring across proximity, timing, trajectory, vessel type, and behaviour with track-confidence adjustment | `app/ais/filter.py`, `app/ais/score.py` |
| **Reporting** | Persisted JSON job documents powering HTML/PDF **Oil Spill Investigation Reports**, GeoJSON layer export, and reproducible case links | `app/api/report.py`, `app/jobs/store.py` |

---

## Architecture

### Offline boundary

![Offline boundary](docs/architecture-offline-boundary.svg)

All network access lives strictly in preparation scripts under `scripts/`. The served application under `app/` reads local files from `data/` and `models/` only—verified automatically by `tests/test_offline_boundary.py` and `tests/test_pipeline_offline.py`.

### Pipeline flow

![Pipeline flow](docs/architecture-pipeline.svg)

```text
SAR chip (VV/VH GeoTIFF)
  -> DETECT    U-Net++ segmentation (or dB baseline fallback)
  -> CHAR      AEQD polygon geometry & radiometric attributes
  -> EO        Sentinel-2 optical context check (when cached)
  -> METOCEAN  cached wind & current cube for footprint/time
  -> HINDCAST  RK2 backward ensemble -> origin zone & time estimate
  -> FORECAST  RK2 forward ensemble -> dispersion cone & coast flag
  -> AGE       drift-time proxy from origin to radar pass
  -> AIS       SQLite query around origin, 1-min resampling, gap flags
  -> FILTER    spatio-temporal candidate funnel
  -> SCORE     weighted relevance score + track confidence adjustment
```

Every run writes a self-contained JSON document to `data/jobs/<job_id>.json`. Every metric, chart, map layer, and report is derived directly from that document.

---

## Tech stack

| Layer | Technology |
| --- | --- |
| Backend | Python 3.11+, FastAPI, uvicorn, pydantic v2 |
| ML / Segmentation | PyTorch, `segmentation-models-pytorch` (`UnetPlusPlus` + `timm-efficientnet-b0`) |
| Geospatial & Numerics | numpy, rasterio (with builtin TIFF fallback), pyproj (with spherical fallback), scipy, shapely |
| Data Storage | SQLite (AIS tracks), `.npz` (metocean cubes), GeoTIFF/PNG (SAR & optical chips), JSON (job history) |
| Frontend | Vanilla HTML, CSS, JavaScript, vendored Leaflet 1.9 (zero build step, zero runtime CDN) |
| Reports | Standard-library HTML always; optional PDF export via `reportlab` |

---

## Quick start

```powershell
git clone https://github.com/siddharth68/OCEANGUARD.git
cd OCEANGUARD
python -m venv .venv
.\.venv\Scripts\Activate.ps1     # Windows PowerShell
# source .venv/bin/activate      # Linux / macOS
python -m pip install -r requirements.txt
```

To enable live **U-Net++** inference and PDF report downloads inside `.venv`:

```powershell
python -m pip install torch segmentation-models-pytorch reportlab
```

Start the server using the virtual environment:

```powershell
.\.venv\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8010
```

Open **<http://127.0.0.1:8010>**. Saved runs load automatically per scene, and clicking **Run analysis** executes the full live pipeline with step-by-step progress polling.

### Optional: link directly to a saved run or view

```text
http://127.0.0.1:8010/#job=<job_id>&view=vessels
```

### Preparing demo data from scratch (requires internet once)

```powershell
python scripts/bootstrap_demo.py
python scripts/hf_sync.py pull-model
```

To cache real historical surface currents (when Copernicus Marine credentials are available in your environment):

```powershell
$env:COPERNICUSMARINE_SERVICE_USERNAME = "<username>"
$env:COPERNICUSMARINE_SERVICE_PASSWORD = "<password>"
python scripts/build_metocean_cache.py --all
```

---

## Indexed scenes

| Scene | Radar pass (UTC) | AIS source |
| --- | --- | --- |
| Gulf of Mexico, MC20 chronic discharge site | `2023-09-24 00:02` | Recorded (MarineCadastre NAIS) |
| Santa Barbara Channel natural seeps | `2023-08-29 01:59` | Recorded (MarineCadastre NAIS) |
| Arabian Sea, Mumbai offshore approaches | `2024-03-13 01:03` | Simulated over real geobox/window |
| Caspian Sea, Baku offshore field | `2023-10-14 02:44` | Simulated over real geobox/window |

`data/sar/scenes.json` records `ais_mode` for each scene, and the interface displays whether tracks are recorded or simulated on both the Overview band and the Vessel Investigation provenance badge.

---

## Model metrics

Measured on the held-out Zenodo validation tiles (40 epochs, best epoch 33):

| Metric | U-Net++ checkpoint | dB baseline |
| --- | ---: | ---: |
| IoU oil | **0.8891** | 0.0000 |
| IoU sea | 0.9822 | 0.8645 |
| mIoU | 0.9356 | 0.2882 |
| Pixel accuracy | 0.9844 | 0.8645 |
| Water called oil | 0.0106 | 0.0038 |

Checkpoints are gated on `water_false_oil <= 0.02` so a model cannot inflate oil IoU by over-predicting open water. An earlier oil-biased checkpoint is retained under `models/quarantine/` with its diagnostic README.

---

## Drift physics & vessel scoring

### Surface drift model

```text
V = U_current + 0.03 * U_wind10
```

- 50 particles seeded inside the detected oil polygon by rejection sampling.
- RK2 integration at 1-hour steps in a local AEQD frame (backward with negative `dt` for hindcast, forward for forecast).
- Optional 15° wind leeway deflection.
- **Origin zone**: first hindcast hour where the 90th-percentile ensemble spread radius exceeds 8 km (clamped to 6–48 h), buffered by 2 km.

### Vessel relevance scoring

```text
raw        = 0.30 * proximity + 0.20 * time + 0.25 * behaviour + 0.15 * type + 0.10 * trajectory
percent    = 100 * raw / sum(weights)
confidence = clamp(1 - 0.65 * dead_reckoned_fraction, 0.35, 1.0)
score      = percent * confidence
```

- Proximity decays from the estimated **origin centre**, not the polygon edge.
- Time scores closeness to the estimated origin timestamp.
- Track confidence prevents sparsely sampled / mostly dead-reckoned tracks from outranking well-observed vessels.
- Scores are absolute (never min-max normalized across a batch) and reflect **investigative relevance only—never legal proof of responsibility or discharge**.

---

## API endpoints

| Method | Path | Description |
| --- | --- | --- |
| `GET` | `/api/health` | Runtime status, detector loaded, store counts, warnings |
| `GET` | `/api/config` | Active configuration snapshot and scoring rules |
| `GET` | `/api/scenes` | Indexed Sentinel-1 scenes with footprint, timestamp, and AIS mode |
| `GET` | `/api/jobs` | Saved runs with `job_id`, `scene_id`, `created`, `detector`, polygon & vessel counts |
| `GET` | `/api/jobs/{id}` | Full persisted job JSON document |
| `GET` | `/api/jobs/{id}/progress` | Live step progress for an in-flight `/api/run` |
| `GET` | `/api/jobs/{id}/geojson` | Combined GeoJSON `FeatureCollection` for GIS tools |
| `POST` | `/api/run` | Execute full pipeline on a registered scene |
| `POST` | `/api/detect` | Run detection on a registered scene |
| `POST` | `/api/detect/upload` | Run detection on an uploaded georeferenced GeoTIFF |
| `POST` | `/api/drift` | Run hindcast and forecast drift |
| `POST` | `/api/attribute` | Filter, score, and rank AIS vessels |
| `POST` | `/api/demo/inject` | Probe drift and AIS at a clicked coordinate (skips detection) |
| `GET` | `/api/report/{id}` | **Oil Spill Investigation Report** (HTML) |
| `GET` | `/api/report/{id}/pdf` | **Oil Spill Investigation Report** (PDF, requires `reportlab`) |
| `GET` | `/api/ais/track/{mmsi}` | Reconstructed track for a single vessel |
| `GET` | `/api/ais/window` | Vessel positions within a bounding box and time window |

---

## Project structure

```text
app/
  main.py            FastAPI app, static mount, content-addressed cache busting
  config.py          Frozen constants (env-var overridable)
  schemas.py         Pydantic v2 API schemas
  pipeline.py        End-to-end orchestration
  scenes.py          Scene registry and AIS-mode selection
  api/               health, detect, drift, ais, pipeline, report routes
  ml/                U-Net++ inference, baseline fallback, dataset & training
  geo/               GeoTIFF reader, AEQD CRS helpers, polygon geometry
  drift/             Metocean cubes, RK2 advection, cones, coastline mask
  eo/                Sentinel-2 corroboration helper
  ais/               SQLite ingest, resampling, gap detection, filtering, scoring
  jobs/              Atomic job persistence, live progress, retention pruning
  static/            index.html, style.css, app.js, vendored Leaflet 1.9
docs/
  screenshots/       Current Ocean Guard UI screenshots
  ARCHITECTURE.md    Architecture diagrams and notes
  COMPLIANCE.md      Detailed verification notes
models/              Trained U-Net++ checkpoint & quarantined v1 comparison
scripts/             Offline data preparation scripts (all network access lives here)
tests/               Automated DOM, scoring, advection, geo, and offline-boundary tests
```

---

## Running tests

Run the full test suite (or the fast UI DOM contract checks):

```powershell
.\.venv\Scripts\python.exe -m pytest tests/test_console_dom.py -v
.\.venv\Scripts\python.exe -m pytest tests -q
```

---

## Honest limitations

- **Archive SAR imagery**: Uses Sentinel-1 acquisitions from an open archive, not live satellite tasking.
- **Simulated AIS outside NAIS coverage**: Arabian Sea and Caspian Sea scenes use simulated traffic over their real geographic bounds and timestamps; Gulf of Mexico and Santa Barbara use real MarineCadastre AIS.
- **Metocean ocean currents**: Cached local cubes currently hold ERA5 10 m wind only (`has_currents: false`). Until Copernicus Marine currents are cached, drift runs honestly report **wind-only forcing**.
- **Drift age proxy**: Estimated age is elapsed drift time between origin and radar pass; no chemical weathering model is applied.
- **Investigative relevance only**: Vessel rankings prioritize follow-up review and do not establish guilt or legal liability.
- **Binary oil model**: The shipped U-Net++ checkpoint segments mineral oil vs background; look-alike polygons are only separated on the dB baseline path.
- **PDF export**: Requires `reportlab` installed in the active Python environment.

---

## License

MIT License — see [LICENSE](LICENSE). Third-party satellite, AIS, coastline, and meteorological data retain their respective attribution and license requirements.
