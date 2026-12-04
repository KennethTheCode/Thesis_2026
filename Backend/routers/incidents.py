import csv
import io
import json
import math
import uuid
from datetime import datetime, timezone
from typing import Any, List, Optional

from bson import ObjectId
from fastapi import (
    APIRouter,
    File,
    HTTPException,
    Query,
    UploadFile,
    WebSocket,
    WebSocketDisconnect,
)
from fastapi.responses import StreamingResponse
from motor.motor_asyncio import AsyncIOMotorGridFSBucket
from pydantic import BaseModel, Field

from database import db
from db_schema import BARANGAYS, INCIDENT_TYPES, PRIORITIES
from routers.decision_tree import (
    retrain_decision_tree_from_csv,
    score_live_sos_risk,
)
from routers.facility import find_closest_facilities

router = APIRouter()

# GridFS bucket for SOS voice recordings
voicemail_bucket = AsyncIOMotorGridFSBucket(db, bucket_name="sos_voicemails")

BARANGAY_CENTROIDS = {
    "Biñan (Poblacion)": (14.3396, 121.0803, "Biñan City Plaza / Poblacion Center"),
    "Bungahan": (14.3012, 121.0819, "Bungahan Barangay Road"),
    "Canlalay": (14.3469, 121.0764, "Canlalay Manila South Road"),
    "Casile": (14.3372, 121.0912, "Casile Shoreline Zone"),
    "De La Paz": (14.3547, 121.0868, "De La Paz Coastal Road"),
    "Ganado": (14.286388, 121.083155, "Ganado Barangay Road"),
    "Langkiwa": (14.295957, 121.057463, "Langkiwa Barangay Road"),
    "Loma": (14.2921, 121.0648, "Loma Industrial Access Road"),
    "Malaban": (14.348201, 121.089379, "Malaban Lakeside Center"),
    "Malamig": (14.2798, 121.0785, "Malamig SLEX / Industrial Corridor"),
    "Mampalasan": (14.2875, 121.0749, "Mampalasan / LIIP Industrial Zone"),
    "Platero": (14.3532, 121.0731, "Platero National Highway"),
    "San Antonio": (14.3318, 121.0846, "San Antonio National Highway Corridor"),
    "San Francisco (Halang)": (14.3105, 121.0694, "San Francisco (Halang) Road"),
    "San Jose": (14.3418, 121.0854, "San Jose Lakeside District"),
    "San Vicente": (14.3364, 121.0772, "San Vicente Commercial District"),
    "Sto. Domingo": (14.3122, 121.0765, "Sto. Domingo Barangay Center"),
    "Sto. Niño": (14.3274, 121.0738, "Sto. Niño Barangay Road"),
    "Sto. Tomas (Calabuso)": (14.3168, 121.0642, "Sto. Tomas Barangay Center"),
    "Soro-soro": (14.3038, 121.0721, "Soro-soro Barangay Road"),
    "Timbao": (14.2834, 121.0635, "Timbao Barangay Center"),
    "Tubigan": (14.3249, 121.0795, "Tubigan Highway Junction"),
    "Zapote": (14.320307, 121.082189, "Zapote / Alonte Sports Arena Complex"),
}

ALLOWED_TICKET_STATUSES = [
    "open",
    "in_progress",
    "assigned",
    "en_route",
    "on_scene",
    "resolved",
    "closed",
    "rejected",
]

ACTIVE_TICKET_STATUSES = [
    "open",
    "in_progress",
    "assigned",
    "en_route",
    "on_scene",
]


# ---------------------------------------------------------------------------
# WebSocket Connection Manager for Real-Time SOS & Dispatch Sync
# ---------------------------------------------------------------------------
class IncidentConnectionManager:
    def __init__(self):
        self.active_connections: List[WebSocket] = []

    async def connect(self, websocket: WebSocket):
        await websocket.accept()
        self.active_connections.append(websocket)

    def disconnect(self, websocket: WebSocket):
        if websocket in self.active_connections:
            self.active_connections.remove(websocket)

    async def broadcast(self, message: dict):
        dead_connections = []
        for connection in self.active_connections:
            try:
                await connection.send_json(message)
            except Exception:
                dead_connections.append(connection)
        for conn in dead_connections:
            self.disconnect(conn)


ws_manager = IncidentConnectionManager()


# ---------------------------------------------------------------------------
# Indexes & Helpers
# ---------------------------------------------------------------------------
async def _safe_create_index(collection, keys, **kwargs) -> None:
    try:
        await collection.create_index(keys, **kwargs)
    except Exception as exc:
        if getattr(exc, "code", None) in (85, 86) or any(
            err in str(exc) for err in ("IndexOptionsConflict", "IndexKeySpecsConflict")
        ):
            return
        raise


async def ensure_incident_indexes() -> None:
    await _safe_create_index(db["incidents"], "reference_no", unique=True)
    await _safe_create_index(
        db["incidents"],
        "ticket_number",
        unique=True,
        name="uniq_incident_ticket",
        partialFilterExpression={"ticket_number": {"$type": "string"}},
    )
    await _safe_create_index(db["incidents"], [("status", 1), ("created_at", -1)])
    await _safe_create_index(db["incidents"], [("barangay", 1), ("year", 1), ("month", 1)])
    await _safe_create_index(db["incidents"], [("location", "2dsphere")])
    await _safe_create_index(db["tickets"], "ticket_number", unique=True)
    await _safe_create_index(db["tickets"], [("user_id", 1), ("status", 1)])


async def ensure_incident_indexes() -> None:
    await _safe_create_index(db["incidents"], "reference_no", unique=True)
    await _safe_create_index(
        db["incidents"],
        "ticket_number",
        unique=True,
        partialFilterExpression={"ticket_number": {"$type": "string"}},
    )
    await _safe_create_index(db["incidents"], [("status", 1), ("created_at", -1)])
    await _safe_create_index(db["incidents"], [("barangay", 1), ("year", 1), ("month", 1)])
    await _safe_create_index(db["incidents"], [("location", "2dsphere")])
    await _safe_create_index(db["tickets"], "ticket_number", unique=True)
    await _safe_create_index(db["tickets"], [("user_id", 1), ("status", 1)])

def detect_nearest_barangay(lat: float, lng: float) -> str:
    closest = "Biñan (Poblacion)"
    min_dist = float("inf")
    for name, (b_lat, b_lng, _) in BARANGAY_CENTROIDS.items():
        d = (lat - b_lat) ** 2 + (lng - b_lng) ** 2
        if d < min_dist:
            min_dist = d
            closest = name
    return closest


def _normalize_barangay(raw: Optional[str], lat: Optional[float] = None, lng: Optional[float] = None) -> str:
    if raw:
        cleaned = raw.strip()
        for b in BARANGAYS:
            if b.lower() == cleaned.lower():
                return b
        # Fuzzy match common CSV variants (e.g., "Binan", "Santo Tomas", "Halang")
        lower = cleaned.lower().replace("ñ", "n").replace("santo ", "sto. ")
        for b in BARANGAYS:
            b_norm = b.lower().replace("ñ", "n")
            if lower in b_norm or b_norm in lower:
                return b
    if lat is not None and lng is not None:
        return detect_nearest_barangay(lat, lng)
    return "Biñan (Poblacion)"


def _normalize_incident_type(raw: Optional[str]) -> str:
    if not raw:
        return "MEDICAL ASSISTANCE"
    upper = raw.strip().upper()
    if upper in INCIDENT_TYPES:
        return upper
    mapping = {
        "MEDICAL": "MEDICAL ASSISTANCE",
        "TRAFFIC": "VEHICULAR",
        "ACCIDENT": "VEHICULAR",
        "VEHICULAR ACCIDENT": "VEHICULAR",
        "AMBULANCE": "AMBULANCE TRANSPORT",
        "TYPHOON": "WEATHER",
        "STORM": "WEATHER",
        "FLOODING": "FLOOD",
        "GUNSHOT": "SHOOTING",
    }
    for k, v in mapping.items():
        if k in upper:
            return v
    return "MEDICAL ASSISTANCE"


def _parse_int(val: Any, default: Optional[int] = None) -> Optional[int]:
    if val is None or val == "":
        return default
    try:
        return int(float(val))
    except (ValueError, TypeError):
        return default


def _parse_float(val: Any, default: Optional[float] = None) -> Optional[float]:
    if val is None or val == "":
        return default
    try:
        parsed = float(val)
        return parsed if math.isfinite(parsed) else default
    except (ValueError, TypeError):
        return default


def _serialize_doc(doc: dict) -> dict:
    if not doc:
        return {}
    out = dict(doc)
    if "_id" in out:
        out["id"] = str(out.pop("_id"))
    for k, v in list(out.items()):
        if isinstance(v, datetime):
            out[k] = v.isoformat()
        elif isinstance(v, ObjectId):
            out[k] = str(v)
    coords = (out.get("location") or {}).get("coordinates")
    if isinstance(coords, list) and len(coords) >= 2:
        out.setdefault("longitude", coords[0])
        out.setdefault("latitude", coords[1])
    return out


async def _generate_next_ticket_number() -> str:
    year = datetime.now(timezone.utc).year
    prefix = f"TKT-{year}-"
    latest = await db["tickets"].find_one(
        {"ticket_number": {"$regex": f"^{prefix}"}},
        sort=[("ticket_number", -1)],
    )
    seq = 1
    if latest and latest.get("ticket_number"):
        try:
            seq = int(latest["ticket_number"].split("-")[-1]) + 1
        except ValueError:
            seq = await db["tickets"].count_documents({}) + 1
    return f"{prefix}{seq:05d}"


async def _generate_next_reference_no() -> str:
    year = datetime.now(timezone.utc).year
    prefix = f"INC-{year}-"
    latest = await db["incidents"].find_one(
        {"reference_no": {"$regex": f"^{prefix}"}},
        sort=[("reference_no", -1)],
    )
    seq = 1
    if latest and latest.get("reference_no"):
        try:
            seq = int(latest["reference_no"].split("-")[-1]) + 1
        except ValueError:
            seq = await db["incidents"].count_documents({}) + 1
    return f"{prefix}{seq:05d}"


# ---------------------------------------------------------------------------
# Pydantic Request Schemas
# ---------------------------------------------------------------------------
class SOSIncidentCreate(BaseModel):
    user_id: Optional[str] = None
    email: Optional[str] = None
    contact_number: Optional[str] = None
    incident_type: str = "MEDICAL ASSISTANCE"
    priority: str = "critical"
    severity: Optional[str] = "severe"
    barangay: Optional[str] = None
    latitude: float = Field(..., ge=-90, le=90)
    longitude: float = Field(..., ge=-180, le=180)
    description: Optional[str] = None


class TicketClassifyPayload(BaseModel):
    priority: Optional[str] = None
    incident_type: Optional[str] = None


class IncidentStatusUpdate(BaseModel):
    status: str


# ---------------------------------------------------------------------------
# Dropdown & Active SOS Check Endpoints
# ---------------------------------------------------------------------------
@router.get("/dropdown-options")
async def get_dropdown_options():
    return {
        "priorities": [
            {"value": "low", "label": "Low"},
            {"value": "medium", "label": "Medium"},
            {"value": "high", "label": "High"},
            {"value": "critical", "label": "Critical"},
        ],
        "incident_types": [
            {"value": t, "label": t.title()} for t in INCIDENT_TYPES
        ],
        "barangays": BARANGAYS,
        "ticket_statuses": ALLOWED_TICKET_STATUSES,
    }


@router.get("/active/{user_id_or_email}")
async def check_active_user_incident(user_id_or_email: str):
    identifier = user_id_or_email.strip()
    if not identifier:
        return {"has_active": False, "incident": None}

    ticket = await db["tickets"].find_one(
        {
            "$or": [{"user_id": identifier}, {"email": identifier}],
            "status": {"$in": ACTIVE_TICKET_STATUSES},
        },
        sort=[("created_at", -1)],
    )

    if not ticket:
        return {"has_active": False, "incident": None}

    incident = None
    if ticket.get("incident_id") and ObjectId.is_valid(ticket["incident_id"]):
        incident = await db["incidents"].find_one({"_id": ObjectId(ticket["incident_id"])})
    if not incident and ticket.get("reference_no"):
        incident = await db["incidents"].find_one({"reference_no": ticket["reference_no"]})

    coords = (ticket.get("location") or {}).get("coordinates") or [121.0803, 14.3396]
    sos_lng, sos_lat = float(coords[0]), float(coords[1])
    inc_type = ticket.get("incident_type") or (incident or {}).get("incident_type") or "MEDICAL ASSISTANCE"

    nearby_facilities = await find_closest_facilities(
        sos_lat=sos_lat,
        sos_lng=sos_lng,
        incident_type=inc_type,
        top_k=3,
    )
    nearest_facility = (incident or {}).get("assigned_facility") or (
        nearby_facilities[0] if nearby_facilities else None
    )

    return {
        "has_active": True,
        "incident": {
            "id": ticket.get("incident_id"),
            "ticket_id": str(ticket["_id"]),
            "ticket_number": ticket.get("ticket_number"),
            "reference_no": incident.get("reference_no") if incident else ticket.get("reference_no"),
            "barangay": ticket.get("barangay") or (incident or {}).get("barangay"),
            "incident_type": inc_type,
            "priority": ticket.get("priority"),
            "status": incident.get("status") if incident else ticket.get("status"),
            "latitude": sos_lat,
            "longitude": sos_lng,
            "nearest_facility": nearest_facility,
            "nearby_facilities": nearby_facilities,
            "voicemail_file_id": ticket.get("voicemail_file_id"),
            "createdAt": ticket.get("created_at").isoformat() if ticket.get("created_at") else None,
        },
    }


# ---------------------------------------------------------------------------
# SOS Creation, Ticket Classification, & Voicemail Endpoints
# ---------------------------------------------------------------------------
@router.post("", status_code=201)
async def create_sos_incident(payload: SOSIncidentCreate):
    now = datetime.now(timezone.utc)
    normalized_type = _normalize_incident_type(payload.incident_type)
    normalized_priority = payload.priority.strip().lower() if payload.priority else "critical"
    if normalized_priority not in PRIORITIES:
        normalized_priority = "critical"

    resolved_barangay = _normalize_barangay(payload.barangay, payload.latitude, payload.longitude)
    ticket_number = await _generate_next_ticket_number()
    reference_no = await _generate_next_reference_no()

    # 1. Decision Tree ML risk scoring
    dt_prediction = score_live_sos_risk(
        barangay=resolved_barangay,
        incident_type=normalized_type,
        lat=payload.latitude,
        lng=payload.longitude,
        dt=now,
    )

    # 2. Capability-filtered Haversine k-NN closest facility ping (from facility.py)
    nearby_facilities = await find_closest_facilities(
        sos_lat=payload.latitude,
        sos_lng=payload.longitude,
        incident_type=normalized_type,
        top_k=3,
    )
    nearest_facility = nearby_facilities[0] if nearby_facilities else None

    geojson_point = {
        "type": "Point",
        "coordinates": [float(payload.longitude), float(payload.latitude)],
    }

    incident_doc = {
        "reference_no": reference_no,
        "ticket_number": ticket_number,
        "user_id": payload.user_id,
        "email": payload.email,
        "contact_number": payload.contact_number,
        "incident_type": normalized_type,
        "priority": normalized_priority,
        "status": "pending",
        "barangay": resolved_barangay,
        "description": payload.description or f"Live SOS alert from {resolved_barangay}",
        "accident_date": now.isoformat(),
        "year": now.year,
        "month": now.month,
        "source": "live_sos",
        "latitude": float(payload.latitude),
        "longitude": float(payload.longitude),
        "location": geojson_point,
        "assigned_facility": nearest_facility,
        "ml_prediction": dt_prediction,
        "created_at": now,
        "updated_at": now,
    }

    inc_res = await db["incidents"].insert_one(incident_doc)
    incident_id_str = str(inc_res.inserted_id)

    ticket_doc = {
        "ticket_number": ticket_number,
        "incident_id": incident_id_str,
        "reference_no": reference_no,
        "user_id": payload.user_id,
        "email": payload.email,
        "contact_number": payload.contact_number,
        "incident_type": normalized_type,
        "priority": normalized_priority,
        "barangay": resolved_barangay,
        "latitude": float(payload.latitude),
        "longitude": float(payload.longitude),
        "location": geojson_point,
        "status": "open",
        "created_at": now,
        "updated_at": now,
    }

    tkt_res = await db["tickets"].insert_one(ticket_doc)
    await db["incidents"].update_one(
        {"_id": inc_res.inserted_id},
        {"$set": {"ticket_id": str(tkt_res.inserted_id)}},
    )

    broadcast_payload = {
        "event": "NEW_INCIDENT",
        "data": {
            "id": incident_id_str,
            "ticket_id": str(tkt_res.inserted_id),
            "ticket_number": ticket_number,
            "reference_no": reference_no,
            "incident_type": normalized_type,
            "priority": normalized_priority,
            "status": "pending",
            "barangay": resolved_barangay,
            "latitude": float(payload.latitude),
            "longitude": float(payload.longitude),
            "nearest_facility": nearest_facility,
            "nearby_facilities": nearby_facilities,
            "ml_prediction": dt_prediction,
            "created_at": now.isoformat(),
        },
    }
    await ws_manager.broadcast(broadcast_payload)

    return {
        "id": incident_id_str,
        "ticket_id": str(tkt_res.inserted_id),
        "ticket_number": ticket_number,
        "reference_no": reference_no,
        "barangay": resolved_barangay,
        "incident_type": normalized_type,
        "priority": normalized_priority,
        "latitude": float(payload.latitude),
        "longitude": float(payload.longitude),
        "nearest_facility": nearest_facility,
        "nearby_facilities": nearby_facilities,
        "ml_prediction": dt_prediction,
        "created_at": now.isoformat(),
    }


@router.patch("/tickets/{ticket_or_ref}/classify")
async def update_ticket_dropdown_classification(ticket_or_ref: str, payload: TicketClassifyPayload):
    now = datetime.now(timezone.utc)
    updates: dict = {"updated_at": now}

    if payload.priority:
        p = payload.priority.strip().lower()
        if p not in PRIORITIES:
            raise HTTPException(status_code=400, detail=f"Invalid priority. Allowed: {PRIORITIES}")
        updates["priority"] = p

    if payload.incident_type:
        updates["incident_type"] = _normalize_incident_type(payload.incident_type)

    query = {
        "$or": [
            {"ticket_number": ticket_or_ref},
            {"reference_no": ticket_or_ref},
        ]
    }
    if ObjectId.is_valid(ticket_or_ref):
        query["$or"].append({"_id": ObjectId(ticket_or_ref)})

    ticket = await db["tickets"].find_one_and_update(
        query,
        {"$set": updates},
        return_document=True,
    )
    if not ticket:
        raise HTTPException(status_code=404, detail="Ticket not found")

    coords = (ticket.get("location") or {}).get("coordinates") or [
        ticket.get("longitude", 121.0803),
        ticket.get("latitude", 14.3396),
    ]
    sos_lng, sos_lat = float(coords[0]), float(coords[1])
    new_type = updates.get("incident_type") or ticket.get("incident_type") or "MEDICAL ASSISTANCE"

    # Re-ping closest capable facility when emergency type changes
    nearby_facilities = await find_closest_facilities(
        sos_lat=sos_lat,
        sos_lng=sos_lng,
        incident_type=new_type,
        top_k=3,
    )
    nearest_facility = nearby_facilities[0] if nearby_facilities else None

    inc_updates = {**updates, "assigned_facility": nearest_facility}
    inc_query = {
        "$or": [
            {"ticket_number": ticket.get("ticket_number")},
            {"reference_no": ticket.get("reference_no")},
        ]
    }
    if ticket.get("incident_id") and ObjectId.is_valid(ticket["incident_id"]):
        inc_query["$or"].append({"_id": ObjectId(ticket["incident_id"])})

    await db["incidents"].update_one(inc_query, {"$set": inc_updates})

    await ws_manager.broadcast({
        "event": "TICKET_UPDATED",
        "data": {
            "ticket_number": ticket.get("ticket_number"),
            "reference_no": ticket.get("reference_no"),
            "priority": ticket.get("priority"),
            "incident_type": new_type,
            "nearest_facility": nearest_facility,
            "nearby_facilities": nearby_facilities,
        },
    })

    return {
        "ticket_number": ticket.get("ticket_number"),
        "priority": ticket.get("priority"),
        "incident_type": new_type,
        "nearest_facility": nearest_facility,
        "nearby_facilities": nearby_facilities,
    }


@router.post("/{incident_ref}/voicemail")
async def upload_sos_voicemail(incident_ref: str, audio_file: UploadFile = File(...)):
    content = await audio_file.read()
    if not content:
        raise HTTPException(status_code=400, detail="Empty audio file")

    query = {
        "$or": [
            {"ticket_number": incident_ref},
            {"reference_no": incident_ref},
        ]
    }
    if ObjectId.is_valid(incident_ref):
        query["$or"].append({"_id": ObjectId(incident_ref)})

    ticket = await db["tickets"].find_one(query)
    incident = await db["incidents"].find_one(query)
    if not ticket and not incident:
        raise HTTPException(status_code=404, detail="Matching SOS ticket or incident not found")

    file_id = await voicemail_bucket.upload_from_stream(
        audio_file.filename or f"sos_{incident_ref}.webm",
        content,
        metadata={
            "incident_ref": incident_ref,
            "content_type": audio_file.content_type or "audio/webm",
            "uploaded_at": datetime.now(timezone.utc),
        },
    )
    file_id_str = str(file_id)
    now = datetime.now(timezone.utc)

    if ticket:
        await db["tickets"].update_one(
            {"_id": ticket["_id"]},
            {"$set": {"voicemail_file_id": file_id_str, "updated_at": now}},
        )
    if incident:
        await db["incidents"].update_one(
            {"_id": incident["_id"]},
            {"$set": {"voicemail_file_id": file_id_str, "updated_at": now}},
        )

    await ws_manager.broadcast({
        "event": "VOICEMAIL_UPLOADED",
        "data": {
            "incident_ref": incident_ref,
            "ticket_number": (ticket or incident).get("ticket_number"),
            "reference_no": (incident or ticket).get("reference_no"),
            "voicemail_file_id": file_id_str,
        },
    })

    return {"voicemail_file_id": file_id_str, "incident_ref": incident_ref}


@router.get("/voicemail/{file_id}")
async def stream_sos_voicemail(file_id: str):
    if not ObjectId.is_valid(file_id):
        raise HTTPException(status_code=400, detail="Invalid voicemail file id")
    try:
        grid_out = await voicemail_bucket.open_download_stream(ObjectId(file_id))
        data = await grid_out.read()
        content_type = (grid_out.metadata or {}).get("content_type", "audio/webm")
        return StreamingResponse(io.BytesIO(data), media_type=content_type)
    except Exception:
        raise HTTPException(status_code=404, detail="Voicemail audio not found")


# ---------------------------------------------------------------------------
# Admin Incident Listing, Status Updates, & CSV Import / Export
# ---------------------------------------------------------------------------
@router.get("")
async def list_incidents(
    status: Optional[str] = Query(None),
    barangay: Optional[str] = Query(None),
    incident_type: Optional[str] = Query(None),
    year: Optional[str] = Query(None),
    month: Optional[str] = Query(None),
    limit: int = Query(500, ge=1, le=10000),
):
    query: dict = {}
    if status and status.lower() != "all":
        query["status"] = status.strip().lower()
    if barangay and barangay.lower() != "all":
        query["barangay"] = _normalize_barangay(barangay)
    if incident_type and incident_type.lower() != "all":
        query["incident_type"] = _normalize_incident_type(incident_type)
    if year and year.lower() != "all":
        y_int = _parse_int(year)
        if y_int is not None:
            query["year"] = y_int
    if month and month.lower() != "all":
        m_int = _parse_int(month)
        if m_int is not None:
            query["month"] = m_int

    docs = await db["incidents"].find(query).sort("created_at", -1).to_list(length=limit)
    return [_serialize_doc(d) for d in docs]


@router.patch("/{incident_id}/status")
async def update_incident_status(incident_id: str, payload: IncidentStatusUpdate):
    new_status = payload.status.strip().lower()
    allowed = ["pending", "verified", "dispatched", "resolved", "rejected"]
    if new_status not in allowed:
        raise HTTPException(status_code=400, detail=f"Invalid status. Allowed: {allowed}")

    query = {"$or": [{"reference_no": incident_id}, {"ticket_number": incident_id}]}
    if ObjectId.is_valid(incident_id):
        query["$or"].append({"_id": ObjectId(incident_id)})

    now = datetime.now(timezone.utc)
    updated = await db["incidents"].find_one_and_update(
        query,
        {"$set": {"status": new_status, "updated_at": now}},
        return_document=True,
    )
    if not updated:
        raise HTTPException(status_code=404, detail="Incident not found")

    if new_status in ("resolved", "rejected") and updated.get("ticket_number"):
        await db["tickets"].update_one(
            {"ticket_number": updated["ticket_number"]},
            {"$set": {"status": "resolved" if new_status == "resolved" else "rejected", "updated_at": now}},
        )

    serialized = _serialize_doc(updated)
    await ws_manager.broadcast({
        "event": "INCIDENT_STATUS_UPDATED",
        "data": serialized,
    })
    return serialized


@router.post("/import-csv")
async def import_historical_csv(file: UploadFile = File(...)):
    raw_bytes = await file.read()
    if not raw_bytes:
        raise HTTPException(status_code=400, detail="Uploaded CSV file is empty")

    text = raw_bytes.decode("utf-8-sig", errors="replace")
    reader = csv.DictReader(io.StringIO(text))
    if not reader.fieldnames:
        raise HTTPException(status_code=400, detail="CSV has no header row")

    headers_lower = {h.strip().lower() for h in reader.fieldnames if h}
    now = datetime.now(timezone.utc)
    batch_tag = uuid.uuid4().hex[:6].upper()

    imported_count = 0
    skipped_count = 0

    for idx, row in enumerate(reader, start=1):
        # Case-insensitive column lookup
        r = {k.strip().lower(): (v.strip() if isinstance(v, str) else v) for k, v in row.items() if k}

        lat = _parse_float(r.get("latitude"))
        lng = _parse_float(r.get("longitude"))
        brgy = _normalize_barangay(r.get("barangay"), lat, lng)
        b_lat, b_lng, default_landmark = BARANGAY_CENTROIDS.get(
            brgy, (14.3396, 121.0803, "Biñan City")
        )
        if lat is None:
            lat = b_lat
        if lng is None:
            lng = b_lng

        inc_type = _normalize_incident_type(r.get("incident_type") or r.get("target_incident"))
        year_val = _parse_int(r.get("year"), now.year)
        month_val = _parse_int(r.get("month"), now.month)
        acc_date = r.get("accident_date") or f"{year_val}-{month_val:02d}-01"

        raw_id = r.get("source_record_id") or r.get("reference_no")
        unique_ref = f"CSV-{batch_tag}-{idx:05d}" if not raw_id else f"{raw_id}-{idx:05d}"

        ml_features = {
            "season": r.get("season") or ("Wet" if 6 <= (month_val or 6) <= 11 else "Dry"),
            "day_of_week": _parse_int(r.get("dayofweek"), 2),
            "is_weekend": _parse_int(r.get("isweekend"), 0),
            "hour": _parse_int(r.get("hour"), 12),
            "shift": r.get("shift") or "Morning",
            "is_rush_hour": _parse_int(r.get("isrushhour"), 0),
            "has_national_highway": _parse_int(r.get("hasnationalhighway"), 0),
            "pop_density_tier": r.get("popdensity_tier") or "Moderate",
            "land_use_type": r.get("landuse_type") or "Residential",
            "flood_prone_zone": _parse_int(r.get("floodprone_zone"), 0),
            "target_incident": inc_type,
            "cell_incident_count": _parse_int(r.get("cell_incident_count"), 1),
            "risk_level": r.get("risk_level") or "Moderate",
            "is_synthetic": _parse_int(r.get("issynthetic"), 0),
        }

        doc = {
            "reference_no": unique_ref,
            "source_record_id": raw_id or unique_ref,
            "incident_type": inc_type,
            "priority": "medium",
            "status": "resolved",
            "barangay": brgy,
            "landmark_reference": r.get("landmark_reference") or default_landmark,
            "description": f"Historical record ({inc_type}) in {brgy}",
            "accident_date": acc_date,
            "year": year_val,
            "month": month_val,
            "source": "ml_csv_import",
            "latitude": lat,
            "longitude": lng,
            "location": {"type": "Point", "coordinates": [lng, lat]},
            "ml_features": ml_features,
            "created_at": now,
            "updated_at": now,
        }

        try:
            await db["incidents"].insert_one(doc)
            imported_count += 1
        except Exception:
            skipped_count += 1

    model_retrained = retrain_decision_tree_from_csv(raw_bytes, headers_lower)

    return {
        "imported": imported_count,
        "skipped": skipped_count,
        "model_retrained": model_retrained,
    }


@router.get("/export-csv")
async def export_incidents_csv():
    cursor = db["incidents"].find({}).sort("accident_date", -1)
    output = io.StringIO()
    fieldnames = [
        "source_record_id",
        "ticket_number",
        "accident_date",
        "year",
        "month",
        "incident_type",
        "barangay",
        "latitude",
        "longitude",
        "landmark_reference",
        "status",
        "Season",
        "DayOfWeek",
        "IsWeekend",
        "Hour",
        "Shift",
        "IsRushHour",
        "HasNationalHighway",
        "PopDensity_Tier",
        "LandUse_Type",
        "FloodProne_Zone",
        "Target_Incident",
        "Cell_Incident_Count",
        "Risk_Level",
        "IsSynthetic",
    ]

    writer = csv.DictWriter(output, fieldnames=fieldnames)
    writer.writeheader()

    async for doc in cursor:
        ml = doc.get("ml_features") or {}
        coords = (doc.get("location") or {}).get("coordinates") or []
        lat = doc.get("latitude") if doc.get("latitude") is not None else (coords[1] if len(coords) > 1 else "")
        lng = doc.get("longitude") if doc.get("longitude") is not None else (coords[0] if len(coords) > 0 else "")

        writer.writerow({
            "source_record_id": doc.get("reference_no") or doc.get("source_record_id") or "",
            "ticket_number": doc.get("ticket_number") or "",
            "accident_date": doc.get("accident_date") or "",
            "year": doc.get("year") or "",
            "month": doc.get("month") or "",
            "incident_type": doc.get("incident_type") or "",
            "barangay": doc.get("barangay") or "",
            "latitude": lat,
            "longitude": lng,
            "landmark_reference": doc.get("landmark_reference") or doc.get("description") or "",
            "status": doc.get("status") or "resolved",
            "Season": ml.get("season") or "",
            "DayOfWeek": ml.get("day_of_week") if ml.get("day_of_week") is not None else "",
            "IsWeekend": ml.get("is_weekend") if ml.get("is_weekend") is not None else "",
            "Hour": ml.get("hour") if ml.get("hour") is not None else "",
            "Shift": ml.get("shift") or "",
            "IsRushHour": ml.get("is_rush_hour") if ml.get("is_rush_hour") is not None else "",
            "HasNationalHighway": ml.get("has_national_highway") if ml.get("has_national_highway") is not None else "",
            "PopDensity_Tier": ml.get("pop_density_tier") or "",
            "LandUse_Type": ml.get("land_use_type") or "",
            "FloodProne_Zone": ml.get("flood_prone_zone") if ml.get("flood_prone_zone") is not None else "",
            "Target_Incident": ml.get("target_incident") or doc.get("incident_type") or "",
            "Cell_Incident_Count": ml.get("cell_incident_count") if ml.get("cell_incident_count") is not None else 1,
            "Risk_Level": ml.get("risk_level") or "Moderate",
            "IsSynthetic": ml.get("is_synthetic") if ml.get("is_synthetic") is not None else 0,
        })

    output.seek(0)
    return StreamingResponse(
        iter([output.getvalue()]),
        media_type="text/csv",
        headers={"Content-Disposition": "attachment; filename=LEMS_Data_Exported.csv"},
    )


# ---------------------------------------------------------------------------
# WebSocket Endpoint
# ---------------------------------------------------------------------------
@router.websocket("/ws")
async def incidents_websocket(websocket: WebSocket):
    await ws_manager.connect(websocket)
    try:
        while True:
            raw = await websocket.receive_text()
            if raw == "ping":
                await websocket.send_text("pong")
            else:
                try:
                    msg = json.loads(raw)
                    if msg.get("type") == "ping":
                        await websocket.send_json({"type": "pong"})
                except Exception:
                    pass
    except WebSocketDisconnect:
        ws_manager.disconnect(websocket)