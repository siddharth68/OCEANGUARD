/* TideTrace — Environmental Monitoring & Maritime Intelligence Platform
   Vanilla JS + Leaflet. Offline-first, zero build step, zero runtime CDN.
   Every value rendered comes directly from the backend API and job documents. */

(function () {
  "use strict";

  var API = "";
  var state = {
    view: "overview",
    satMode: "split",
    scenes: [],
    scene: null,
    jobs: [],
    job: null,
    config: null,
    health: null,
    suspects: [],
    selected: null,
    selectedPolyId: null,
    opticalMeta: null,
    playing: false,
    timer: null,
    frames: [],
    frameIndex: 0
  };

  var map = null;
  var layerGroup = {};
  var layerCheckboxes = {};
  var polyLayers = {};
  var trackLayers = {};

  var PAGE_TITLES = {
    overview:  "Overview",
    satellite: "Satellite Analysis",
    movement:  "Spill Movement",
    vessels:   "Vessel Investigation",
    reports:   "Reports"
  };

  /* Scientific map palette harmonised with the warm-white & navy UI. */
  var MAPC = {
    oil:       "#c24c38",
    lookalike: "#a37a2b",
    hind:      "#8f6537",
    hindEdge:  "#a07b51",
    hindFill:  "#b5956c",
    origin:    "#b44332",
    fore:      "#216b91",
    gap:       "#a93c2d"
  };

  var RANK_COLORS = [
    "#b44332", "#c86d3b", "#9a7640", "#4d6b7c", "#4d6b7c",
    "#4d6b7c", "#4d6b7c", "#4d6b7c", "#4d6b7c", "#4d6b7c"
  ];

  // ---------------------------------------------------------------- helpers
  function $(id) { return document.getElementById(id); }

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = String(text);
    return n;
  }

  function fmt(v, digits) {
    if (v === null || v === undefined || v === "" || (typeof v === "number" && !isFinite(v))) return "n/a";
    if (typeof v === "number") return v.toFixed(digits === undefined ? 2 : digits);
    return String(v);
  }

  function utc(iso) {
    if (!iso) return "n/a";
    var d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso);
    return d.toISOString().replace("T", " ").replace(/\.\d+Z?$/, "").replace("Z", "") + " UTC";
  }

  function shortDate(iso) {
    if (!iso) return "—";
    var d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso);
    return d.toISOString().slice(0, 16).replace("T", " ") + " UTC";
  }

  function hhmm(ts) {
    var d = new Date(ts * 1000);
    return d.toISOString().substring(0, 16).replace("T", " ") + " UTC";
  }

  function rankColor(rank) {
    return RANK_COLORS[Math.min(Math.max(0, rank - 1), RANK_COLORS.length - 1)] || "#4d6b7c";
  }

  function getJSON(path) {
    return fetch(API + path, { headers: { "Accept": "application/json" } })
      .then(function (r) {
        if (!r.ok) return r.text().then(function (t) { throw new Error(r.status + " " + t.slice(0, 300)); });
        return r.json();
      });
  }

  function postJSON(path, body) {
    return fetch(API + path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body || {})
    }).then(function (r) {
      if (!r.ok) return r.text().then(function (t) { throw new Error(r.status + " " + t.slice(0, 400)); });
      return r.json();
    });
  }

  function ringToLatLng(coords) {
    return coords.map(function (p) { return [p[1], p[0]]; });
  }

  function caseRef(job) {
    var scene = (job && job.scene) || {};
    var id = (scene.id || (job && job.input && job.input.scene_id) || "case").split("_");
    var tag = (id[0] || "xx").slice(0, 3).toUpperCase() +
              (id[1] ? id[1].slice(0, 2).toUpperCase() : "");
    var t = new Date(scene.t_sat || (job && job.created));
    if (isNaN(t.getTime())) return "CASE-" + tag;
    var d = t.toISOString().slice(0, 10).replace(/-/g, "");
    return "OS-" + tag + "-" + d;
  }

  function sceneTitleById(id) {
    var hit = state.scenes.filter(function (s) { return s.id === id; })[0];
    return hit ? hit.title : (id || "Unknown scene");
  }

  // ------------------------------------------------------- Leaflet map init
  var BLANK = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
  var LAND = { coarse: null, detail: null, loading: false };
  var LAND_FILL = "#eae7df";
  var LAND_EDGE = "rgba(116, 134, 146, 0.72)";

  function initMap() {
    map = L.map("map", {
      zoomControl: false,
      attributionControl: true,
      preferCanvas: true,
      worldCopyJump: false,
      fadeAnimation: false
    }).setView([20, 78], 4);

    map.attributionControl.setPrefix("");
    map.attributionControl.addAttribution("Ocean Guard");

    L.control.zoom({ position: "topright" }).addTo(map);
    L.control.scale({ imperial: false, position: "bottomright" }).addTo(map);

    window.__tidetrace = { map: map, layers: layerGroup, state: state };

    map.createPane("sarPane").style.zIndex = 350;
    map.createPane("opticalPane").style.zIndex = 360;

    ["sar", "optical", "mask", "oil", "lookalike", "hindcast",
      "cone_back", "origin", "forecast", "cone_fwd", "tracks",
      "vessels"].forEach(function (name) {
        layerGroup[name] = L.layerGroup().addTo(map);
      });

    map.removeLayer(layerGroup.optical);
    addBasemaps();

    map.on("mousemove", function (e) {
      var ro = $("readout");
      if (ro) {
        ro.textContent = "lat " + e.latlng.lat.toFixed(4) +
          "  lon " + e.latlng.lng.toFixed(4);
      }
    });

    map.on("click", function (e) {
      var pr = $("probe");
      if (pr && pr.checked) runProbe(e.latlng);
    });
  }

  function updateCoverageNote() {
    var note = document.getElementById("coverage-note");
    if (!note) {
      note = el("div", "coverage-note", "");
      note.id = "coverage-note";
      var mw = $("mapwrap");
      if (mw) mw.appendChild(note);
    }
    var boxes = state.basemapBounds || {};
    var view = map.getBounds();
    var covered = Object.keys(boxes).some(function (k) {
      var b = boxes[k];
      return view.intersects(L.latLngBounds([[b[1], b[0]], [b[3], b[2]]]));
    });
    note.textContent = covered ? "" :
      "Outside cached imagery footprint — displaying local nautical chart base.";
    note.style.display = covered ? "none" : "block";
  }

  function _dm(v, hemis) {
    var hemi = hemis[v < 0 ? 1 : 0];
    var a = Math.abs(v);
    var d = Math.floor(a);
    var m = (a - d) * 60;
    return d + "°" + (m < 10 ? "0" : "") + m.toFixed(1) + "'" + hemi;
  }

  /* Light nautical cartographic tile base rendered locally on canvas so
     outside cached Esri footprints the map remains crisp and harmonised. */
  function chartBaseLayer() {
    var Chart = L.GridLayer.extend({
      createTile: function (coords) {
        var size = this.getTileSize();
        var tile = document.createElement("canvas");
        tile.width = size.x;
        tile.height = size.y;
        var ctx = tile.getContext("2d");
        var w = size.x, h = size.y;

        ctx.fillStyle = "#dbe7ee";
        ctx.fillRect(0, 0, w, h);

        paintLand(ctx, coords, size, this._map);

        var nw = this._map.unproject([coords.x * w, coords.y * h], coords.z);
        var se = this._map.unproject([(coords.x + 1) * w, (coords.y + 1) * h], coords.z);
        var stepChoices = [30, 10, 5, 2, 1, 0.5, 0.25, 0.1, 0.05, 0.02, 0.01];
        var spanLon = Math.abs(se.lng - nw.lng);
        var step = stepChoices[0];
        for (var i = 0; i < stepChoices.length; i++) {
          if (spanLon / stepChoices[i] <= 4) { step = stepChoices[i]; break; }
        }

        ctx.strokeStyle = "rgba(44, 78, 102, 0.12)";
        ctx.lineWidth = 1;
        ctx.beginPath();

        var firstLon = Math.ceil(nw.lng / step) * step;
        for (var lon = firstLon; lon < se.lng; lon += step) {
          var px = ((lon - nw.lng) / (se.lng - nw.lng)) * w;
          ctx.moveTo(Math.round(px) + 0.5, 0);
          ctx.lineTo(Math.round(px) + 0.5, h);
        }
        var firstLat = Math.floor(nw.lat / step) * step;
        for (var lat = firstLat; lat > se.lat; lat -= step) {
          var py = ((nw.lat - lat) / (nw.lat - se.lat)) * h;
          ctx.moveTo(0, Math.round(py) + 0.5);
          ctx.lineTo(w, Math.round(py) + 0.5);
        }
        ctx.stroke();

        ctx.fillStyle = "rgba(44, 78, 102, 0.38)";
        ctx.font = "9.5px ui-monospace, Consolas, monospace";
        ctx.fillText(_dm(nw.lat, "NS") + "  " + _dm(nw.lng, "EW"), 6, 13);

        return tile;
      }
    });
    return new Chart({ minZoom: 0, maxZoom: 18, tileSize: 256, attribution: "" });
  }

  function loadWorldLand() {
    if (LAND.loading) return;
    LAND.loading = true;
    var pending = 2;
    function done() {
      if (--pending === 0 && state.chartLayer && state.chartLayer.redraw) {
        state.chartLayer.redraw();
      }
    }
    getJSON("/data/land/world_land_coarse.json")
      .then(function (d) { LAND.coarse = d.rings; }).catch(function () {}).then(done);
    getJSON("/data/land/world_land_detail.json")
      .then(function (d) { LAND.detail = d.rings; }).catch(function () {}).then(done);
  }

  function paintLand(ctx, coords, size, map_) {
    var rings = (coords.z >= 6 ? LAND.detail : null) || LAND.coarse;
    if (!rings) return;

    var w = size.x, h = size.y;
    var nw = map_.unproject([coords.x * w, coords.y * h], coords.z);
    var se = map_.unproject([(coords.x + 1) * w, (coords.y + 1) * h], coords.z);
    var west = nw.lng, east = se.lng, north = nw.lat, south = se.lat;
    var pad = Math.max(1, (east - west) * 0.5);
    var originX = coords.x * w, originY = coords.y * h;

    ctx.beginPath();
    for (var i = 0; i < rings.length; i++) {
      var ring = rings[i];
      var minX = 1e9, maxX = -1e9, minY = 1e9, maxY = -1e9, j;
      for (j = 0; j < ring.length; j++) {
        var px = ring[j][0], py = ring[j][1];
        if (px < minX) minX = px;
        if (px > maxX) maxX = px;
        if (py < minY) minY = py;
        if (py > maxY) maxY = py;
      }
      if (maxX < west - pad || minX > east + pad ||
          maxY < south - pad || minY > north + pad) continue;

      for (j = 0; j < ring.length; j++) {
        var pt = map_.project([ring[j][1], ring[j][0]], coords.z);
        var x = pt.x - originX, y = pt.y - originY;
        if (j === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.closePath();
    }
    ctx.fillStyle = LAND_FILL;
    ctx.fill("evenodd");
    ctx.strokeStyle = LAND_EDGE;
    ctx.lineWidth = 1;
    ctx.stroke();
  }

  function addBasemaps() {
    state.chartLayer = chartBaseLayer();
    state.chartLayer.addTo(map);
    loadWorldLand();

    getJSON("/data/basemap/manifest.json").then(function (m) {
      var defs = [
        ["ocean", "Nautical", "Esri, GEBCO, NOAA, National Geographic"],
        ["satellite", "Satellite", "Esri, Maxar, Earthstar Geographics"]
      ];
      var bases = {};
      defs.forEach(function (d) {
        if (!m.layers || !m.layers[d[0]]) return;
        bases[d[1]] = L.tileLayer(
          "/data/basemap/" + d[0] + "/{z}/{x}/{y}." + m.layers[d[0]].ext, {
            minZoom: 1,
            minNativeZoom: m.min_zoom || 5,
            maxNativeZoom: m.max_zoom || 13,
            maxZoom: 18,
            errorTileUrl: BLANK,
            attribution: d[2],
            crossOrigin: false
          });
      });
      bases["Chart base"] = L.layerGroup();

      var overlays = {};
      if (m.layers && m.layers.ocean_labels) {
        overlays["Place names"] = L.tileLayer(
          "/data/basemap/ocean_labels/{z}/{x}/{y}." + m.layers.ocean_labels.ext,
          { minNativeZoom: m.min_zoom || 5, maxNativeZoom: m.max_zoom || 13,
            maxZoom: 18, errorTileUrl: BLANK, opacity: 0.85 });
      }
      if (m.layers && m.layers.seamark) {
        overlays["Seamarks"] = L.tileLayer(
          "/data/basemap/seamark/{z}/{x}/{y}." + m.layers.seamark.ext,
          { minNativeZoom: m.min_zoom || 5, maxNativeZoom: m.max_zoom || 13,
            maxZoom: 18, errorTileUrl: BLANK,
            attribution: "OpenSeaMap, ODbL" });
      }

      // Default to Nautical basemap — crisp, bright, scientific and matched to UI.
      var first = bases["Nautical"] || bases["Satellite"] || bases["Chart base"];
      first.addTo(map);
      if (overlays["Place names"]) overlays["Place names"].addTo(map);
      state.basemap = first;

      L.control.layers(bases, overlays, { position: "topright", collapsed: true }).addTo(map);
      state.basemapBounds = m.bounds || {};
      map.on("moveend zoomend", updateCoverageNote);
      updateCoverageNote();

      Object.keys(layerGroup).forEach(function (k) {
        if (layerGroup[k].bringToFront) layerGroup[k].bringToFront();
      });
      state.basemapAvailable = true;
    }).catch(function () {
      state.basemapAvailable = false;
    });
  }

  function setLayerVisible(name, visible) {
    if (!map || !layerGroup[name]) return;
    if (visible) {
      if (!map.hasLayer(layerGroup[name])) map.addLayer(layerGroup[name]);
    } else {
      if (map.hasLayer(layerGroup[name])) map.removeLayer(layerGroup[name]);
    }
    if (layerCheckboxes[name]) layerCheckboxes[name].checked = !!visible;
  }

  function applyViewMapPreset(view) {
    var stage = $("map-stage");
    if (!stage) return;

    // Show playback scrubber only on Spill Movement and Vessel Investigation
    stage.classList.toggle("show-timebar", view === "movement" || view === "vessels");

    var presets = {
      overview:  { sar: true, mask: false, oil: true, lookalike: true, hindcast: true, cone_back: true, origin: true, forecast: true, cone_fwd: true, tracks: false, vessels: false },
      satellite: { sar: true, mask: true, oil: true, lookalike: true, hindcast: false, cone_back: false, origin: false, forecast: false, cone_fwd: false, tracks: false, vessels: false },
      movement:  { sar: true, mask: false, oil: true, lookalike: false, hindcast: true, cone_back: true, origin: true, forecast: true, cone_fwd: true, tracks: false, vessels: false },
      vessels:   { sar: false, mask: false, oil: true, lookalike: false, hindcast: true, cone_back: false, origin: true, forecast: false, cone_fwd: false, tracks: true, vessels: true }
    };
    var p = presets[view];
    if (p) {
      Object.keys(p).forEach(function (k) { setLayerVisible(k, p[k]); });
    }
    // Optical checkbox stays controlled by user
    var optCb = $("sat-optical-toggle");
    if (optCb && view === "satellite") {
      setLayerVisible("optical", optCb.checked);
    } else if (view !== "satellite") {
      setLayerVisible("optical", false);
    }
    renderInlineLegend(view);
  }

  function renderInlineLegend(view) {
    var box = $("map-inline-legend");
    if (!box) return;
    box.innerHTML = "";
    var items = [];
    if (view === "overview") {
      items = [
        ["swatch", MAPC.oil, "Detected oil"],
        ["swatch", MAPC.origin, "Est. origin"],
        ["dash", MAPC.hind, "Backtrack"],
        ["dash", MAPC.fore, "Forecast"]
      ];
    } else if (view === "satellite") {
      items = [
        ["swatch", MAPC.oil, "Mineral oil polygon"],
        ["dash", MAPC.lookalike, "Look-alike (excluded)"]
      ];
    } else if (view === "movement") {
      items = [
        ["swatch", MAPC.oil, "Observed slick"],
        ["swatch", MAPC.origin, "Estimated origin zone"],
        ["dash", MAPC.hind, "Historical backtrack"],
        ["dash", MAPC.fore, "Forecast trajectory"]
      ];
    } else if (view === "vessels") {
      items = [
        ["swatch", MAPC.origin, "Origin zone"],
        ["line", "#b44332", "Rank #1 track"],
        ["line", "#4d6b7c", "Other vessels"],
        ["dash", MAPC.gap, "AIS gap (dead reckoned)"]
      ];
    }
    items.forEach(function (it) {
      var wrap = el("span", "mil-item");
      if (it[0] === "swatch") {
        var sw = el("i", "mil-swatch");
        sw.style.background = it[1];
        wrap.appendChild(sw);
      } else {
        var ln = el("i", "mil-line" + (it[0] === "dash" ? " dashed" : ""));
        ln.style.color = it[1];
        wrap.appendChild(ln);
      }
      wrap.appendChild(document.createTextNode(it[2]));
      box.appendChild(wrap);
    });
  }

  function mountMapIn(slotId, fitMode) {
    var stage = $("map-stage");
    var slot = $(slotId);
    if (!stage || !slot) return;
    if (stage.parentNode !== slot) slot.appendChild(stage);
    applyViewMapPreset(state.view);
    setTimeout(function () {
      if (!map) return;
      map.invalidateSize({ animate: false });
      if (state.job) {
        if (fitMode === "sar") fitToSar(state.job);
        else if (fitMode === "vessels") fitToVessels(state.job);
        else fitToJob(state.job);
      } else if (state.scene) {
        fitScene(state.scene);
      }
    }, 60);
  }

  // ------------------------------------------------------- layer rendering
  var KEEP_ON_RUN = { optical: true };

  function clearAll() {
    Object.keys(layerGroup).forEach(function (k) {
      if (!KEEP_ON_RUN[k]) layerGroup[k].clearLayers();
    });
    polyLayers = {};
    trackLayers = {};
  }

  function drawDetection(job) {
    var det = job.detection || {};
    var ov = det.overlays || {};

    if (ov.sar && ov.sar.url) {
      L.imageOverlay(ov.sar.url, ov.sar.bounds,
        { opacity: 0.94, interactive: false, pane: "sarPane" })
        .addTo(layerGroup.sar);
    }
    if (ov.mask && ov.mask.url) {
      L.imageOverlay(ov.mask.url, ov.mask.bounds,
        { opacity: 0.72, interactive: false })
        .addTo(layerGroup.mask);
    }

    (det.polygons || []).forEach(function (f) {
      if (!f.geometry) return;
      var p = f.properties;
      var poly = L.polygon(ringToLatLng(f.geometry.coordinates[0]), {
        color: MAPC.oil, weight: 2, fillColor: MAPC.oil, fillOpacity: 0.22
      }).bindPopup(
        "<b>" + p.polygon_id + " · Candidate mineral oil</b><br>" +
        "Area: " + fmt(p.area_km2, 3) + " km²<br>" +
        "Size: " + fmt(p.length_km, 2) + " × " + fmt(p.width_km, 2) + " km<br>" +
        "Contrast: " + fmt(p.contrast_db, 1) + " dB<br>" +
        "Confidence: " + fmt(p.confidence, 2) + "<br>" +
        "Centroid: " + fmt(p.centroid_lat, 4) + ", " + fmt(p.centroid_lon, 4)
      ).addTo(layerGroup.oil);
      polyLayers[p.polygon_id] = poly;
    });

    (det.lookalikes || []).forEach(function (f) {
      if (!f.geometry) return;
      var p = f.properties;
      L.polygon(ringToLatLng(f.geometry.coordinates[0]), {
        color: MAPC.lookalike, weight: 1.5, dashArray: "5,4",
        fillColor: MAPC.lookalike, fillOpacity: 0.08
      }).bindPopup(
        "<b>" + p.polygon_id + " · Look-alike</b><br>" +
        "Area: " + fmt(p.area_km2, 3) + " km²<br>" +
        "Contrast: " + fmt(p.contrast_db, 1) + " dB<br>" +
        "<i>Excluded from drift and AIS attribution</i>"
      ).addTo(layerGroup.lookalike);
    });
  }

  function drawDrift(job) {
    var d = job.drift;
    if (!d) return;

    if (d.cone_back && d.cone_back.geometry) {
      L.polygon(ringToLatLng(d.cone_back.geometry.coordinates[0]), {
        color: MAPC.hindEdge, weight: 1.2, dashArray: "3,4",
        fillColor: MAPC.hindFill, fillOpacity: 0.14
      }).bindPopup("<b>Hindcast cone (historical model)</b><br>90% ensemble envelope<br>Area: " +
        fmt(d.cone_back.properties.area_km2, 1) + " km²").addTo(layerGroup.cone_back);
    }

    if (d.hindcast_track && d.hindcast_track.geometry) {
      L.polyline(ringToLatLng(d.hindcast_track.geometry.coordinates), {
        color: MAPC.hind, weight: 2.5, dashArray: "2,6", opacity: 0.95
      }).bindPopup("Ensemble median backtrack (hindcast)").addTo(layerGroup.hindcast);
    }

    if (d.origin_zone && d.origin_zone.geometry) {
      L.polygon(ringToLatLng(d.origin_zone.geometry.coordinates[0]), {
        color: MAPC.origin, weight: 2.2, fillColor: MAPC.origin, fillOpacity: 0.18
      }).bindPopup(
        "<b>Estimated origin zone</b><br>" +
        utc(d.origin.t) + "<br>" +
        "Spread radius: ±" + fmt(d.origin.spread_km, 1) + " km (90% ensemble)<br>" +
        "Buffered: " + fmt(d.origin.buffer_km, 1) + " km<br>" +
        "Area: " + fmt(d.origin.area_km2, 1) + " km²"
      ).addTo(layerGroup.origin);

      L.circleMarker([d.origin.lat, d.origin.lon], {
        radius: 5, color: "#ffffff", weight: 2, fillColor: MAPC.origin, fillOpacity: 1
      }).bindTooltip("Estimated origin centre", { direction: "top" }).addTo(layerGroup.origin);
    }

    if (d.cone_fwd && d.cone_fwd.geometry) {
      L.polygon(ringToLatLng(d.cone_fwd.geometry.coordinates[0]), {
        color: MAPC.fore, weight: 1.5, fillColor: MAPC.fore, fillOpacity: 0.13
      }).bindPopup("<b>Forecast cone (modelled)</b><br>Horizon: +" +
        fmt(d.cone_fwd.properties.hours, 0) + " h<br>Area: " +
        fmt(d.cone_fwd.properties.area_km2, 1) + " km²")
        .addTo(layerGroup.cone_fwd);
    }

    if (d.forecast_track && d.forecast_track.geometry) {
      L.polyline(ringToLatLng(d.forecast_track.geometry.coordinates), {
        color: MAPC.fore, weight: 2.5, opacity: 0.95, dashArray: "7,4"
      }).bindPopup("Ensemble median forecast").addTo(layerGroup.forecast);
    }
  }

  function drawTracks(suspects) {
    layerGroup.tracks.clearLayers();
    trackLayers = {};
    suspects.forEach(function (s) {
      var color = rankColor(s.rank);
      var weight = s.rank === 1 ? 3.5 : (s.rank <= 3 ? 2.4 : 1.6);
      var gj = (s.track || {}).geojson;
      if (!gj) return;
      var lines = [];
      gj.features.forEach(function (f) {
        if (!f.geometry || !f.geometry.coordinates.length) return;
        var dr = f.properties.kind === "dead_reckoned";
        var line = L.polyline(ringToLatLng(f.geometry.coordinates), {
          color: dr ? MAPC.gap : color,
          weight: dr ? Math.max(weight, 3) : weight,
          opacity: dr ? 0.95 : 0.78,
          dashArray: dr ? "6,5" : null
        }).bindPopup(
          "<b>" + (s.name || "UNKNOWN") + "</b><br>" +
          "MMSI " + s.mmsi + "<br>" +
          "Rank #" + s.rank + " · relevance " + fmt(s.score, 1) + "%<br>" +
          "Type: " + (s.type || "unknown").replace(/_/g, " ") + "<br>" +
          (dr ? "<b style='color:" + MAPC.gap + "'>AIS gap: " +
            fmt(f.properties.gap_minutes, 0) + " min (dead reckoned)</b><br>" : "") +
          (s.reasons || []).slice(0, 4).join("<br>")
        ).addTo(layerGroup.tracks);
        line.on("click", function () { selectSuspect(s.mmsi); });
        lines.push({ line: line, baseColor: dr ? MAPC.gap : color, baseWeight: dr ? Math.max(weight, 3) : weight, dr: dr });
      });
      trackLayers[String(s.mmsi)] = lines;
    });
  }

  function highlightSelectedTrack(mmsi) {
    Object.keys(trackLayers).forEach(function (k) {
      var isSel = mmsi && k === String(mmsi);
      var anySel = !!mmsi;
      trackLayers[k].forEach(function (entry) {
        entry.line.setStyle({
          opacity: anySel ? (isSel ? 1 : 0.22) : (entry.dr ? 0.95 : 0.78),
          weight: isSel ? entry.baseWeight + 1.5 : entry.baseWeight
        });
        if (isSel && entry.line.bringToFront) entry.line.bringToFront();
      });
    });
  }

  // ----------------------------------------------------------- time slider
  function buildFrames(job) {
    var suspects = ((job && job.attribution) || {}).suspects || [];
    var times = {};
    suspects.forEach(function (s) {
      ((s.track && s.track.samples) || []).forEach(function (p) { times[p.ts] = true; });
    });
    var list = Object.keys(times).map(Number).sort(function (a, b) { return a - b; });
    var stride = Math.max(1, Math.ceil(list.length / 260));
    state.frames = list.filter(function (_, i) { return i % stride === 0; });
    state.frameIndex = state.frames.length ? state.frames.length - 1 : 0;

    var slider = $("slider");
    if (slider) {
      slider.disabled = state.frames.length < 2;
      slider.min = 0;
      slider.max = Math.max(0, state.frames.length - 1);
      slider.value = state.frameIndex;
    }
    var tb = $("timebar");
    if (tb) tb.classList.toggle("on", state.frames.length > 1);
    renderFrame();
  }

  function nearestSample(samples, ts) {
    if (!samples || !samples.length) return null;
    var lo = 0, hi = samples.length - 1;
    while (lo < hi) {
      var mid = (lo + hi) >> 1;
      if (samples[mid].ts < ts) lo = mid + 1; else hi = mid;
    }
    var a = samples[Math.max(0, lo - 1)], b = samples[lo];
    if (Math.abs(a.ts - ts) > 20 * 60 && Math.abs(b.ts - ts) > 20 * 60) return null;
    return Math.abs(a.ts - ts) <= Math.abs(b.ts - ts) ? a : b;
  }

  function renderFrame() {
    var g = layerGroup.vessels;
    if (!g) return;
    g.clearLayers();
    if (!state.frames.length) return;
    var ts = state.frames[state.frameIndex];
    var tl = $("tlabel");
    if (tl) tl.textContent = hhmm(ts);

    state.suspects.forEach(function (s) {
      var p = nearestSample((s.track && s.track.samples) || [], ts);
      if (!p) return;
      var color = rankColor(s.rank);
      var isSel = state.selected && String(state.selected) === String(s.mmsi);
      L.circleMarker([p.lat, p.lon], {
        radius: isSel ? 7 : (s.rank === 1 ? 6 : 4.5),
        color: p.dr ? MAPC.gap : "#ffffff",
        weight: p.dr ? 2 : 1.5,
        fillColor: color,
        fillOpacity: p.dr ? 0.5 : 1
      }).bindTooltip(
        "#" + s.rank + " " + (s.name || "UNKNOWN") + " · " +
        fmt(p.sog, 1) + " kn · " + fmt(p.cog, 0) + "°" +
        (p.dr ? " (AIS gap)" : ""),
        { direction: "top" }
      ).on("click", function () { selectSuspect(s.mmsi); }).addTo(g);

      if (s.rank === 1 || isSel) {
        L.marker([p.lat, p.lon], {
          icon: L.divIcon({
            className: "vessel-label",
            html: (s.name || "UNKNOWN"),
            iconAnchor: [-10, 7]
          }),
          interactive: false
        }).addTo(g);
      }
    });
  }

  function play() {
    if (state.playing) { stop(); return; }
    if (state.frames.length < 2) return;
    state.playing = true;
    var btn = $("play");
    if (btn) btn.textContent = "Pause";
    state.timer = setInterval(function () {
      state.frameIndex = (state.frameIndex + 1) % state.frames.length;
      var sl = $("slider");
      if (sl) sl.value = state.frameIndex;
      renderFrame();
    }, 100);
  }

  function stop() {
    state.playing = false;
    var btn = $("play");
    if (btn) btn.textContent = "Play";
    if (state.timer) { clearInterval(state.timer); state.timer = null; }
  }

  // --------------------------------------------------- map bounds fitting
  function fitScene(scene, attempt) {
    if (!scene || !scene.bounds || !map) return;
    var box = [[scene.bounds[1], scene.bounds[0]], [scene.bounds[3], scene.bounds[2]]];
    attempt = attempt || 0;
    map.invalidateSize({ animate: false });
    var size = map.getSize();
    if ((size.x < 80 || size.y < 80) && attempt < 20) {
      setTimeout(function () { fitScene(scene, attempt + 1); }, 50);
      return;
    }
    map.fitBounds(box, { padding: [26, 26], animate: false });
  }

  function fitToSar(job) {
    var det = (job && job.detection) || {};
    if (det.sar_bounds && det.sar_bounds.length === 4) {
      map.fitBounds([
        [det.sar_bounds[1], det.sar_bounds[0]],
        [det.sar_bounds[3], det.sar_bounds[2]]
      ], { padding: [20, 20], animate: false });
    } else {
      fitToJob(job);
    }
  }

  function fitToVessels(job) {
    var pts = [];
    if (job && job.drift && job.drift.origin_zone && job.drift.origin_zone.geometry) {
      job.drift.origin_zone.geometry.coordinates[0].forEach(function (p) { pts.push([p[1], p[0]]); });
    }
    (((job && job.attribution) || {}).suspects || []).forEach(function (s) {
      ((s.track && s.track.samples) || []).forEach(function (p) { pts.push([p.lat, p.lon]); });
    });
    if (pts.length) {
      map.fitBounds(L.latLngBounds(pts).pad(0.12), { animate: false });
    } else {
      fitToJob(job);
    }
  }

  function fitToJob(job) {
    if (!map) return;
    var pts = [];
    var det = (job && job.detection) || {};
    (det.polygons || []).concat(det.lookalikes || []).forEach(function (f) {
      if (f.geometry) f.geometry.coordinates[0].forEach(function (p) { pts.push([p[1], p[0]]); });
    });
    if (job && job.drift) {
      ["origin_zone", "cone_back", "cone_fwd"].forEach(function (k) {
        var f = job.drift[k];
        if (f && f.geometry) f.geometry.coordinates[0].forEach(function (p) { pts.push([p[1], p[0]]); });
      });
    }
    if (det.sar_bounds && det.sar_bounds.length === 4) {
      pts.push([det.sar_bounds[1], det.sar_bounds[0]]);
      pts.push([det.sar_bounds[3], det.sar_bounds[2]]);
    }
    if (pts.length) map.fitBounds(L.latLngBounds(pts).pad(0.08), { animate: false });
  }

  // ------------------------------------------------ layers control panel
  function renderLayers() {
    var box = $("layers");
    if (!box) return;
    box.innerHTML = "";
    layerCheckboxes = {};
    var defs = [
      ["optical",   "Optical (S2)",    false, null],
      ["sar",       "SAR image",       true,  null],
      ["mask",      "Class mask",      false, null],
      ["oil",       "Oil polygons",    true,  MAPC.oil],
      ["lookalike", "Look-alikes",     true,  "dash:" + MAPC.lookalike],
      ["hindcast",  "Backtrack",       true,  "dash:" + MAPC.hind],
      ["cone_back", "Hindcast cone",   true,  MAPC.hind],
      ["origin",    "Origin zone",     true,  MAPC.origin],
      ["forecast",  "Forecast track",  true,  "dash:" + MAPC.fore],
      ["cone_fwd",  "Forecast cone",   true,  MAPC.fore],
      ["tracks",    "AIS tracks",      false, null],
      ["vessels",   "Vessel positions",false, MAPC.oil]
    ];
    defs.forEach(function (d) {
      var lbl = el("label");
      var cb = document.createElement("input");
      cb.type = "checkbox";
      cb.checked = d[2];
      cb.addEventListener("change", function () {
        setLayerVisible(d[0], cb.checked);
      });
      layerCheckboxes[d[0]] = cb;
      lbl.appendChild(cb);
      lbl.appendChild(document.createTextNode(d[1]));
      if (d[3]) {
        var dashed = d[3].indexOf("dash:") === 0;
        var col = dashed ? d[3].slice(5) : d[3];
        var key = el("span", "key" + (dashed ? " dash" : ""));
        if (dashed) key.style.color = col; else key.style.background = col;
        lbl.appendChild(key);
      }
      box.appendChild(lbl);
    });
  }

  // ------------------------------------------------ OVERVIEW & SUMMARY
  function renderVerdict(job) {
    var box = $("verdict");
    if (!box) return;
    box.innerHTML = "";
    var vt = $("verdict-time");
    if (vt) vt.textContent = (job && job.total_ms) ? fmt(job.total_ms / 1000, 1) + " s" : "";

    if (!job) {
      box.appendChild(el("p", "hint", "No run yet."));
      return;
    }

    var det = job.detection || {};
    var m = det.metrics || {};
    var polys = det.polygons || [];
    var drift = job.drift;
    var top = ((job.attribution || {}).suspects || [])[0];

    if (!polys.length) {
      var clean = job.clean_scene || {};
      var rad = clean.radiometry || m.radiometry || {};
      box.appendChild(el("div", "verdict-line clean",
        clean.headline || "No candidate oil slick detected."));

      var cf = el("div", "verdict-facts");
      factRow(cf, "Water level", rad.sea_level_db != null ? fmt(rad.sea_level_db, 1) + " dB" : "n/a");
      factRow(cf, "Contrast span", rad.dynamic_range_db != null ? fmt(rad.dynamic_range_db, 2) + " dB" : "n/a");
      factRow(cf, "Look-alikes", String(m.lookalike_polygons_found || 0));
      factRow(cf, "Detector", m.detector === "unet" ? "U-Net" : "dB baseline");
      box.appendChild(cf);

      box.appendChild(el("p", "hint", clean.detail ||
        "Drift modelling and AIS vessel attribution were skipped because no slick polygon exceeded the detection threshold."));
      return;
    }

    var p = polys[0].properties;
    var head = el("div", "verdict-line");
    head.appendChild(document.createTextNode("Candidate slick detected · "));
    head.appendChild(el("span", "qty", fmt(m.oil_area_km2, 2) + " km²"));
    box.appendChild(head);

    var facts = el("div", "verdict-facts");
    factRow(facts, "Largest polygon", fmt(p.length_km, 1) + " km × " + fmt(p.area_km2, 2) + " km²");
    factRow(facts, "Est. origin (UTC)", drift ? utc(drift.origin.t).replace(" UTC", "") : "n/a");
    factRow(facts, "Origin spread", drift ? "±" + fmt(drift.origin.spread_km, 1) + " km" : "n/a");
    factRow(facts, "Drift age proxy", drift ? fmt(job.age_hours_proxy, 1) + " h" : "n/a");
    box.appendChild(facts);

    var coast = drift && drift.coast;
    if (coast && coast.coast_flag) {
      box.appendChild(el("div", "notice inline",
        "Forecast trajectory overlaps the shoreline within the forecast horizon."));
    }
    if (!top) {
      box.appendChild(el("div", "notice inline",
        "No vessel passed the spatio-temporal filter around the estimated origin zone."));
    }
  }

  function factRow(parent, key, value) {
    var cell = el("div", "fact");
    cell.appendChild(el("span", "fact-k", key));
    cell.appendChild(el("span", "fact-v", value));
    parent.appendChild(cell);
  }

  function renderCaseHead(job) {
    var t = $("inc-title"), st = $("inc-status"), meta = $("inc-meta"), co = $("inc-coords");
    var originNote = $("run-origin-note");
    if (!t) return;

    var sc = state.scene;
    if (!job) {
      t.textContent = sc ? sc.title : "No run yet";
      if (st) { st.textContent = "Idle"; st.className = "status-pill"; }
      if (meta) meta.textContent = sc
        ? "No saved run loaded for this scene. Click Run analysis to process."
        : "Select a scene from the top bar and run analysis.";
      if (co) co.textContent = (sc && sc.centroid)
        ? fmt(Math.abs(sc.centroid[1]), 4) + "° " + (sc.centroid[1] >= 0 ? "N" : "S") + ", " +
          fmt(Math.abs(sc.centroid[0]), 4) + "° " + (sc.centroid[0] >= 0 ? "E" : "W")
        : "-";
      if (originNote) originNote.textContent = "";
      return;
    }

    var det = job.detection || {};
    var m = det.metrics || {};
    var scene = job.scene || sc || {};
    var polys = det.polygons || [];
    var clean = !polys.length;

    t.textContent = caseRef(job);
    t.title = "Job " + (job.job_id || "");
    if (st) {
      st.textContent = clean ? "No slick detected" : "Slick detected";
      st.className = "status-pill " + (clean ? "clean" : "active");
    }
    if (originNote) {
      originNote.textContent = "Run " + shortDate(job.created);
    }

    var first = (polys[0] || {}).properties;
    if (meta) {
      meta.textContent = [
        "Radar pass " + utc(scene.t_sat || job.created),
        scene.source ? scene.source.split(" via ")[0] : "Sentinel-1",
        "Detector: " + (m.detector === "unet" ? "U-Net" : "dB baseline"),
        first ? "Confidence " + fmt(first.confidence, 2) : null
      ].filter(Boolean).join(" · ");
    }

    var lat = first ? first.centroid_lat : (scene.centroid ? scene.centroid[1] : null);
    var lon = first ? first.centroid_lon : (scene.centroid ? scene.centroid[0] : null);
    if (co) {
      co.textContent = lat == null ? "-"
        : fmt(Math.abs(lat), 4) + "° " + (lat >= 0 ? "N" : "S") + ", " +
          fmt(Math.abs(lon), 4) + "° " + (lon >= 0 ? "E" : "W");
    }
  }

  function renderQuickStats(job) {
    var set = function (id, v) { var n = $(id); if (n) n.textContent = v; };
    var sc = state.scene || (job && job.scene);
    set("ov-scene-title", sc ? sc.title : "—");
    set("ov-date", sc ? shortDate(sc.t_sat).replace(" UTC", "") : "—");
    set("ov-sensor", sc && sc.crs ? "UTC · Sentinel-1 · " + sc.crs : "Sentinel-1 SAR");
    set("ov-ais-sub", sc
      ? (sc.ais_mode === "real" ? "Recorded AIS (NAIS)" : "Simulated traffic")
      : "—");

    var detSt = $("ov-det-status");
    var detSub = $("ov-det-sub");
    if (!job) {
      set("qs-polys", "-");
      set("qs-area", "-");
      set("qs-vessels", "-");
      set("qs-age", "-");
      if (detSt) { detSt.textContent = "Not analysed"; detSt.className = "cb-val"; }
      if (detSub) detSub.textContent = "Click Run analysis";
      set("ov-env-main", "—");
      set("ov-env-sub", "No drift run");
      return;
    }

    var det = job.detection || {};
    var m = det.metrics || {};
    var polys = det.polygons || [];
    var sus = ((job.attribution || {}).suspects) || [];
    var mo = (job.drift && job.drift.metocean) || null;

    set("qs-polys", String(polys.length));
    set("qs-area", polys.length ? fmt(m.oil_area_km2, 2) + " km²" : "0.00 km²");
    set("qs-vessels", String(sus.length));
    set("qs-age", job.age_hours_proxy != null ? fmt(job.age_hours_proxy, 1) : "-");

    if (detSt) {
      detSt.textContent = polys.length ? "Slick detected" : "Clear";
      detSt.className = "cb-val " + (polys.length ? "status-oil" : "status-clean");
    }
    if (detSub) {
      detSub.textContent = (m.detector === "unet" ? "U-Net" : "dB baseline") +
        (m.lookalike_polygons_found ? " · " + m.lookalike_polygons_found + " look-alike" : "");
    }

    if (mo) {
      set("ov-env-main", "Wind " + fmt(mo.mean_wind_ms, 1) + " m/s");
      set("ov-env-sub", mo.has_currents
        ? "Current " + fmt(mo.mean_current_ms, 2) + " m/s"
        : "No current data cached");
    } else {
      set("ov-env-main", "—");
      set("ov-env-sub", "Drift not run");
    }
  }

  function renderEvidence(job) {
    var box = $("evidence");
    if (!box) return;
    box.innerHTML = "";
    if (!job) {
      box.appendChild(el("p", "hint", "Evidence counts appear once a run is loaded."));
      return;
    }
    var det = job.detection || {};
    var m = det.metrics || {};
    var funnel = (job.attribution || {}).funnel || {};
    var mo = (job.drift && job.drift.metocean) || {};
    var sc = job.scene || state.scene || {};
    var rows = [
      ["Detector", m.detector === "unet" ? "U-Net++ (offline)" : "dB baseline"],
      ["Oil polygons", (det.polygons || []).length],
      ["Look-alikes excluded", (det.lookalikes || []).length],
      ["AIS mode", sc.ais_mode === "real" ? "Recorded (NAIS)" : "Simulated"],
      ["Vessels considered", funnel.considered_vessels != null ? funnel.considered_vessels : "—"],
      ["Passed filter", funnel.kept_vessels != null ? funnel.kept_vessels : "—"],
      ["Metocean currents", mo.source ? (mo.has_currents ? "Cached" : "Unavailable") : "Not read"],
      ["Optical (S2) check", (det.eo && det.eo.available) ? "Available" : "Context chip only"]
    ];
    rows.forEach(function (row) {
      var r = el("div", "ev-row");
      r.appendChild(el("span", "k", row[0]));
      r.appendChild(el("span", "v", String(row[1])));
      box.appendChild(r);
    });
  }

  // ------------------------------------------------ SATELLITE ANALYSIS
  function renderModelMetrics(job) {
    var m = ((job && job.detection) || {}).metrics || {};
    if (m.detector !== "unet") return null;
    var mm = (m.detector_detail || {}).metrics || {};
    if (!mm || mm.iou_oil === undefined) return null;

    var box = el("div", "notice inline ok");
    box.appendChild(el("div", null,
      "Checkpoint validation metrics (Zenodo benchmark tiles):"));
    [
      ["IoU oil", mm.iou_oil],
      ["IoU sea", mm.iou_sea],
      ["Pixel accuracy", mm.pixel_accuracy]
    ].forEach(function (r) {
      if (r[1] === undefined || !isFinite(r[1])) return;
      var line = el("div", "kv");
      line.appendChild(el("span", "k", r[0]));
      line.appendChild(el("span", "v", fmt(r[1], 4)));
      box.appendChild(line);
    });
    return box;
  }

  function renderDetection(job) {
    var box = $("detection");
    if (!box) return;
    box.innerHTML = "";
    var dm = $("det-method");

    if (!job) {
      if (dm) dm.textContent = "";
      box.appendChild(el("p", "hint", "No run yet. Pick a scene and run the analysis."));
      renderSatView(null);
      return;
    }

    var det = job.detection || {};
    var m = det.metrics || {};
    var polys = det.polygons || [];
    if (dm) dm.textContent = m.detector === "unet" ? "U-Net++" : "dB baseline";

    if (!polys.length) {
      box.appendChild(el("div", "notice inline",
        "No candidate oil polygon exceeded the area threshold on this scene. Look-alikes found: " +
        (det.lookalikes || []).length + "."));
    }

    var p = polys.length ? polys[0].properties : null;
    var rows = [
      ["Acquisition (UTC)", utc((job.scene || {}).t_sat || job.created)],
      ["Oil polygons", polys.length],
      ["Look-alikes", (det.lookalikes || []).length],
      ["Total oil area", fmt(m.oil_area_km2, 3) + " km²"],
      ["Largest polygon", p ? fmt(p.area_km2, 3) + " km²" : "n/a"],
      ["Dimensions", p ? fmt(p.length_km, 2) + " × " + fmt(p.width_km, 2) + " km" : "n/a"],
      ["Perimeter", p ? fmt(p.perimeter_km, 2) + " km" : "n/a"],
      ["Orientation", p ? fmt(p.orientation_deg, 0) + "°" : "n/a"],
      ["Compactness", p ? fmt(p.compactness, 2) : "n/a"],
      ["Contrast vs sea", p ? fmt(p.contrast_db, 1) + " dB" : "n/a"],
      ["Confidence", p ? fmt(p.confidence, 2) : "n/a"],
      ["Land fraction", m.land_fraction != null ? fmt(m.land_fraction * 100, 1) + "%" : "n/a"]
    ];
    rows.forEach(function (r) {
      var line = el("div", "kv");
      line.appendChild(el("span", "k", r[0]));
      line.appendChild(el("span", "v", String(r[1])));
      box.appendChild(line);
    });

    var mm = renderModelMetrics(job);
    if (mm) box.appendChild(mm);

    if (m.detector !== "unet") {
      box.appendChild(el("div", "notice inline",
        "Running fallback " + fmt(m.detector_detail && m.detector_detail.threshold_db, 1) +
        " dB dark-patch baseline. " + (m.fallback_reason || "")));
    }

    renderSatView(job);
  }

  function renderSatView(job) {
    var nameEl = $("sat-scene-name");
    var metaEl = $("sat-meta");
    var emptyEl = $("sat-empty-msg");
    var splitFrame = $("sat-split-frame");
    var polyBody = $("sat-poly-body");
    var polyCnt = $("sat-poly-count");

    var sc = (job && job.scene) || state.scene;
    if (nameEl) nameEl.textContent = sc ? sc.title : "Sentinel-1 SAR imagery";
    if (metaEl) {
      metaEl.textContent = sc
        ? ("Acquired " + utc(sc.t_sat) + " · CRS " + sc.crs +
           (sc.source ? " · " + sc.source.split(" via ")[0] : ""))
        : "Select a scene to inspect Sentinel-1 SAR imagery.";
    }

    var ov = (job && job.detection && job.detection.overlays) || {};
    var hasSar = !!(ov.sar && ov.sar.url);
    var hasMask = !!(ov.mask && ov.mask.url);

    if (emptyEl) emptyEl.hidden = hasSar;
    if (splitFrame) splitFrame.hidden = !hasSar;

    if (hasSar) {
      var maskUrl = hasMask ? ov.mask.url : "";
      ["sat-img-base", "sat-img-mask-base", "sat-side-orig", "sat-side-mask-base"].forEach(function (id) {
        var img = $(id);
        if (img) img.src = ov.sar.url;
      });
      ["sat-img-mask", "sat-side-mask"].forEach(function (id) {
        var img = $(id);
        if (img) {
          img.src = maskUrl;
          img.style.display = hasMask ? "block" : "none";
        }
      });
      applySatOpacity();
    }

    // Polygon table
    if (polyBody) {
      polyBody.innerHTML = "";
      var polys = (job && job.detection && job.detection.polygons) || [];
      if (polyCnt) polyCnt.textContent = polys.length ? polys.length + " detected" : "0 detected";
      if (!polys.length) {
        var tr = el("tr");
        var td = el("td", "td-empty", job
          ? "No candidate oil polygons detected on this scene."
          : "No polygons loaded.");
        td.colSpan = 5;
        tr.appendChild(td);
        polyBody.appendChild(tr);
      } else {
        polys.forEach(function (f) {
          var p = f.properties || {};
          var tr = el("tr", "clickable" + (state.selectedPolyId === p.polygon_id ? " selected" : ""));
          tr.appendChild(el("td", "mono", p.polygon_id || "—"));
          tr.appendChild(el("td", "num", fmt(p.area_km2, 3)));
          tr.appendChild(el("td", "num", fmt(p.length_km, 2)));
          tr.appendChild(el("td", "num", fmt(p.contrast_db, 1)));
          tr.appendChild(el("td", "num", fmt(p.confidence, 2)));
          tr.addEventListener("click", function () {
            state.selectedPolyId = p.polygon_id;
            setSatMode("map");
            setTimeout(function () {
              var lyr = polyLayers[p.polygon_id];
              if (lyr && map) {
                map.fitBounds(lyr.getBounds().pad(0.8));
                lyr.openPopup();
              }
            }, 90);
          });
          polyBody.appendChild(tr);
        });
      }
    }
  }

  function applySatOpacity() {
    var sl = $("sat-opacity");
    var val = sl ? Number(sl.value) / 100 : 0.8;
    ["sat-img-mask", "sat-side-mask"].forEach(function (id) {
      var img = $(id);
      if (img) img.style.opacity = String(val);
    });
  }

  function setSatMode(mode) {
    state.satMode = mode;
    Array.prototype.forEach.call(document.querySelectorAll("[data-satmode]"), function (b) {
      var active = b.dataset.satmode === mode;
      b.classList.toggle("active", active);
      b.setAttribute("aria-selected", active ? "true" : "false");
    });
    var ms = $("sat-mode-split");
    var md = $("sat-mode-side");
    var mm = $("sat-mode-map");
    if (ms) ms.hidden = mode !== "split";
    if (md) md.hidden = mode !== "side";
    if (mm) mm.hidden = mode !== "map";
    var opWrap = $("sat-opacity-wrap");
    if (opWrap) opWrap.hidden = mode === "map";
    if (mode === "map" && state.view === "satellite") {
      mountMapIn("slot-sat-map", "sar");
    }
  }

  function initSplitSlider() {
    var frame = $("sat-split-frame");
    var clip = $("sat-overlay-clip");
    var div = $("sat-divider");
    if (!frame || !clip || !div) return;

    function setPct(pct) {
      pct = Math.max(2, Math.min(98, pct));
      clip.style.clipPath = "inset(0 0 0 " + pct + "%)";
      div.style.left = pct + "%";
      div.setAttribute("aria-valuenow", String(Math.round(pct)));
    }

    var dragging = false;
    function move(clientX) {
      var r = frame.getBoundingClientRect();
      if (!r.width) return;
      setPct(((clientX - r.left) / r.width) * 100);
    }

    frame.addEventListener("pointerdown", function (e) {
      dragging = true;
      frame.setPointerCapture && frame.setPointerCapture(e.pointerId);
      move(e.clientX);
    });
    frame.addEventListener("pointermove", function (e) {
      if (dragging) move(e.clientX);
    });
    frame.addEventListener("pointerup", function () { dragging = false; });
    frame.addEventListener("pointercancel", function () { dragging = false; });

    div.addEventListener("keydown", function (e) {
      var cur = Number(div.getAttribute("aria-valuenow") || 50);
      if (e.key === "ArrowLeft") { e.preventDefault(); setPct(cur - 5); }
      if (e.key === "ArrowRight") { e.preventDefault(); setPct(cur + 5); }
    });
  }

  // ------------------------------------------------ SPILL MOVEMENT (DRIFT)
  var ENV_ICONS = {
    wind: '<path d="M2 5h7a2.2 2.2 0 1 0-2.2-2.2"/><path d="M2 8h10a2.2 2.2 0 1 1-2.2 2.2"/><path d="M2 11h6"/>',
    current: '<path d="M1.5 5.5c2-2 3.5-2 5.5 0s3.5 2 5.5 0"/><path d="M1.5 9c2-2 3.5-2 5.5 0s3.5 2 5.5 0"/><path d="M11 12.5l2-1.5-2-1.5"/>',
    grid: '<rect x="2" y="2" width="12" height="12" rx="1"/><path d="M2 6h12M2 10h12M6 2v12M10 2v12"/>',
    clock: '<circle cx="8" cy="8" r="6"/><path d="M8 4.5V8l2.5 1.5"/>'
  };

  function renderMetocean(job) {
    var box = $("metocean");
    if (!box) return;
    box.innerHTML = "";
    var d = (job && job.drift) || {};
    var mo = d.metocean;
    if (!mo) {
      box.appendChild(el("p", "hint", job
        ? "Drift did not run for this job, so no metocean cube was read."
        : "Loaded from the cached metocean cube when drift runs."));
      return;
    }

    var grid = el("div", "env");
    [
      ["wind", fmt(mo.mean_wind_ms, 1) + " m/s", "Mean 10 m wind"],
      ["current", mo.has_currents ? fmt(mo.mean_current_ms, 2) + " m/s" : "Not cached",
        mo.has_currents ? "Mean surface current" : "Surface currents"],
      ["grid", (mo.grid || []).join(" × ") + " pts", "Field resolution"],
      ["clock", (mo.n_times || 0) + " h", "Cube time span"]
    ].forEach(function (row) {
      var item = el("div", "env-item");
      var ic = el("div", "env-ic");
      ic.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true">' +
                     (ENV_ICONS[row[0]] || "") + "</svg>";
      item.appendChild(ic);
      var txt = el("div");
      txt.appendChild(el("div", "env-v", row[1]));
      txt.appendChild(el("div", "env-l", row[2]));
      item.appendChild(txt);
      grid.appendChild(item);
    });
    box.appendChild(grid);

    if (mo.has_currents === false && !mo.synthetic) {
      box.appendChild(el("div", "notice inline",
        "Wind-only forcing: no surface current dataset is cached for this basin. Forecasts reflect wind drift only."));
    } else if (mo.synthetic) {
      box.appendChild(el("div", "notice inline bad",
        "No cached metocean cube present for this basin. Using synthetic fallback."));
    }
    var src = el("p", "hint", mo.source || "");
    src.style.marginTop = "8px";
    box.appendChild(src);
  }

  function driftTimeline(job) {
    var d = (job && job.drift) || {};
    if (!d.origin) return null;
    var tObs = (job.scene || {}).t_sat || job.created;
    var back = (job.input || {}).hindcast_hours || 48;
    var fwd = (job.input || {}).forecast_hours || 36;

    function shift(iso, hours) {
      return utc(new Date(new Date(iso).getTime() + hours * 3600e3).toISOString());
    }

    var ul = el("ul", "dtl");
    [
      ["Backtrack start (hindcast)", shift(tObs, -back), ""],
      ["Estimated release window", utc(d.origin.t), "origin"],
      ["Observed by Sentinel-1 SAR", utc(tObs), ""],
      ["Forecast horizon", shift(tObs, fwd), "fore"]
    ].forEach(function (row) {
      var li = el("li", row[2]);
      li.appendChild(el("div", "lbl", row[0]));
      li.appendChild(el("div", "tm", row[1].replace(" UTC", "")));
      ul.appendChild(li);
    });
    return ul;
  }

  function renderOrigin(job) {
    var box = $("origin");
    if (!box) return;
    box.innerHTML = "";
    var d = job && job.drift;
    if (!d) {
      box.appendChild(el("p", "hint", job
        ? "Drift reconstruction was not run because no oil slick polygon was detected."
        : "The hindcast has not run."));
      return;
    }

    var tl = driftTimeline(job);
    if (tl) box.appendChild(tl);

    var coast = d.coast || {};
    var rows = [
      ["Origin coordinates", fmt(d.origin.lat, 4) + ", " + fmt(d.origin.lon, 4)],
      ["Origin spread (90%)", "±" + fmt(d.origin.spread_km, 1) + " km"],
      ["Origin buffer / area", fmt(d.origin.buffer_km, 1) + " km · " + fmt(d.origin.area_km2, 1) + " km²"],
      ["Drift age proxy", fmt(job.age_hours_proxy, 1) + " h"],
      ["Wind drift factor", fmt(d.physics.alpha_wind, 3) + " × 10 m wind"],
      ["Deflection angle", fmt(d.physics.deflection_deg, 0) + "° right"],
      ["Ensemble particles", String(d.physics.n_particles)],
      ["Coast impact", coast.available === false ? "No land mask"
        : (coast.coast_flag ? "Overlaps shoreline" : "Stays offshore")]
    ];
    rows.forEach(function (r) {
      var line = el("div", "kv");
      line.appendChild(el("span", "k", r[0]));
      var v = el("span", "v", r[1]);
      if (r[0] === "Coast impact" && coast.coast_flag) v.style.color = "var(--amber)";
      line.appendChild(v);
      box.appendChild(line);
    });

    var note = el("p", "hint",
      "Hindcast tracks are historical model reconstructions back from the SAR observation. " +
      "Forecast trajectories are forward model estimates without chemical weathering.");
    note.style.marginTop = "10px";
    box.appendChild(note);
  }

  function svgNode(name, attrs, cls) {
    var n = document.createElementNS("http://www.w3.org/2000/svg", name);
    Object.keys(attrs).forEach(function (k) { n.setAttribute(k, attrs[k]); });
    if (cls) n.setAttribute("class", cls);
    return n;
  }

  function renderSpreadChart(job) {
    var box = $("spreadchart");
    if (!box) return;
    box.innerHTML = "";
    var d = (job && job.drift) || {};
    var hourly = d.hindcast_hourly;
    if (!hourly || hourly.length < 3) {
      box.appendChild(el("p", "hint", job
        ? "No hindcast ensemble series available for this run."
        : "Ensemble spread against hours before the radar pass."));
      return;
    }

    var pts = hourly.map(function (h, i) { return { h: i, r: Number(h.spread_km) || 0 }; });
    var W = 320, H = 112, L = 28, R = 10, T = 12, B = 18;
    var maxR = Math.max.apply(null, pts.map(function (q) { return q.r; })) || 1;
    var maxH = pts.length - 1;
    var x = function (h) { return L + (h / maxH) * (W - L - R); };
    var y = function (r) { return T + (1 - r / maxR) * (H - T - B); };

    var svg = svgNode("svg", { viewBox: "0 0 " + W + " " + H,
                               preserveAspectRatio: "none" }, "chart");

    [0, 0.5, 1].forEach(function (f) {
      svg.appendChild(svgNode("line",
        { x1: L, x2: W - R, y1: y(maxR * f), y2: y(maxR * f) }, "grid"));
      var tx = svgNode("text", { x: 2, y: y(maxR * f) + 3 }, "tick");
      tx.textContent = (maxR * f).toFixed(0);
      svg.appendChild(tx);
    });

    var dLine = pts.map(function (q, i) {
      return (i ? "L" : "M") + x(q.h).toFixed(1) + " " + y(q.r).toFixed(1);
    }).join(" ");
    svg.appendChild(svgNode("path",
      { d: dLine + " L" + x(maxH) + " " + y(0) + " L" + x(0) + " " + y(0) + " Z" }, "area"));
    svg.appendChild(svgNode("path", { d: dLine }, "line"));

    var oh = d.origin && d.origin.index_hours_back;
    if (oh != null && oh <= maxH) {
      var or_ = pts[Math.round(oh)].r;
      svg.appendChild(svgNode("line", { x1: x(oh), x2: x(oh), y1: T, y2: H - B }, "marker"));
      svg.appendChild(svgNode("circle", { cx: x(oh), cy: y(or_), r: 3 }, "originpt"));
      var lab = svgNode("text", { x: Math.min(x(oh) + 6, W - 92), y: T + 8 }, "mlabel");
      lab.textContent = "origin −" + oh + "h · " + or_.toFixed(1) + " km";
      svg.appendChild(lab);
    }

    svg.appendChild(svgNode("line", { x1: L, x2: W - R, y1: H - B, y2: H - B }, "axis"));
    [0, Math.round(maxH / 2), maxH].forEach(function (h) {
      var tx = svgNode("text", { x: Math.max(L - 6, x(h) - 10), y: H - 4 }, "tick");
      tx.textContent = "−" + h + "h";
      svg.appendChild(tx);
    });

    box.appendChild(svg);
    var cap = el("p", "hint", "90th-percentile ensemble spread (km) before radar pass.");
    cap.style.marginTop = "4px";
    box.appendChild(cap);
  }

  // ------------------------------------------------ VESSEL INVESTIGATION
  function renderSuspects(job) {
    var wrap = $("suspects");
    if (wrap) wrap.innerHTML = "";
    var attr = (job && job.attribution) || {};
    var list = attr.suspects || [];
    state.suspects = list;

    var scnt = $("susp-count");
    if (scnt) scnt.textContent = list.length ? list.length + " ranked" : "";

    var badge = $("ais-prov-badge");
    if (badge) {
      var used = attr.sources_used || (attr.funnel || {}).sources_used;
      var sc = (job && job.scene) || state.scene;
      var isSim = used
        ? Object.keys(used).some(function (k) { return k.indexOf("simulated") >= 0; })
        : (sc && sc.ais_mode !== "real");
      if (job && list.length) {
        badge.textContent = isSim ? "Simulated AIS (real geobox)" : "Recorded AIS (MarineCadastre)";
        badge.className = "ais-prov-badge " + (isSim ? "sim" : "real");
      } else if (sc) {
        badge.textContent = sc.ais_mode === "real" ? "Recorded AIS area" : "Simulated AIS area";
        badge.className = "ais-prov-badge " + (sc.ais_mode === "real" ? "real" : "sim");
      } else {
        badge.textContent = "";
      }
    }

    renderVesselList(job);
    if (list.length) {
      var match = state.selected && list.some(function (x) { return String(x.mmsi) === String(state.selected); });
      renderVesselDetail(match ? list.filter(function (x) { return String(x.mmsi) === String(state.selected); })[0] : list[0]);
    } else {
      renderVesselDetail(null);
    }
  }

  function renderVesselList(job) {
    var tbody = $("vessel-table-body");
    var hiddenList = $("vessel-list");
    if (hiddenList) hiddenList.innerHTML = "";
    if (!tbody) return;
    tbody.innerHTML = "";

    var list = ((job && job.attribution) || {}).suspects || [];
    var cnt = $("vessels-count");
    var q = (($("vsearch") || {}).value || "").trim().toLowerCase();
    var shown = list.filter(function (s) {
      return !q || String(s.mmsi).indexOf(q) >= 0 ||
        (s.name || "").toLowerCase().indexOf(q) >= 0;
    });

    if (cnt) cnt.textContent = list.length
      ? (shown.length + (shown.length !== list.length ? " of " + list.length : "") + " candidates")
      : "";

    if (!list.length) {
      var tr0 = el("tr");
      var td0 = el("td", "td-empty", job
        ? "No vessel passed the spatio-temporal filter for this run."
        : "Run the analysis or select a saved run to inspect nearby AIS vessels.");
      td0.colSpan = 7;
      tr0.appendChild(td0);
      tbody.appendChild(tr0);
      return;
    }

    if (!shown.length) {
      var trE = el("tr");
      var tdE = el("td", "td-empty", "No vessel matches your filter.");
      tdE.colSpan = 7;
      trE.appendChild(tdE);
      tbody.appendChild(trE);
      return;
    }

    shown.forEach(function (s) {
      var d = s.detail || {};
      var tr = el("tr", "clickable" + (String(state.selected) === String(s.mmsi) ? " selected" : ""));
      tr.dataset.mmsi = String(s.mmsi);

      tr.appendChild(el("td", "rank-num" + (s.rank === 1 ? " lead" : ""), "#" + s.rank));

      var tdName = el("td");
      var nmSpan = el("span", "td-primary", s.name || "UNKNOWN");
      tdName.appendChild(nmSpan);
      if (d.behavior && d.behavior.non_reporting) {
        tdName.appendChild(el("span", "gap-flag", "AIS gap"));
      }
      tdName.appendChild(el("span", "td-sub", "MMSI " + s.mmsi));
      tr.appendChild(tdName);

      tr.appendChild(el("td", null, (s.type || "unknown").replace(/_/g, " ")));

      var dist = d.origin_distance_km != null ? d.origin_distance_km : d.min_distance_km;
      tr.appendChild(el("td", "num", dist != null ? fmt(dist, 1) + " km" : "n/a"));

      var when = d.time_offset_minutes != null
        ? Math.abs(Math.round(d.time_offset_minutes)) + "m " + (d.time_offset_minutes < 0 ? "before" : "after")
        : "n/a";
      tr.appendChild(el("td", "mono", when));

      var sog = d.behavior && d.behavior.sog_at_closest_kn;
      var cog = d.trajectory && d.trajectory.course_deg;
      tr.appendChild(el("td", "num",
        (sog != null ? fmt(sog, 1) + " kn" : "n/a") +
        (cog != null ? " / " + fmt(cog, 0) + "°" : "")));

      var tdScore = el("td");
      var scWrap = el("div", "score-cell");
      scWrap.appendChild(el("span", "score-num" + (s.rank === 1 ? " lead" : ""), fmt(s.score, 1) + "%"));
      var evidence = s.score_before_confidence != null ? s.score_before_confidence : s.score;
      var bar = el("div", "score-bar" + (s.rank === 1 ? " lead" : ""));
      var fill = el("i");
      fill.style.width = Math.max(2, Math.min(100, s.score)) + "%";
      bar.appendChild(fill);
      if (evidence - s.score >= 0.5) {
        var mk = el("u");
        mk.style.left = Math.max(2, Math.min(100, evidence)) + "%";
        mk.title = "Unadjusted evidence: " + fmt(evidence, 1) + "%";
        bar.appendChild(mk);
      }
      scWrap.appendChild(bar);
      tdScore.appendChild(scWrap);
      tr.appendChild(tdScore);

      tr.addEventListener("click", function () { selectSuspect(s.mmsi); });
      tbody.appendChild(tr);
    });
  }

  function renderVesselDetail(s) {
    var title = $("vdetail-title");
    var mmsiEl = $("vdetail-mmsi");
    var body = $("vdetail-body");
    if (!body) return;
    body.innerHTML = "";

    if (!s) {
      if (title) title.textContent = "Vessel detail";
      if (mmsiEl) mmsiEl.textContent = "";
      body.appendChild(el("p", "hint",
        "Select a vessel row to inspect its trajectory, speed, AIS gaps, and scoring factor breakdown."));
      return;
    }

    var d = s.detail || {};
    var c = s.components || {};
    var w = s.weighted || {};
    if (title) title.textContent = "#" + s.rank + " · " + (s.name || "UNKNOWN");
    if (mmsiEl) mmsiEl.textContent = "MMSI " + s.mmsi;

    var kvRows = [
      ["Vessel type", (s.type || "unknown").replace(/_/g, " ")],
      ["Relevance score", fmt(s.score, 1) + "% (evidence: " + fmt(s.score_before_confidence != null ? s.score_before_confidence : s.score, 1) + "%)"],
      ["Track confidence", fmt((s.confidence != null ? s.confidence : 1) * 100, 0) + "%"],
      ["Closest approach", utc(d.closest_approach_utc)],
      ["Approach position", d.closest_lat != null ? fmt(d.closest_lat, 4) + ", " + fmt(d.closest_lon, 4) : "n/a"],
      ["Origin distance", d.origin_distance_km != null ? fmt(d.origin_distance_km, 2) + " km" : "n/a"],
      ["Course vs drift", (d.trajectory ? fmt(d.trajectory.course_deg, 0) + "° vs " + fmt(d.trajectory.drift_bearing_deg, 0) + "°" : "n/a")],
      ["Speed at closest", (d.behavior && d.behavior.sog_at_closest_kn != null) ? fmt(d.behavior.sog_at_closest_kn, 1) + " kn" : "n/a"],
      ["Reported AIS fixes", String(d.raw_positions != null ? d.raw_positions : "—")],
      ["Dead-reckoned share", d.dead_reckoned_fraction != null ? Math.round(d.dead_reckoned_fraction * 100) + "%" : "0%"]
    ];
    kvRows.forEach(function (r) {
      var line = el("div", "kv");
      line.appendChild(el("span", "k", r[0]));
      line.appendChild(el("span", "v", String(r[1])));
      body.appendChild(line);
    });

    if (d.behavior && d.behavior.non_reporting) {
      body.appendChild(el("div", "notice inline bad",
        "Non-reporting AIS gap: " + fmt(d.behavior.ais_gap_minutes, 0) +
        " min segment passes " + fmt(d.behavior.ais_gap_min_distance_km, 1) +
        " km from the origin zone."));
    }

    body.appendChild(el("div", "vd-subhead", "Contributing factors"));
    var ft = el("table", "factor-table");
    ft.innerHTML = "<thead><tr><th>Factor</th><th class='num'>Score</th><th class='num'>Contribution</th></tr></thead>";
    var fb = el("tbody");
    [
      ["Proximity & timing", c.prox, w.prox],
      ["Vessel type", c.type, w.type],
      ["Trajectory alignment", c.traj, w.traj],
      ["Behaviour / AIS gaps", c.beh, w.beh]
    ].forEach(function (row) {
      var tr = el("tr");
      tr.appendChild(el("td", null, row[0]));
      tr.appendChild(el("td", "num", fmt(row[1], 2)));
      tr.appendChild(el("td", "num", fmt(row[2], 3)));
      fb.appendChild(tr);
    });
    ft.appendChild(fb);
    body.appendChild(ft);

    if (s.reasons && s.reasons.length) {
      body.appendChild(el("div", "vd-subhead", "Observed indicators"));
      var tags = el("div", "vd-tags");
      s.reasons.forEach(function (r) {
        var cls = "tag";
        if (r.indexOf("ais_gap") === 0) cls += " gap";
        if (r.indexOf("type_") === 0) cls += " type";
        tags.appendChild(el("span", cls, r.replace(/_/g, " ")));
      });
      body.appendChild(tags);
    }
  }

  function selectSuspect(mmsi) {
    state.selected = String(state.selected) === String(mmsi) ? null : mmsi;
    Array.prototype.forEach.call(document.querySelectorAll("#vessel-table-body tr"), function (r) {
      r.classList.toggle("selected", state.selected && String(r.dataset.mmsi) === String(state.selected));
    });
    highlightSelectedTrack(state.selected);
    renderFrame();

    var s = state.suspects.filter(function (x) { return String(x.mmsi) === String(mmsi); })[0];
    if (s) renderVesselDetail(s);
    if (state.selected && s && map) {
      var pts = ((s.track && s.track.samples) || []).map(function (p) { return [p.lat, p.lon]; });
      if (pts.length) map.fitBounds(L.latLngBounds(pts).pad(0.28));
    }
  }

  // ------------------------------------------------ REPORTS & SAVED JOBS
  function renderReports(job) {
    var sub = $("rep-active-sub");
    var st = $("rep-active-status");
    var meta = $("rep-active-meta");
    var iframe = $("rep-iframe");
    var empty = $("rep-preview-empty");
    var pid = $("rep-preview-id");

    ["ex-note", "ex-pdf", "ex-geo", "ex-json"].forEach(function (id) {
      var b = $(id);
      if (b) b.disabled = !job;
    });

    if (!job) {
      if (sub) sub.textContent = "Generated directly from the stored job document.";
      if (st) { st.textContent = "No run"; st.className = "status-pill"; }
      if (meta) { meta.innerHTML = ""; meta.appendChild(el("p", "hint", "Select or run an analysis to generate its report.")); }
      if (iframe) { iframe.hidden = true; iframe.removeAttribute("src"); }
      if (empty) empty.hidden = false;
      if (pid) pid.textContent = "";
      return;
    }

    var det = job.detection || {};
    var m = det.metrics || {};
    var polys = det.polygons || [];
    var sus = ((job.attribution || {}).suspects) || [];
    var d = job.drift;

    if (sub) sub.textContent = caseRef(job) + " · " + ((job.scene || {}).title || (job.input || {}).scene_id || "");
    if (st) {
      st.textContent = polys.length ? "Slick detected" : "Clean scene";
      st.className = "status-pill " + (polys.length ? "active" : "clean");
    }
    if (meta) {
      meta.innerHTML = "";
      [
        ["Investigation", caseRef(job)],
        ["Job ID", job.job_id],
        ["Created (UTC)", shortDate(job.created)],
        ["Observation", shortDate((job.scene || {}).t_sat)],
        ["Detector", m.detector === "unet" ? "U-Net++" : "dB baseline"],
        ["Estimated area", polys.length ? fmt(m.oil_area_km2, 2) + " km² (" + polys.length + " poly)" : "0.00 km²"],
        ["Origin estimate", d && d.origin ? (fmt(d.origin.lat, 4) + ", " + fmt(d.origin.lon, 4)) : "Not run"],
        ["Ranked vessels", String(sus.length)]
      ].forEach(function (row) {
        var kv = el("div", "kv");
        kv.appendChild(el("span", "k", row[0]));
        kv.appendChild(el("span", "v", String(row[1])));
        meta.appendChild(kv);
      });
    }
    if (pid) pid.textContent = job.job_id;
    if (iframe) {
      iframe.hidden = false;
      iframe.src = "/api/report/" + encodeURIComponent(job.job_id);
    }
    if (empty) empty.hidden = true;
  }

  function renderJobTables(jobs) {
    state.jobs = jobs || [];
    var ovBody = $("ov-jobs-body");
    var repBody = $("rep-jobs-body");
    var repCnt = $("rep-count");
    if (repCnt) repCnt.textContent = state.jobs.length ? state.jobs.length + " saved" : "";

    function fill(tbody, compact) {
      if (!tbody) return;
      tbody.innerHTML = "";
      if (!state.jobs.length) {
        var tr = el("tr");
        var td = el("td", "td-empty", "No saved analysis runs found yet.");
        td.colSpan = 8;
        tr.appendChild(td);
        tbody.appendChild(tr);
        return;
      }
      var list = compact ? state.jobs.slice(0, 6) : state.jobs;
      list.forEach(function (j) {
        var active = state.job && state.job.job_id === j.job_id;
        var tr = el("tr", "clickable" + (active ? " selected" : ""));
        tr.appendChild(el("td", "td-primary", sceneTitleById(j.scene_id)));
        tr.appendChild(el("td", "mono", j.job_id));
        tr.appendChild(el("td", "mono", shortDate(j.created)));
        var detLabel = j.detector === "unet" ? "U-Net"
          : (j.detector ? "dB baseline" : "—");
        tr.appendChild(el("td", "mono", detLabel));
        tr.appendChild(el("td", "num", String(j.oil_polygons || 0)));
        tr.appendChild(el("td", "num", String(j.suspects || 0)));

        var tdSt = el("td");
        var pill = el("span", "status-pill " + ((j.oil_polygons || 0) > 0 ? "active" : "clean"),
          (j.oil_polygons || 0) > 0 ? "Slick detected" : "Clean");
        tdSt.appendChild(pill);
        tr.appendChild(tdSt);

        var tdAct = el("td", "act");
        var acts = el("div", "row-actions");
        var openBtn = el("button", "btn-link", active ? "Loaded" : "Open");
        openBtn.type = "button";
        openBtn.addEventListener("click", function (ev) {
          ev.stopPropagation();
          loadJobById(j.job_id);
        });
        acts.appendChild(openBtn);
        if (!compact) {
          var htmlLink = el("a", "btn-link", "HTML");
          htmlLink.href = "/api/report/" + encodeURIComponent(j.job_id);
          htmlLink.target = "_blank";
          htmlLink.rel = "noopener";
          htmlLink.addEventListener("click", function (ev) { ev.stopPropagation(); });
          acts.appendChild(htmlLink);

          var pdfLink = el("a", "btn-link", "PDF");
          pdfLink.href = "/api/report/" + encodeURIComponent(j.job_id) + "/pdf";
          pdfLink.target = "_blank";
          pdfLink.rel = "noopener";
          pdfLink.addEventListener("click", function (ev) { ev.stopPropagation(); });
          acts.appendChild(pdfLink);
        }
        tdAct.appendChild(acts);
        tr.appendChild(tdAct);

        tr.addEventListener("click", function () { loadJobById(j.job_id); });
        tbody.appendChild(tr);
      });
    }

    fill(ovBody, true);
    fill(repBody, false);
  }

  // ----------------------------------------- DRAWER: METHOD, DATA, SYSTEM
  function renderTrace(job) {
    var box = $("trace");
    if (!box) return;
    box.innerHTML = "";
    var tt = $("trace-total");
    if (tt) tt.textContent = (job && job.total_ms) ? fmt(job.total_ms / 1000, 1) + " s" : "";
    if (!job || !(job.trace || []).length) {
      box.appendChild(el("p", "hint", "Step timings appear here after a run."));
      return;
    }
    var slowest = job.trace.reduce(function (a, st) {
      return Math.max(a, st.elapsed_ms || 0);
    }, 0);
    job.trace.forEach(function (st) {
      var row = el("div", "step " + (st.status === "warn" ? "warn" : (st.status === "info" ? "info" : "")));
      row.appendChild(el("span", "n", st.step));
      var bits = [];
      Object.keys(st).forEach(function (k) {
        if (["step", "started_ms", "elapsed_ms", "status", "note"].indexOf(k) >= 0) return;
        bits.push(k + "=" + st[k]);
      });
      var d = el("span", "d", st.note || bits.join(" "));
      d.style.setProperty("--frac", (slowest ? (st.elapsed_ms || 0) / slowest * 100 : 0) + "%");
      d.title = (st.note ? st.note + "  " : "") + bits.join("  ");
      row.appendChild(d);
      row.appendChild(el("span", "ms", fmt(st.elapsed_ms, 0) + " ms"));
      box.appendChild(row);
    });
  }

  function renderWeights(scoring) {
    var box = $("weights");
    if (!box || !scoring) return;
    box.innerHTML = "";
    var w = scoring.weights || {};
    Object.keys(w).forEach(function (k) {
      var line = el("div", "kv");
      line.appendChild(el("span", "k", k));
      line.appendChild(el("span", "v", fmt(w[k], 2)));
      box.appendChild(line);
    });
    if (scoring.formula) {
      var f = el("p", "hint", scoring.formula);
      f.style.marginTop = "8px";
      box.appendChild(f);
    }
    [["proximity", scoring.proximity],
     ["time", scoring.time],
     ["trajectory", scoring.trajectory],
     ["AIS gap", (scoring.behavior || {}).ais_gap],
     ["sparse gap", (scoring.behavior || {}).sparse_gap],
     ["confidence", scoring.confidence]].forEach(function (row) {
      if (!row[1]) return;
      var p = el("p", "hint", row[0] + ": " + row[1]);
      p.style.marginTop = "4px";
      box.appendChild(p);
    });
    if (scoring.note) box.appendChild(el("div", "notice inline ok", scoring.note));
  }

  function renderSources(h) {
    var box = $("sources");
    if (!box) return;
    box.innerHTML = "";
    [
      ["Detector", h.model_loaded ? "U-Net++ ready" : "dB baseline", !h.model_loaded],
      ["Metocean cubes", String(h.metocean_scenes), !h.metocean_scenes],
      ["AIS rows", Number(h.ais_rows).toLocaleString(), !h.ais_rows],
      ["AIS vessels", String(h.ais_vessels), !h.ais_vessels],
      ["Scenes indexed", String(h.scenes), !h.scenes],
      ["Run history", ((h.storage || {}).megabytes || 0) + " MB", false],
      ["Network mode", h.mode === "offline" ? "Offline (local data)" : "Online", false]
    ].forEach(function (row) {
      var r = el("div", "src" + (row[2] ? " bad" : ""));
      r.appendChild(el("span", "nm", row[0]));
      r.appendChild(el("span", "vl", row[1]));
      box.appendChild(r);
    });
  }

  function renderSysInfo(h) {
    var box = $("sysinfo");
    if (!box) return;
    box.innerHTML = "";
    var c = h.config || {};
    var md = h.model_detail || {};
    [
      ["Version", h.version],
      ["Mode", h.mode],
      ["Device", md.device || "cpu"],
      ["Checkpoint", md.checkpoint_mb ? md.checkpoint_mb + " MB" : "absent"],
      ["Wind factor", c.alpha_wind],
      ["Ensemble size", c.ensemble_n],
      ["Seed", c.seed],
      ["Retention limit", c.keep_jobs]
    ].forEach(function (row) {
      var kv = el("div", "kv");
      kv.appendChild(el("span", "k", row[0]));
      kv.appendChild(el("span", "v", String(row[1])));
      box.appendChild(kv);
    });
  }

  function renderSceneInfo(scene) {
    var box = $("scene-info");
    if (!box) return;
    box.innerHTML = "";
    if (!scene) { box.textContent = "No scenes indexed."; return; }
    box.appendChild(el("div", null, "Acquired: " + utc(scene.t_sat)));
    box.appendChild(el("div", "mono", "Bounds: " + scene.bounds.map(function (v) { return v.toFixed(3); }).join(", ")));
    box.appendChild(el("div", null, "CRS: " + scene.crs + " · AIS: " +
      (scene.ais_mode === "real" ? "recorded MarineCadastre" : "simulated traffic")));
    if (scene.source) box.appendChild(el("div", null, scene.source));
    if (scene.notes) box.appendChild(el("div", "muted", scene.notes));
    var on = el("div", "muted", "");
    on.id = "optical-note";
    box.appendChild(on);
    loadOptical(scene);
  }

  function loadOptical(scene) {
    layerGroup.optical.clearLayers();
    state.opticalMeta = null;
    var note = $("optical-note");
    var optWrap = $("sat-optical-wrap");
    var optCb = $("sat-optical-toggle");
    var banner = $("sat-optical-banner");
    if (note) note.textContent = "";
    if (banner) { banner.hidden = true; banner.textContent = ""; }
    if (!scene) return;

    fetch("/data/optical/" + encodeURIComponent(scene.id) + ".json", { cache: "no-store" })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (m) {
        state.opticalMeta = m;
        if (!m || m.status !== "ok") {
          if (note) note.textContent = "Optical (S2): not cached for this scene.";
          if (optWrap) optWrap.hidden = true;
          if (optCb) optCb.checked = false;
          return;
        }
        L.imageOverlay(m.url, m.bounds,
          { opacity: 0.92, interactive: false, pane: "opticalPane" })
          .addTo(layerGroup.optical);
        if (optWrap) optWrap.hidden = false;
        var txt = "Optical context (Sentinel-2 L2A): acquired " + utc(m.acquired) +
          " (" + m.offset_label + ", " + m.cloud_percent + "% obscured). Context only — not used for detection.";
        if (note) note.textContent = txt;
        if (banner && optCb && optCb.checked) {
          banner.textContent = txt;
          banner.hidden = false;
        }
      })
      .catch(function () {
        if (optWrap) optWrap.hidden = true;
      });
  }

  function renderNotices(job) {
    var box = $("notices");
    var dBox = $("drawer-notices");
    var dSec = $("drawer-notes-section");
    if (box) box.innerHTML = "";
    if (dBox) dBox.innerHTML = "";

    var allNotes = [];
    if (state.health && state.health.warnings) {
      allNotes = allNotes.concat(state.health.warnings);
    }
    if (job && job.warnings) {
      allNotes = allNotes.concat(job.warnings);
    }

    if (dSec) dSec.hidden = !allNotes.length;
    if (dBox && allNotes.length) {
      allNotes.forEach(function (w) {
        var item = el("div", "notice inline", w);
        if (w.indexOf("NOT satisfied") >= 0 || w.indexOf("No cached metocean") >= 0) {
          item.className = "notice inline bad";
        } else if (w.indexOf("real recorded tracks") >= 0) {
          item.className = "notice inline ok";
        }
        dBox.appendChild(item);
      });
    }

    if (!box) return;
    // Keep the main workspace clean: surface only actionable fallback/error alerts
    // at the top. Data-coverage notes stay visible in the KPI band, Environmental
    // forcing card, Reports, and the Method, Data & System drawer.
    var critical = allNotes.filter(function (w) {
      return w.indexOf("NOT satisfied") >= 0 ||
             w.indexOf("No cached metocean") >= 0 ||
             w.indexOf("baseline") >= 0 ||
             w.indexOf("not loaded") >= 0 ||
             w.indexOf("empty") >= 0 ||
             w.indexOf("unreadable") >= 0;
    });
    critical.forEach(function (w) {
      var cls = "notice";
      if (w.indexOf("NOT satisfied") >= 0 || w.indexOf("No cached metocean") >= 0) cls += " bad";
      var row = el("div", cls + " dismissible");
      row.appendChild(el("span", null, w));
      var btn = el("button", "notice-close", "×");
      btn.type = "button";
      btn.setAttribute("aria-label", "Dismiss notice");
      btn.addEventListener("click", function () { row.remove(); });
      row.appendChild(btn);
      box.appendChild(row);
    });
  }

  // ------------------------------------------------ CASE STATE & LIFECYCLE
  function renderCase(job) {
    renderCaseHead(job);
    renderQuickStats(job);
    renderMetocean(job);
    renderSpreadChart(job);
    renderEvidence(job);
    renderReports(job);
    renderJobTables(state.jobs);
  }

  function resetRun() {
    stop();
    state.job = null;
    state.suspects = [];
    state.selected = null;
    state.selectedPolyId = null;
    state.frames = [];
    state.frameIndex = 0;

    Object.keys(layerGroup).forEach(function (k) {
      if (!KEEP_ON_RUN[k]) layerGroup[k].clearLayers();
    });
    polyLayers = {};
    trackLayers = {};

    var blanks = [
      ["detection", "No run yet. Pick a scene and run the analysis."],
      ["origin", "The hindcast has not run."],
      ["suspects", "Ranked likelihood for investigation. Not proof of discharge."],
      ["trace", "Step timings appear here after a run."]
    ];
    blanks.forEach(function (b) {
      var n = $(b[0]);
      if (!n) return;
      n.innerHTML = "";
      n.appendChild(el("div", "hint", b[1]));
    });

    var v = $("verdict");
    if (v) {
      v.innerHTML = "";
      v.appendChild(el("p", "hint", "No run yet."));
    }
    renderSatView(null);
    renderVesselList(null);
    renderVesselDetail(null);
    renderCase(null);

    var notices = $("notices");
    if (notices) notices.innerHTML = "";

    [["susp-count", ""], ["trace-total", ""], ["det-method", ""],
     ["verdict-time", ""], ["tlabel", ""]].forEach(function (kv) {
      var n = $(kv[0]);
      if (n) n.textContent = kv[1];
    });

    var slider = $("slider");
    if (slider) { slider.value = 0; slider.max = 0; slider.disabled = true; }
  }

  function showJob(job) {
    state.job = job;
    var jobSceneId = (job.input && job.input.scene_id) || (job.scene && job.scene.id);
    if (jobSceneId) {
      var found = state.scenes.filter(function (s) { return s.id === jobSceneId; })[0];
      if (found) {
        state.scene = found;
        var sel = $("scene");
        if (sel) sel.value = found.id;
        renderSceneInfo(found);
      }
    }

    clearAll();
    stop();
    drawDetection(job);
    drawDrift(job);
    var suspects = ((job.attribution || {}).suspects) || [];
    drawTracks(suspects);
    renderVerdict(job);
    renderDetection(job);
    renderOrigin(job);
    renderSuspects(job);
    renderTrace(job);
    renderNotices(job);
    renderCase(job);
    buildFrames(job);

    if (state.view === "satellite" && state.satMode === "map") fitToSar(job);
    else if (state.view === "vessels") fitToVessels(job);
    else fitToJob(job);
    applyViewMapPreset(state.view);
  }

  function loadJobById(jobId) {
    return getJSON("/api/jobs/" + encodeURIComponent(jobId)).then(function (job) {
      showJob(job);
    }).catch(function (e) {
      var box = $("notices");
      if (box) box.appendChild(el("div", "notice bad", "Could not load run: " + e.message));
    });
  }

  function loadJobsList() {
    return getJSON("/api/jobs?limit=50").then(function (list) {
      renderJobTables(list);
      return list;
    }).catch(function () { return []; });
  }

  function autoLoadLatestForScene(sceneId) {
    var hit = state.jobs.filter(function (j) { return j.scene_id === sceneId; })[0];
    if (hit) {
      return loadJobById(hit.job_id);
    }
    return Promise.resolve();
  }

  function selectScene(id) {
    var sel = $("scene");
    if (sel) sel.value = id;
    state.scene = state.scenes.filter(function (s) { return s.id === id; })[0] || null;
    resetRun();
    renderSceneInfo(state.scene);
    fitScene(state.scene);
    autoLoadLatestForScene(id);
  }

  // --------------------------------------------------- RUN / UPLOAD / PROBE
  function watchProgress(jobId, t0) {
    var steps = ["DETECT", "CHAR", "EO", "RENDER", "METOCEAN", "HINDCAST",
                 "FORECAST", "COAST", "AGE_PROXY", "AIS", "FILTER", "SCORE"];
    return setInterval(function () {
      var secs = Math.round((performance.now() - t0) / 1000);
      fetch("/api/jobs/" + jobId + "/progress", { cache: "no-store" })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (p) {
          var bt = $("busytext");
          if (!bt) return;
          if (!p || !p.running) {
            bt.textContent = "Processing · " + secs + "s";
            return;
          }
          var i = steps.indexOf(p.step) + 1;
          bt.textContent = (p.step || "Running").toLowerCase() +
            (i > 0 ? " · step " + i + " of " + steps.length : "") +
            " · " + secs + "s";
        })
        .catch(function () {});
    }, 700);
  }

  function runPipeline() {
    if (!state.scene) return;
    if (state.view === "satellite" && state.satMode !== "map") {
      setView("overview");
    } else if (state.view === "reports") {
      setView("overview");
    }
    var busy = $("busy");
    var runBtn = $("run");
    if (busy) busy.classList.add("on");
    if ($("busytext")) $("busytext").textContent = "Starting pipeline";
    if (runBtn) runBtn.disabled = true;

    var t0 = performance.now();
    var jobId = "job_ui" + Date.now().toString(36) +
                Math.random().toString(36).slice(2, 8);
    var poll = watchProgress(jobId, t0);

    postJSON("/api/run", {
      scene_id: state.scene.id,
      job_id: jobId,
      hindcast_hours: Number($("hind").value),
      forecast_hours: Number($("fore").value),
      search_radius_km: Number($("radius").value),
      origin_window_hours: Number($("window").value)
    }).then(function (job) {
      showJob(job);
      loadJobsList();
    }).catch(function (err) {
      var box = $("notices");
      if (box) {
        box.innerHTML = "";
        box.appendChild(el("div", "notice bad", "Run failed: " + err.message));
      }
    }).then(function () {
      clearInterval(poll);
      if (busy) busy.classList.remove("on");
      if (runBtn) runBtn.disabled = false;
    });
  }

  function runProbe(latlng) {
    if (state.view === "reports") setView("movement");
    var busy = $("busy");
    if (busy) busy.classList.add("on");
    if ($("busytext")) $("busytext").textContent = "Probe: drift & AIS only";
    postJSON("/api/demo/inject", {
      lat: latlng.lat,
      lon: latlng.lng,
      hindcast_hours: Number($("hind").value),
      forecast_hours: Number($("fore").value),
      radius_km: Number($("radius").value),
      window_h: Number($("window").value)
    }).then(function (job) {
      showJob(job);
      loadJobsList();
    }).catch(function (err) {
      var box = $("notices");
      if (box) box.appendChild(el("div", "notice bad", "Probe failed: " + err.message));
    }).then(function () {
      if (busy) busy.classList.remove("on");
    });
  }

  function handleUpload(file) {
    if (!file) return;
    var fd = new FormData();
    fd.append("file", file);
    var busy = $("busy");
    if (busy) busy.classList.add("on");
    if ($("busytext")) $("busytext").textContent = "Uploading GeoTIFF & detecting";
    fetch("/api/detect/upload", { method: "POST", body: fd })
      .then(function (r) {
        if (!r.ok) return r.text().then(function (t) { throw new Error(r.status + " " + t.slice(0, 300)); });
        return r.json();
      })
      .then(function (res) {
        return loadScenes().then(function () {
          if (res.scene_id) {
            var sel = $("scene");
            if (sel) sel.value = res.scene_id;
            state.scene = state.scenes.filter(function (s) { return s.id === res.scene_id; })[0] || null;
          }
          return loadJobById(res.job_id);
        }).then(function () {
          loadJobsList();
          setView("satellite");
        });
      })
      .catch(function (err) {
        var box = $("notices");
        if (box) box.appendChild(el("div", "notice bad", "Upload failed: " + err.message));
      })
      .then(function () {
        if (busy) busy.classList.remove("on");
      });
  }

  // ----------------------------------------------------------- NAVIGATION
  function setView(view) {
    if (!PAGE_TITLES[view]) view = "overview";
    state.view = view;

    Array.prototype.forEach.call(document.querySelectorAll(".nav-item"), function (btn) {
      btn.setAttribute("aria-selected", btn.dataset.view === view ? "true" : "false");
    });
    Array.prototype.forEach.call(document.querySelectorAll(".page-view"), function (sec) {
      sec.hidden = sec.dataset.view !== view;
    });
    var pt = $("page-title");
    if (pt) pt.textContent = PAGE_TITLES[view];

    // Collapse mobile nav after selection
    var sb = document.querySelector(".sidebar");
    if (sb) sb.classList.remove("open");
    var nt = $("nav-toggle");
    if (nt) nt.setAttribute("aria-expanded", "false");

    // Move shared Leaflet map stage into the active view's slot
    if (view === "overview") mountMapIn("slot-overview-map", "job");
    else if (view === "satellite" && state.satMode === "map") mountMapIn("slot-sat-map", "sar");
    else if (view === "movement") mountMapIn("slot-movement-map", "job");
    else if (view === "vessels") mountMapIn("slot-vessels-map", "vessels");

    if (view === "vessels") renderVesselList(state.job);
    if (view === "reports") {
      renderReports(state.job);
      loadJobsList();
    }
  }

  function setDrawerOpen(open) {
    var d = $("system-drawer");
    var b = $("drawer-backdrop");
    if (d) d.hidden = !open;
    if (b) b.hidden = !open;
  }

  function loadHealth() {
    return getJSON("/api/health").then(function (h) {
      state.health = h;
      renderSources(h);
      renderSysInfo(h);
      if (h.warnings && h.warnings.length) {
        var box = $("notices");
        if (box) {
          h.warnings.forEach(function (w) {
            box.appendChild(el("div", "notice", w));
          });
        }
      }
      return h;
    });
  }

  function loadScenes() {
    return getJSON("/api/scenes").then(function (list) {
      state.scenes = list || [];
      var sel = $("scene");
      if (sel) {
        sel.innerHTML = "";
        state.scenes.forEach(function (s) {
          var o = document.createElement("option");
          o.value = s.id;
          o.textContent = s.title;
          sel.appendChild(o);
        });
      }
      if (state.scenes.length) {
        state.scene = state.scenes[0];
        renderSceneInfo(state.scene);
        fitScene(state.scene);
      } else {
        var runBtn = $("run");
        if (runBtn) runBtn.disabled = true;
        renderSceneInfo(null);
      }
      return state.scenes;
    });
  }

  function tickClock() {
    var c = $("clock");
    if (c) c.textContent = "UTC " + new Date().toISOString().substring(11, 19);
  }

  function linkParams() {
    var out = {};
    (location.hash || "").replace(/^#/, "").split("&").forEach(function (pair) {
      var i = pair.indexOf("=");
      if (i > 0) out[pair.slice(0, i)] = decodeURIComponent(pair.slice(i + 1));
    });
    return out;
  }

  function wire() {
    // Primary nav
    Array.prototype.forEach.call(document.querySelectorAll(".nav-item"), function (btn) {
      btn.addEventListener("click", function () { setView(btn.dataset.view); });
    });

    // Jump buttons
    Array.prototype.forEach.call(document.querySelectorAll("[data-jump]"), function (btn) {
      btn.addEventListener("click", function () { setView(btn.dataset.jump); });
    });

    // Mobile nav toggle
    var nt = $("nav-toggle");
    if (nt) {
      nt.addEventListener("click", function () {
        var sb = document.querySelector(".sidebar");
        var open = sb.classList.toggle("open");
        nt.setAttribute("aria-expanded", open ? "true" : "false");
      });
    }

    // Scene select & run
    var scSel = $("scene");
    if (scSel) scSel.addEventListener("change", function (e) { selectScene(e.target.value); });
    var runBtn = $("run");
    if (runBtn) runBtn.addEventListener("click", runPipeline);
    var satRunBtn = $("sat-run-btn");
    if (satRunBtn) satRunBtn.addEventListener("click", runPipeline);

    // Parameters bar
    var pToggle = $("params-toggle");
    var pBar = $("params-popover");
    var pClose = $("params-close");
    if (pToggle && pBar) {
      pToggle.addEventListener("click", function () {
        pBar.hidden = !pBar.hidden;
        pToggle.setAttribute("aria-expanded", pBar.hidden ? "false" : "true");
      });
    }
    if (pClose && pBar && pToggle) {
      pClose.addEventListener("click", function () {
        pBar.hidden = true;
        pToggle.setAttribute("aria-expanded", "false");
      });
    }

    // Probe mode
    var probe = $("probe");
    if (probe) {
      probe.addEventListener("change", function (e) {
        var mp = $("map");
        if (mp) mp.classList.toggle("probing", e.target.checked);
      });
    }

    // Upload GeoTIFF
    var up = $("upload-tif");
    if (up) {
      up.addEventListener("change", function (e) {
        var f = e.target.files && e.target.files[0];
        if (f) handleUpload(f);
        e.target.value = "";
      });
    }

    // Satellite comparison controls
    Array.prototype.forEach.call(document.querySelectorAll("[data-satmode]"), function (b) {
      b.addEventListener("click", function () { setSatMode(b.dataset.satmode); });
    });
    var op = $("sat-opacity");
    if (op) op.addEventListener("input", applySatOpacity);
    var optCb = $("sat-optical-toggle");
    if (optCb) {
      optCb.addEventListener("change", function () {
        var on = optCb.checked;
        setLayerVisible("optical", on && state.view === "satellite");
        var banner = $("sat-optical-banner");
        if (banner && state.opticalMeta && state.opticalMeta.status === "ok") {
          banner.textContent = "Optical context (Sentinel-2 L2A): acquired " + utc(state.opticalMeta.acquired) +
            " (" + state.opticalMeta.offset_label + ", " + state.opticalMeta.cloud_percent +
            "% obscured). Context only — not used for detection.";
          banner.hidden = !on;
        }
      });
    }
    initSplitSlider();

    // Vessel search
    var vs = $("vsearch");
    if (vs) vs.addEventListener("input", function () { renderVesselList(state.job); });

    // Timebar controls
    var sl = $("slider");
    if (sl) {
      sl.addEventListener("input", function (e) {
        stop();
        state.frameIndex = Number(e.target.value);
        renderFrame();
      });
    }
    var playBtn = $("play");
    if (playBtn) playBtn.addEventListener("click", play);
    var endBtn = $("toEnd");
    if (endBtn) {
      endBtn.addEventListener("click", function () {
        stop();
        state.frameIndex = Math.max(0, state.frames.length - 1);
        if (sl) sl.value = state.frameIndex;
        renderFrame();
      });
    }

    // Report export buttons
    var exNote = $("ex-note"), exPdf = $("ex-pdf"), exGeo = $("ex-geo"), exJson = $("ex-json");
    if (exNote) exNote.addEventListener("click", function () {
      if (state.job) window.open("/api/report/" + encodeURIComponent(state.job.job_id), "_blank");
    });
    if (exPdf) exPdf.addEventListener("click", function () {
      if (state.job) window.open("/api/report/" + encodeURIComponent(state.job.job_id) + "/pdf", "_blank");
    });
    if (exGeo) exGeo.addEventListener("click", function () {
      if (state.job) window.open("/api/jobs/" + encodeURIComponent(state.job.job_id) + "/geojson", "_blank");
    });
    if (exJson) exJson.addEventListener("click", function () {
      if (state.job) window.open("/api/jobs/" + encodeURIComponent(state.job.job_id), "_blank");
    });

    // Method & System Drawer
    var openSys = $("open-system");
    var closeSys = $("drawer-close");
    var backdrop = $("drawer-backdrop");
    if (openSys) openSys.addEventListener("click", function () { setDrawerOpen(true); });
    if (closeSys) closeSys.addEventListener("click", function () { setDrawerOpen(false); });
    if (backdrop) backdrop.addEventListener("click", function () { setDrawerOpen(false); });
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape") setDrawerOpen(false);
    });

    // Keep the Leaflet viewport crisp after browser/tablet window resizes.
    var resizeTimer = null;
    window.addEventListener("resize", function () {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(function () {
        if (!map) return;
        map.invalidateSize({ animate: false });
      }, 150);
    });
  }

  function boot() {
    initMap();
    renderLayers();
    wire();
    tickClock();
    setInterval(tickClock, 1000);

    var q = linkParams();
    setView(q.view || "overview");

    loadHealth().catch(function (e) { console.error(e); });
    getJSON("/api/scoring").then(renderWeights).catch(function (e) { console.error(e); });

    Promise.all([loadScenes(), loadJobsList()]).then(function () {
      if (q.job && /^[A-Za-z0-9_-]+$/.test(q.job)) {
        return loadJobById(q.job);
      }
      if (state.scene) {
        return autoLoadLatestForScene(state.scene.id);
      }
    }).catch(function (e) {
      var box = $("notices");
      if (box) box.appendChild(el("div", "notice bad", "Startup error: " + e.message));
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
