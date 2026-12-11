#!/usr/bin/env python3
"""
Fetches real geospatial ski trails (piste:type=downhill) and lifts (aerialway=*)
from the OpenStreetMap 0.6 JSON API for Banff National Park's SkiBig3 resorts
(Banff Sunshine Village, Lake Louise Ski Resort, Mt. Norquay) and writes
compact, densified GeoJSON files (plus station endpoints) to public/geojson/<resort>.geojson.
"""

import json
import math
import os
import re
import sys
import unicodedata
import urllib.request

RESORTS = {
    "sunshine": {
        "name": "Banff Sunshine Village",
        "bbox": (-115.812, 51.060, -115.745, 51.125),
    },
    "lakelouise": {
        "name": "Lake Louise Ski Resort",
        "bbox": (-116.195, 51.425, -116.085, 51.495),
    },
    "norquay": {
        "name": "Mt. Norquay",
        "bbox": (-115.620, 51.190, -115.585, 51.218),
    },
    "bluemountain": {
        "name": "Blue Mountain Resort",
        "bbox": (-80.3335, 44.4870, -80.2980, 44.5112),
        # Exclude neighboring private Toronto Ski Club / Craigleith north-west of Weider Express
        "max_lat": 44.5109,
    },
    "mslm": {
        "name": "Mount St. Louis Moonstone",
        "bbox": (-79.6800, 44.6150, -79.6450, 44.6400),
    },
    "horseshoe": {
        "name": "Horseshoe Valley Resort",
        # Tightened west edge (-79.6795) excludes private Heights of Horseshoe club next door
        "bbox": (-79.6795, 44.5410, -79.6640, 44.5540),
    },
    "gleneden": {
        "name": "Glen Eden",
        "bbox": (-79.9480, 43.4960, -79.9280, 43.5120),
    },
    # Quebec & Laurentians
    "tremblant": {
        "name": "Mont-Tremblant",
        "bbox": (-74.6020, 46.1980, -74.5380, 46.2380),
        "tiles": (2, 2),
    },
    "msa": {
        "name": "Mont-Sainte-Anne",
        "bbox": (-70.9300, 47.0620, -70.8750, 47.1050),
    },
    "lemassif": {
        "name": "Le Massif de Charlevoix",
        "bbox": (-70.6250, 47.2620, -70.5650, 47.3050),
    },
    "bromont": {
        "name": "Bromont, montagne d'expériences",
        "bbox": (-72.6800, 45.2720, -72.6250, 45.3100),
    },
    # BC: Whistler & Powder Highway
    "whistler": {
        "name": "Whistler Blackcomb",
        "bbox": (-123.0150, 50.0550, -122.8700, 50.1320),
        "tiles": (3, 3),
        "densify_step_m": 45.0,
    },
    "revelstoke": {
        "name": "Revelstoke Mountain Resort",
        "bbox": (-118.1750, 50.9450, -118.0800, 50.9900),
    },
    "kickinghorse": {
        "name": "Kicking Horse Mountain Resort",
        "bbox": (-117.1050, 51.2750, -117.0250, 51.3200),
    },
    "bigwhite": {
        "name": "Big White Ski Resort",
        "bbox": (-118.9850, 49.6980, -118.8950, 49.7520),
    },
}

EXCLUDED_AERIALWAYS = {"pylon", "station", "goods", "zip_line", "canopy", "rope_tow_unused"}

# Disambiguate generic OSM carpet/lift names by OSM way ID so live status matches 1:1
LIFT_NAME_OVERRIDES = {
    258174501: "Mitey Mite Conveyor",       # Sunshine Strawberry base learning carpet
    258178409: "Tiny Tigers Conveyor",      # Sunshine Village kids carpet
    258181309: "Sunny Side Magic Carpet",   # Lake Louise main learning carpet
    474516938: "Kids Magic Carpet",         # Lake Louise secondary carpet
    1326513050: "Sunny Tube Carpet",        # Lake Louise tube park carpet
    # Mount St. Louis Moonstone official lift names
    205687388: "Promenade Express",
    205687389: "Adventure 8",
    205687391: "Kinder A",
    205687396: "Josl Huter Express",
    205687397: "Summit Express",
    1385977464: "Elfriede Huter Express",
    # Horseshoe Valley official lift names
    257961134: "Double Chair",
    1019743659: "Snow School Express",
    1132614105: "Tube Park Carpet",
}


def seg_dist_m(c1, c2):
    r = 6371000.0
    lon1, lat1 = math.radians(c1[0]), math.radians(c1[1])
    lon2, lat2 = math.radians(c2[0]), math.radians(c2[1])
    dlon = lon2 - lon1
    dlat = lat2 - lat1
    a = math.sin(dlat / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin(dlon / 2) ** 2
    return 2 * r * math.asin(min(1.0, math.sqrt(a)))


def haversine_m(coords):
    total = 0.0
    for i in range(1, len(coords)):
        total += seg_dist_m(coords[i - 1], coords[i])
    return round(total)


def densify_coords(coords, max_step_m=25.0):
    """Subdivide long segments so 3D terrain draping hugs the DEM mesh accurately."""
    if len(coords) < 2:
        return coords
    out = [coords[0]]
    for i in range(1, len(coords)):
        p1, p2 = coords[i - 1], coords[i]
        d = seg_dist_m(p1, p2)
        if d > max_step_m:
            steps = int(math.ceil(d / max_step_m))
            for k in range(1, steps):
                t = k / steps
                out.append((
                    round(p1[0] + (p2[0] - p1[0]) * t, 6),
                    round(p1[1] + (p2[1] - p1[1]) * t, 6),
                ))
        out.append(p2)
    return out


def strip_accents(s):
    return "".join(c for c in unicodedata.normalize("NFD", s) if unicodedata.category(c) != "Mn")


def norm_name(s):
    if not s:
        return ""
    raw = strip_accents(s).lower().replace("&amp;", "and").replace("&", "and").replace("&#039;", "").replace("'", "").replace("’", "")
    stripped = re.sub(
        r"\b(\d+\s*person|quad|quadruple|sextuple|triple|chairlift|chair|express|xpress|high speed|six pack|luxury|fixed grip|conveyor|carpet|gondola|gondolas|telecabine|telecabines|telesiege|teleski|tapis|magique|platter|t-bar|lift|the|ii|i)\b",
        " ",
        raw,
    )
    stripped = re.sub(r"[^a-z0-9]+", "", stripped)
    if len(stripped) >= 2:
        return stripped
    return re.sub(r"[^a-z0-9]+", "", re.sub(r"\b(the|ii|i)\b", " ", raw))


def map_difficulty(raw, name=""):
    r = (raw or "").lower().strip()
    if r in ("novice", "easy"):
        return "green"
    if r in ("intermediate",):
        return "blue"
    if r in ("advanced",):
        return "black"
    if r in ("expert", "freeride", "extreme"):
        return "double-black"
    nl = strip_accents(name or "").lower()
    if any(k in nl for k in ("chute", "couloir", "delirium", "wild west", "cliff", "sous-bois")):
        return "double-black"
    if any(k in nl for k in ("easy", "green", "meadow", "sundance", "dell", "debutant", "pente-ecole")):
        return "green"
    return "blue"


def fetch_osm_elements(cfg):
    w, s, e, n = cfg["bbox"]
    cols, rows = cfg.get("tiles", (1, 1))
    dw = (e - w) / cols
    dh = (n - s) / rows
    nodes = {}
    ways = {}
    for c in range(cols):
        for r in range(rows):
            tw, ts, te, tn = w + c * dw, s + r * dh, w + (c + 1) * dw, s + (r + 1) * dh
            url = f"https://api.openstreetmap.org/api/0.6/map.json?bbox={tw:.5f},{ts:.5f},{te:.5f},{tn:.5f}"
            req = urllib.request.Request(url, headers={"User-Agent": "PowderlineSkiApp/1.0"})
            raw = json.loads(urllib.request.urlopen(req, timeout=25).read().decode("utf-8"))
            for el in raw.get("elements", []):
                if el.get("type") == "node":
                    nodes[el["id"]] = (round(el["lon"], 6), round(el["lat"], 6))
                elif el.get("type") == "way":
                    ways[el["id"]] = el
    return nodes, list(ways.values())


def build_geojson(resort_id, cfg):
    nodes, ways = fetch_osm_elements(cfg)
    trail_step = cfg.get("densify_step_m", 30.0)
    lift_step = cfg.get("densify_step_m", 25.0)

    features = []
    trail_count = 0
    lift_count = 0

    for el in ways:
        tags = el.get("tags") or {}
        node_ids = el.get("nodes") or []
        raw_coords = [nodes[nid] for nid in node_ids if nid in nodes]
        if len(raw_coords) < 2:
            continue
        if "max_lat" in cfg:
            avg_lat = sum(c[1] for c in raw_coords) / len(raw_coords)
            if avg_lat > cfg["max_lat"]:
                continue

        # 1. Ski Trails (downhill + terrain park)
        piste_type = tags.get("piste:type")
        if piste_type in ("downhill", "playground", "snow_park"):
            name = tags.get("name") or tags.get("piste:name") or tags.get("ref") or ""
            raw_diff = tags.get("piste:difficulty", "")
            diff = map_difficulty(raw_diff, name)
            grooming = tags.get("piste:grooming", "")
            gladed = (
                tags.get("piste:gladed") == "yes"
                or "glade" in name.lower()
                or "trees" in name.lower()
                or "sous-bois" in name.lower()
            )
            coords = densify_coords(raw_coords, max_step_m=trail_step)
            features.append(
                {
                    "type": "Feature",
                    "id": int(el["id"]),
                    "properties": {
                        "osmId": el["id"],
                        "featureType": "trail",
                        "resortId": resort_id,
                        "name": name or "Connector Trail",
                        "isUnnamed": not bool(name),
                        "normName": norm_name(name),
                        "difficulty": diff,
                        "rawDifficulty": raw_diff or "intermediate",
                        "pisteType": piste_type,
                        "groomingTag": grooming,
                        "gladed": gladed,
                        "ref": tags.get("ref", ""),
                        "lengthMeters": haversine_m(raw_coords),
                    },
                    "geometry": {
                        "type": "LineString",
                        "coordinates": coords,
                    },
                }
            )
            trail_count += 1
            continue

        # 2. Ski Lifts (aerialways)
        aerialway = tags.get("aerialway")
        if aerialway and aerialway not in EXCLUDED_AERIALWAYS:
            if tags.get("abandoned") == "yes" or tags.get("disused") == "yes":
                continue
            name = LIFT_NAME_OVERRIDES.get(el["id"]) or tags.get("name") or f"{aerialway.replace('_', ' ').title()}"
            coords = densify_coords(raw_coords, max_step_m=lift_step)
            nkey = norm_name(name)
            features.append(
                {
                    "type": "Feature",
                    "id": int(el["id"]),
                    "properties": {
                        "osmId": el["id"],
                        "featureType": "lift",
                        "resortId": resort_id,
                        "name": name,
                        "normName": nkey,
                        "liftType": aerialway,
                        "occupancy": tags.get("aerialway:occupancy", ""),
                        "detachable": tags.get("aerialway:detachable") == "yes",
                        "bubble": tags.get("aerialway:bubble") == "yes",
                        "heated": tags.get("aerialway:heating") == "yes",
                        "lengthMeters": haversine_m(raw_coords),
                    },
                    "geometry": {
                        "type": "LineString",
                        "coordinates": coords,
                    },
                }
            )
            # Also add Base & Summit station point features for crisp visual anchoring
            for idx_pt, station_role in ((0, "base"), (-1, "top")):
                features.append(
                    {
                        "type": "Feature",
                        "properties": {
                            "featureType": "lift-station",
                            "stationRole": station_role,
                            "name": name,
                            "normName": nkey,
                            "liftType": aerialway,
                        },
                        "geometry": {
                            "type": "Point",
                            "coordinates": raw_coords[idx_pt],
                        },
                    }
                )
            lift_count += 1

    out_dir = os.path.join(os.path.dirname(__file__), "..", "public", "geojson")
    os.makedirs(out_dir, exist_ok=True)
    out_path = os.path.join(out_dir, f"{resort_id}.geojson")
    fc = {
        "type": "FeatureCollection",
        "metadata": {
            "resortId": resort_id,
            "resortName": cfg["name"],
            "trailSegments": trail_count,
            "lifts": lift_count,
        },
        "features": features,
    }
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(fc, f, ensure_ascii=False, separators=(",", ":"))
    size_kb = os.path.getsize(out_path) / 1024
    print(f"[{resort_id}] Saved {trail_count} trail segments & {lift_count} lifts -> {out_path} ({size_kb:.1f} KB)")


if __name__ == "__main__":
    targets = sys.argv[1:] if len(sys.argv) > 1 else list(RESORTS.keys())
    for rid in targets:
        if rid in RESORTS:
            build_geojson(rid, RESORTS[rid])

