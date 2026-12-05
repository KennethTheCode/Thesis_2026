import math
import re
from datetime import datetime, timezone
from typing import Literal, Optional

import bcrypt
from bson import ObjectId
from bson.errors import InvalidId
from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field, field_validator
from pymongo.errors import DuplicateKeyError, PyMongoError

from database import db
from db_schema import BARANGAYS, FACILITY_TYPES

router = APIRouter()
facilities = db["facilities"]

FacilityType = Literal[
    "hospital",
    "fire_station",
    "police_station",
    "cdrrmo",
    "ambulance_base",
    "barangay_hall",
]
BarangayType = Literal[
    "Biñan (Poblacion)", "Bungahan", "Canlalay", "Casile", "De La Paz", "Ganado",
    "Langkiwa", "Loma", "Malaban", "Malamig", "Mampalasan", "Platero",
    "San Antonio", "San Francisco (Halang)", "San Jose", "San Vicente", "Sto. Domingo",
    "Sto. Niño", "Sto. Tomas (Calabuso)", "Soro-soro", "Timbao", "Tubigan", "Zapote",
]

INCIDENT_FACILITY_MAP: dict[str, list[str]] = {
    "FIRE": ["fire_station", "cdrrmo"],
    "MEDICAL ASSISTANCE": ["ambulance_base", "hospital", "cdrrmo"],
    "AMBULANCE TRANSPORT": ["ambulance_base", "hospital", "cdrrmo"],
    "VEHICULAR": ["ambulance_base", "cdrrmo", "police_station", "hospital"],
    "FLOOD": ["cdrrmo", "fire_station"],
    "WEATHER": ["cdrrmo"],
    "EARTHQUAKE": ["cdrrmo", "fire_station", "hospital"],
    "DROWNING": ["cdrrmo", "ambulance_base", "fire_station"],
    "SHOOTING": ["police_station", "ambulance_base", "hospital"],
}

ASSIGNED_ACTIVE_STATUSES = [
    "verified",
    "dispatched",
    "assigned",
    "in_progress",
]

BINAN_LAT_MIN, BINAN_LAT_MAX = 14.25, 14.40
BINAN_LNG_MIN, BINAN_LNG_MAX = 121.02, 121.14

PHONE_RE = re.compile(r"^[0-9+\-()\s]{7,20}$")
USERNAME_RE = re.compile(r"^[a-z0-9._-]{3,40}$")


def _slugify_username(raw: str) -> str:
    """Normalize display name or username into a clean lowercase login handle."""
    normalized = (
        raw.lower()
        .replace("ñ", "n")
        .replace("Ñ", "n")
    )
    slug = re.sub(r"[^a-z0-9._-]+", "-", normalized).strip("-._")
    return slug[:40] if len(slug) >= 3 else f"facility-{slug}"


# ---------------------------------------------------------------- indexes & backfill
async def ensure_facility_indexes() -> None:
    """Called once at startup (main.py lifespan) to enforce DB-level uniqueness."""
    await facilities.create_index(
        [("name_key", 1), ("barangay", 1)],
        unique=True,
        partialFilterExpression={"status": "active"},
        name="uniq_active_facility_name_barangay",
    )
    await facilities.create_index(
        [("username", 1)],
        unique=True,
        partialFilterExpression={"status": "active", "username": {"$type": "string"}},
        name="uniq_active_facility_username",
    )
    await facilities.create_index(
        [("coord_key", 1)],
        unique=True,
        partialFilterExpression={"status": "active"},
        name="uniq_active_facility_coords",
    )
    await facilities.create_index([("location", "2dsphere")])


async def ensure_facility_passkeys() -> None:
    """Backfill username, default passkey_hash ('Facility123'), personnel, and active_requests."""
    default_hash = bcrypt.hashpw(b"Facility123", bcrypt.gensalt()).decode("utf-8")
    await facilities.update_many(
        {"passkey_hash": {"$exists": False}},
        {"$set": {"passkey_hash": default_hash}},
    )
    await facilities.update_many(
        {"total_personnel": {"$exists": False}},
        {"$set": {"total_personnel": 10, "available_personnel": 10}},
    )
    await facilities.update_many(
        {"active_requests": {"$exists": False}},
        {"$set": {"active_requests": 0}},
    )

    # Backfill unique usernames for existing facilities missing one
    existing_usernames: set[str] = set()
    async for doc in facilities.find({"username": {"$type": "string"}}, {"username": 1}):
        existing_usernames.add(doc["username"].lower())

    async for doc in facilities.find({"$or": [{"username": {"$exists": False}}, {"username": ""}]}):
        base = _slugify_username(doc.get("name", "facility"))
        candidate = base
        counter = 2
        while candidate in existing_usernames:
            candidate = f"{base[:35]}-{counter}"
            counter += 1
        existing_usernames.add(candidate)
        await facilities.update_one({"_id": doc["_id"]}, {"$set": {"username": candidate}})


# ---------------------------------------------------------------- live workload & geospatial helpers
async def get_live_facility_request_counts(
    exclude_incident_id: Optional[str] = None,
) -> tuple[dict[str, int], dict[str, int]]:
    query: dict = {
        "status": {"$in": ASSIGNED_ACTIVE_STATUSES},
        "assigned_facility": {"$ne": None},
    }
    if exclude_incident_id:
        try:
            query["_id"] = {"$ne": ObjectId(exclude_incident_id)}
        except (InvalidId, TypeError):
            pass

    counts_by_id: dict[str, int] = {}
    counts_by_name: dict[str, int] = {}

    async for inc in db["incidents"].find(query, {"assigned_facility": 1}):
        af = inc.get("assigned_facility") or {}
        if not isinstance(af, dict):
            continue
        fid = str(af.get("id") or af.get("_id") or "").strip()
        fname = (af.get("name") or "").strip().lower()
        if fid:
            counts_by_id[fid] = counts_by_id.get(fid, 0) + 1
        if fname:
            counts_by_name[fname] = counts_by_name.get(fname, 0) + 1

    return counts_by_id, counts_by_name


def haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    r = 6371.0
    phi1, phi2 = math.radians(lat1), math.radians(lat2)
    dphi = math.radians(lat2 - lat1)
    dlambda = math.radians(lon2 - lon1)
    a = math.sin(dphi / 2) ** 2 + math.cos(phi1) * math.cos(phi2) * math.sin(dlambda / 2) ** 2
    return 2 * r * math.atan2(math.sqrt(a), math.sqrt(1 - a))


def calculate_acceptance_probability(
    distance_km: float,
    active_requests: int,
    available_personnel: int,
    total_personnel: int,
) -> tuple[int, dict]:
    distance_score = math.exp(-max(0.0, distance_km) / 4.5)
    load_score = 1.0 / (1.0 + max(0, active_requests) * 0.45)

    safe_total = max(1, total_personnel)
    effective_available = max(0, min(available_personnel, safe_total))
    personnel_ratio = effective_available / safe_total
    personnel_score = 0.15 if effective_available == 0 else (0.35 + 0.65 * personnel_ratio)

    raw_prob = (0.40 * distance_score) + (0.35 * load_score) + (0.25 * personnel_score)
    probability_pct = max(5, min(99, round(raw_prob * 100)))

    return probability_pct, {
        "distance_factor": round(distance_score * 100),
        "workload_factor": round(load_score * 100),
        "personnel_factor": round(personnel_score * 100),
    }


async def find_closest_facilities(
    sos_lat: float,
    sos_lng: float,
    incident_type: str = "MEDICAL ASSISTANCE",
    top_k: int = 3,
    exclude_incident_id: Optional[str] = None,
) -> list[dict]:
    allowed_types = INCIDENT_FACILITY_MAP.get((incident_type or "").strip().upper(), [])
    active_docs = await facilities.find({"status": "active"}).to_list(length=500)
    if not active_docs:
        return []

    capable_docs = [d for d in active_docs if d.get("facility_type") in allowed_types]
    candidates = capable_docs if capable_docs else active_docs

    active_counts_by_id, active_counts_by_name = await get_live_facility_request_counts(
        exclude_incident_id=exclude_incident_id
    )

    ranked = []
    for doc in candidates:
        fac_id = str(doc["_id"])
        coords = (doc.get("location") or {}).get("coordinates") or [121.0803, 14.3396]
        f_lng, f_lat = float(coords[0]), float(coords[1])
        dist_km = haversine_km(sos_lat, sos_lng, f_lat, f_lng)

        active_requests = max(
            active_counts_by_id.get(fac_id, 0),
            active_counts_by_name.get(doc["name"].strip().lower(), 0),
        )

        total_personnel = int(doc.get("total_personnel", 10))
        available_personnel = int(doc.get("available_personnel", total_personnel))

        acceptance_pct, score_breakdown = calculate_acceptance_probability(
            distance_km=dist_km,
            active_requests=active_requests,
            available_personnel=available_personnel,
            total_personnel=total_personnel,
        )

        ranked.append({
            "id": fac_id,
            "name": doc["name"],
            "username": doc.get("username", ""),
            "facility_type": doc["facility_type"],
            "address": doc.get("address", ""),
            "barangay": doc.get("barangay", ""),
            "contact_number": doc.get("contact_number", ""),
            "latitude": f_lat,
            "longitude": f_lng,
            "distance_km": round(dist_km, 3),
            "distance_meters": round(dist_km * 1000),
            "eta_minutes": max(1, round((dist_km / 30.0) * 60)),
            "capability_matched": doc.get("facility_type") in allowed_types,
            "active_requests": active_requests,
            "available_personnel": available_personnel,
            "total_personnel": total_personnel,
            "acceptance_probability": acceptance_pct,
            "score_breakdown": score_breakdown,
        })

    ranked.sort(key=lambda item: item["distance_km"])
    top_closest = ranked[:top_k]

    if top_closest:
        best = max(top_closest, key=lambda item: (item["acceptance_probability"], -item["distance_km"]))
        for item in top_closest:
            item["is_recommended"] = item["id"] == best["id"]

    return top_closest


# ---------------------------------------------------------------- schemas
class FacilityLoginIn(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)

    username: str = Field(min_length=2, max_length=60)
    passkey: str = Field(min_length=1, max_length=128)


class FacilityIn(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)

    name: str = Field(min_length=3, max_length=100)
    username: str = Field(min_length=3, max_length=40)
    facility_type: FacilityType
    address: str = Field(min_length=5, max_length=200)
    barangay: BarangayType
    contact_number: str
    latitude: float = Field(ge=BINAN_LAT_MIN, le=BINAN_LAT_MAX)
    longitude: float = Field(ge=BINAN_LNG_MIN, le=BINAN_LNG_MAX)
    passkey: str = Field(default="Facility123", min_length=4, max_length=128)
    total_personnel: int = Field(default=10, ge=1, le=500)
    available_personnel: Optional[int] = Field(default=None, ge=0, le=500)
    active_requests: int = Field(default=0, ge=0, le=500)

    @field_validator("name")
    @classmethod
    def clean_name(cls, v: str) -> str:
        cleaned = re.sub(r"\s+", " ", v).strip()
        if len(cleaned) < 3:
            raise ValueError("Name must be at least 3 characters.")
        return cleaned

    @field_validator("username")
    @classmethod
    def clean_username(cls, v: str) -> str:
        normalized = v.strip().lower()
        if not USERNAME_RE.match(normalized):
            raise ValueError(
                "Facility username must be 3-40 lowercase characters (letters, numbers, ., _, -)."
            )
        return normalized

    @field_validator("contact_number")
    @classmethod
    def check_phone(cls, v: str) -> str:
        if not PHONE_RE.match(v):
            raise ValueError("Contact number must be 7-20 digits ( +, -, (), spaces allowed ).")
        return v


class FacilityUpdate(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)

    name: Optional[str] = Field(default=None, min_length=3, max_length=100)
    username: Optional[str] = Field(default=None, min_length=3, max_length=40)
    facility_type: Optional[FacilityType] = None
    address: Optional[str] = Field(default=None, min_length=5, max_length=200)
    barangay: Optional[BarangayType] = None
    contact_number: Optional[str] = None
    latitude: Optional[float] = Field(default=None, ge=BINAN_LAT_MIN, le=BINAN_LAT_MAX)
    longitude: Optional[float] = Field(default=None, ge=BINAN_LNG_MIN, le=BINAN_LNG_MAX)
    status: Optional[Literal["active", "archived"]] = None
    passkey: Optional[str] = Field(default=None, min_length=4, max_length=128)
    total_personnel: Optional[int] = Field(default=None, ge=1, le=500)
    available_personnel: Optional[int] = Field(default=None, ge=0, le=500)
    active_requests: Optional[int] = Field(default=None, ge=0, le=500)

    @field_validator("username")
    @classmethod
    def clean_username(cls, v: Optional[str]) -> Optional[str]:
        if v is None:
            return None
        normalized = v.strip().lower()
        if not USERNAME_RE.match(normalized):
            raise ValueError(
                "Facility username must be 3-40 lowercase characters (letters, numbers, ., _, -)."
            )
        return normalized

    @field_validator("contact_number")
    @classmethod
    def check_phone(cls, v: Optional[str]) -> Optional[str]:
        if v is not None and not PHONE_RE.match(v):
            raise ValueError("Contact number must be 7-20 digits ( +, -, (), spaces allowed ).")
        return v


# ---------------------------------------------------------------- helpers
def _oid(id_str: str) -> ObjectId:
    try:
        return ObjectId(id_str)
    except (InvalidId, TypeError):
        raise HTTPException(status_code=400, detail="Invalid facility ID.")


def _serialize(doc: dict) -> dict:
    coords = (doc.get("location") or {}).get("coordinates") or [None, None]
    total_p = int(doc.get("total_personnel", 10))
    avail_p = int(doc.get("available_personnel", total_p))
    active_req = int(doc.get("active_requests", 0))
    return {
        "id": str(doc["_id"]),
        "name": doc["name"],
        "username": doc.get("username", ""),
        "facility_type": doc["facility_type"],
        "address": doc["address"],
        "barangay": doc["barangay"],
        "contact_number": doc["contact_number"],
        "longitude": coords[0],
        "latitude": coords[1],
        "total_personnel": total_p,
        "available_personnel": avail_p,
        "active_requests": active_req,
        "status": doc.get("status", "active"),
        "created_at": doc.get("created_at"),
        "updated_at": doc.get("updated_at"),
    }


def _coord_key(lng: float, lat: float) -> str:
    return f"{lng:.5f},{lat:.5f}"


# ---------------------------------------------------------------- endpoints
@router.post("/login")
async def login_facility(payload: FacilityLoginIn):
    """Authenticate an individual emergency facility using its unique facility username & passkey."""
    login_key = payload.username.strip().lower()
    doc = await facilities.find_one(
        {
            "status": "active",
            "$or": [
                {"username": login_key},
                {"name_key": login_key},
            ],
        }
    )
    if not doc:
        raise HTTPException(status_code=401, detail="Invalid facility username or passkey.")

    stored_hash = doc.get("passkey_hash") or ""
    if not stored_hash or not bcrypt.checkpw(
        payload.passkey.encode("utf-8"), stored_hash.encode("utf-8")
    ):
        raise HTTPException(status_code=401, detail="Invalid facility username or passkey.")

    counts_by_id, counts_by_name = await get_live_facility_request_counts()
    serialized = _serialize(doc)
    serialized["active_requests"] = max(
        counts_by_id.get(serialized["id"], 0),
        counts_by_name.get(serialized["name"].strip().lower(), 0),
    )
    serialized["role"] = "facility"
    return serialized


@router.get("/meta")
async def get_facility_meta():
    return {
        "facility_types": FACILITY_TYPES,
        "barangays": BARANGAYS,
        "bounds": {
            "lat": [BINAN_LAT_MIN, BINAN_LAT_MAX],
            "lng": [BINAN_LNG_MIN, BINAN_LNG_MAX],
        },
    }


@router.get("/nearest")
async def get_nearest_facilities(
    latitude: float = Query(..., ge=-90, le=90),
    longitude: float = Query(..., ge=-180, le=180),
    incident_type: str = Query(default="MEDICAL ASSISTANCE"),
    top_k: int = Query(default=3, ge=1, le=10),
    exclude_incident_id: Optional[str] = Query(default=None),
):
    matches = await find_closest_facilities(
        sos_lat=latitude,
        sos_lng=longitude,
        incident_type=incident_type,
        top_k=top_k,
        exclude_incident_id=exclude_incident_id,
    )
    recommended = next((m for m in matches if m.get("is_recommended")), matches[0] if matches else None)
    return {
        "nearest_facility": matches[0] if matches else None,
        "recommended_facility": recommended,
        "candidates": matches,
    }


@router.get("/")
async def list_facilities(
    status_filter: Literal["active", "archived", "all"] = Query("active", alias="status"),
    facility_type: Optional[FacilityType] = None,
    barangay: Optional[BarangayType] = None,
    q: Optional[str] = Query(None, max_length=80),
):
    query: dict = {}
    if status_filter != "all":
        query["status"] = status_filter
    if facility_type:
        query["facility_type"] = facility_type
    if barangay:
        query["barangay"] = barangay
    if q:
        rx = {"$regex": re.escape(q.strip()), "$options": "i"}
        query["$or"] = [{"name": rx}, {"username": rx}, {"address": rx}, {"barangay": rx}]

    docs = await facilities.find(query).sort("name", 1).to_list(length=500)
    counts_by_id, counts_by_name = await get_live_facility_request_counts()

    results = []
    for d in docs:
        item = _serialize(d)
        item["active_requests"] = max(
            counts_by_id.get(item["id"], 0),
            counts_by_name.get(item["name"].strip().lower(), 0),
        )
        results.append(item)
    return results


@router.get("/map")
async def list_map_facilities():
    docs = await facilities.find({"status": "active"}).to_list(length=500)
    counts_by_id, counts_by_name = await get_live_facility_request_counts()

    results = []
    for d in docs:
        item = _serialize(d)
        item["active_requests"] = max(
            counts_by_id.get(item["id"], 0),
            counts_by_name.get(item["name"].strip().lower(), 0),
        )
        results.append(item)
    return results


@router.post("/", status_code=201)
async def create_facility(payload: FacilityIn):
    now = datetime.now(timezone.utc)
    passkey_plain = (payload.passkey or "Facility123").strip()
    passkey_hash = bcrypt.hashpw(passkey_plain.encode("utf-8"), bcrypt.gensalt()).decode("utf-8")
    avail_personnel = (
        payload.available_personnel
        if payload.available_personnel is not None
        else payload.total_personnel
    )

    doc = {
        "name": payload.name,
        "name_key": payload.name.lower(),
        "username": payload.username,
        "facility_type": payload.facility_type,
        "address": payload.address,
        "barangay": payload.barangay,
        "contact_number": payload.contact_number,
        "passkey_hash": passkey_hash,
        "total_personnel": payload.total_personnel,
        "available_personnel": min(avail_personnel, payload.total_personnel),
        "active_requests": 0,
        "location": {
            "type": "Point",
            "coordinates": [payload.longitude, payload.latitude],
        },
        "coord_key": _coord_key(payload.longitude, payload.latitude),
        "status": "active",
        "created_at": now,
    }
    try:
        res = await facilities.insert_one(doc)
    except DuplicateKeyError as e:
        msg = str(e)
        if "uniq_active_facility_username" in msg:
            raise HTTPException(
                status_code=409,
                detail=f"Facility username '{payload.username}' is already taken.",
            )
        if "uniq_active_facility_coords" in msg:
            raise HTTPException(
                status_code=409,
                detail="Another active facility already exists at those exact coordinates.",
            )
        raise HTTPException(
            status_code=409,
            detail=f"An active facility named '{payload.name}' already exists in {payload.barangay}.",
        )
    except PyMongoError:
        raise HTTPException(status_code=503, detail="Database error while saving facility.")

    doc["_id"] = res.inserted_id
    return _serialize(doc)


@router.patch("/{facility_id}")
async def update_facility(facility_id: str, payload: FacilityUpdate):
    oid = _oid(facility_id)
    existing = await facilities.find_one({"_id": oid})
    if not existing:
        raise HTTPException(status_code=404, detail="Facility not found.")

    updates: dict = {}
    data = payload.model_dump(exclude_unset=True)

    if "name" in data:
        updates["name"] = re.sub(r"\s+", " ", data["name"]).strip()
        updates["name_key"] = updates["name"].lower()
    if "username" in data:
        updates["username"] = data["username"]
    if "facility_type" in data:
        updates["facility_type"] = data["facility_type"]
    if "address" in data:
        updates["address"] = data["address"]
    if "barangay" in data:
        updates["barangay"] = data["barangay"]
    if "contact_number" in data:
        updates["contact_number"] = data["contact_number"]
    if "status" in data:
        updates["status"] = data["status"]
    if "total_personnel" in data:
        updates["total_personnel"] = data["total_personnel"]
    if "available_personnel" in data:
        updates["available_personnel"] = data["available_personnel"]
    if "active_requests" in data:
        updates["active_requests"] = data["active_requests"]
    if data.get("passkey"):
        updates["passkey_hash"] = bcrypt.hashpw(
            data["passkey"].strip().encode("utf-8"),
            bcrypt.gensalt(),
        ).decode("utf-8")

    if "latitude" in data or "longitude" in data:
        cur_lng, cur_lat = existing["location"]["coordinates"]
        new_lat = data.get("latitude", cur_lat)
        new_lng = data.get("longitude", cur_lng)
        updates["location"] = {"type": "Point", "coordinates": [new_lng, new_lat]}
        updates["coord_key"] = _coord_key(new_lng, new_lat)

    if not updates:
        return _serialize(existing)

    updates["updated_at"] = datetime.now(timezone.utc)
    try:
        await facilities.update_one({"_id": oid}, {"$set": updates})
    except DuplicateKeyError as e:
        if "uniq_active_facility_username" in str(e):
            raise HTTPException(
                status_code=409,
                detail=f"Facility username '{updates.get('username')}' is already in use.",
            )
        raise HTTPException(
            status_code=409,
            detail="Update conflicts with an existing active facility's name or coordinates.",
        )

    fresh = await facilities.find_one({"_id": oid})
    return _serialize(fresh)


@router.delete("/{facility_id}")
async def archive_facility(facility_id: str):
    oid = _oid(facility_id)
    res = await facilities.update_one(
        {"_id": oid, "status": "active"},
        {"$set": {"status": "archived", "updated_at": datetime.now(timezone.utc)}},
    )
    if res.matched_count == 0:
        raise HTTPException(status_code=404, detail="Active facility not found.")
    return {"archived": True, "id": facility_id}


@router.post("/{facility_id}/restore")
@router.patch("/{facility_id}/restore")
async def restore_facility(facility_id: str):
    oid = _oid(facility_id)
    res = await facilities.update_one(
        {"_id": oid, "status": "archived"},
        {"$set": {"status": "active", "updated_at": datetime.now(timezone.utc)}},
    )
    if res.matched_count == 0:
        raise HTTPException(status_code=404, detail="Archived facility not found.")
    fresh = await facilities.find_one({"_id": oid})
    return _serialize(fresh)