# Ocean Guard Architecture

Ocean Guard is designed around two core principles: **strict offline execution at runtime** and **a single auditable job document** powering every map layer, table, chart, and report.

---

## 1. The offline boundary

![Ocean Guard offline boundary](architecture-offline-boundary.svg)

All network access is isolated in the preparation lane under `scripts/`. Once satellite scenes, metocean cubes, AIS records, coastlines, basemap tiles, and the trained model checkpoint are written into `data/` and `models/`, the served platform under `app/` reads local files exclusively and never opens an outbound socket.

This boundary is verified automatically:
- `tests/test_offline_boundary.py` parses every request-path module under `app/` to forbid network-client imports and checks `sys.modules` on import of `app.main`.
- `tests/test_pipeline_offline.py` blocks outbound sockets and DNS lookups, then runs `POST /api/run` end to end.

---

## 2. Analysis pipeline & single source of truth

![Ocean Guard analysis pipeline](architecture-pipeline.svg)

`POST /api/run` moves a selected Sentinel-1 SAR scene through ten timed stages organized into three domains:

1. **Satellite Detection & Characterization**
   - `DETECT` runs tiled `UnetPlusPlus` (`timm-efficientnet-b0`) inference over 512 px tiles with cosine-tapered stitching, falling back to a `-22 dB` dark-patch baseline only if PyTorch/checkpoint is unavailable.
   - `CHAR` projects contours into a local azimuthal equidistant (AEQD) frame to measure area, perimeter, length, width, orientation, compactness, contrast, confidence, and centroid.
   - Optional `EO` corroboration inspects cached Sentinel-2 L2A chips for visual context only (always displaying the acquisition time offset).
   - Georeferenced SAR and mask PNG overlays are rendered to `data/cache/`.

2. **Drift Hindcast & Forecast**
   - `METOCEAN` reads the cached ERA5 10 m wind and (when available) ocean current cube; missing currents are flagged explicitly as wind-only forcing.
   - `HINDCAST` integrates a 50-particle RK2 Lagrangian ensemble backwards in time (`V = U_current + 0.03 * U_wind10`) until the 90th-percentile ensemble spread exceeds 8 km (clamped to 6–48 h) to estimate an origin zone and time window.
   - `FORECAST` runs the same ensemble forwards (default 36 h) to build the dispersion cone and track.
   - `COAST` checks the forecast cone against Natural Earth coastline polygons, and `AGE` records elapsed drift time (`t_sat - t_origin`) as a drift-time proxy.

3. **Vessel Investigation**
   - `AIS` queries `data/ais/ais.sqlite` over the origin bounding box and time window, resampling tracks to 1-minute intervals while preserving and flagging non-reporting gaps.
   - `FILTER` applies a spatio-temporal funnel around the origin zone and records dropped counts.
   - `SCORE` evaluates an absolute relevance percentage across five weighted factors, multiplied by a track-confidence term so sparsely sampled dead-reckoned tracks cannot outrank well-observed vessels:

```text
raw        = 0.30 * proximity + 0.20 * time + 0.25 * behaviour + 0.15 * type + 0.10 * trajectory
percent    = 100 * raw / sum(weights)
confidence = clamp(1 - 0.65 * dead_reckoned_fraction, 0.35, 1.0)
score      = percent * confidence
```

Every completed run writes a single JSON document to `data/jobs/<job_id>.json`.

### Design guarantees
- **Clean scenes stay clean**: When no polygon exceeds the detection threshold, drift and vessel scoring are skipped and an empty finding is returned honestly.
- **Look-alikes are excluded**: On the baseline path, look-alike polygons are drawn separately and excluded from drift and vessel investigation.
- **Relevance, not guilt**: Vessel scores prioritize investigative follow-up and never assert legal proof of discharge.

---

## 3. Frontend architecture

The frontend (`app/static/index.html`, `style.css`, `app.js`, and vendored Leaflet 1.9) requires no build step and no runtime CDN. It organizes the workflow into five dedicated views over one shared Leaflet map stage:

| View | Purpose |
| --- | --- |
| **Overview** | Key scene summary band, geographic overview map, analysis summary, evidence overview, and recent saved runs |
| **Satellite Analysis** | Sentinel-1 SAR imagery comparison (**Split compare**, **Side by side**, **Map overlay**), mask opacity, optional S2 context, metadata, and polygon table |
| **Spill Movement** | Trajectory map distinguishing origin zone, historical backtrack, and forecast cone, plus environmental forcing, milestones, and `hindcast_hourly` uncertainty chart |
| **Vessel Investigation** | Track map highlighting AIS gaps, synchronized playback scrubber, searchable candidate table, and detail panel with factor breakdown |
| **Reports** | **Oil Spill Investigation Report** preview and export (HTML, PDF via `reportlab`, GeoJSON, Job JSON) plus saved-runs table with `Detector` column |

Secondary metadata—runtime status, system configuration, scene provenance, scoring rules, run notes & limitations, and step timings—lives in the slide-over **Method & Data** drawer.

---

## 4. Training workflow

Model training is decoupled from the runtime laptop. Kaggle executes GPU training using tiled Zenodo SAR imagery, pushes the best checkpoint (`oil_unet_best.pt`, gated on `water_false_oil <= 0.02`) to Hugging Face Hub, and the laptop pulls the single checkpoint file into `models/` via `scripts/hf_sync.py pull-model`.

```text
Zenodo SAR corpus -> Kaggle (prepare & train) -> Hugging Face Hub -> models/oil_unet_best.pt
```

---

## 5. Module map

| Layer | Modules | Responsibility |
| --- | --- | --- |
| Entry & API | `app/main.py`, `app/api/` | FastAPI app, content-addressed static assets, REST & report endpoints |
| Orchestration | `app/pipeline.py` | End-to-end execution, step timing, warnings, live progress |
| Detection | `app/ml/infer.py`, `app/ml/fallback.py`, `app/ml/model.py` | Tiled U-Net++ inference, dB baseline, lazy PyTorch loading |
| Geospatial | `app/geo/raster.py`, `app/geo/geometry.py`, `app/geo/crs.py`, `app/geo/tiffio.py` | Georeferencing, AEQD metric frames, polygon extraction |
| Drift physics | `app/drift/fields.py`, `app/drift/advection.py`, `app/drift/cone.py`, `app/drift/land.py` | Metocean cubes, RK2 ensemble, envelopes, coastline intersection |
| Optical context | `app/eo/corroborate.py` | Sentinel-2 L2A corroboration overlay |
| AIS & scoring | `app/ais/ingest.py`, `app/ais/interpolate.py`, `app/ais/filter.py`, `app/ais/score.py` | SQLite store, track resampling, gaps, filtering, scoring |
| Persistence | `app/jobs/store.py` | Atomic JSON job store, retention pruning, summary listing |
| Frontend | `app/static/` | Ocean Guard 5-view Leaflet interface (offline-first) |
| Sync & prep | `scripts/`, `app/hub.py` | Data caching and model sync (never on the request path) |
