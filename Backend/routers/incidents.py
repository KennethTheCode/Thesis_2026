import csv
import io
import uuid
from datetime import datetime, timezone
from typing import List, Optional

from bson import ObjectId
from database import db
from fastapi import APIRouter, File, HTTPException, UploadFile, WebSocket, WebSocketDisconnect, status
from fastapi.responses import StreamingResponse
from motor.motor_asyncio import AsyncIOMotorGridFSBucket
from pydantic import BaseModel, Field
from pymongo import UpdateOne

router = APIRouter()

ALLOWED_TRANSITIONS = {
    "pending": {"verified", "rejected"},
    "verified": {"dispatched", "rejected"},
    "dispatched": {"resolved", "rejected"},
    "resolved": set(),
    "rejected": set(),
}

TERMINAL_STATUSES = ["resolved", "rejected"]

PRIORITY_OPTIONS = ["low", "medium", "high", "critical"]

INCIDENT_TYPE_OPTIONS = [
    "MEDICAL ASSISTANCE",
    "VEHICULAR",
    "WEATHER",
    "FIRE",
    "FLOOD",
    "AMBULANCE TRANSPORT",
    "SHOOTING",
    "EARTHQUAKE",
    "DROWNING",
]

# Keys match db_Schema.py BARANGAYS enum byte-for-byte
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

BARANGAY_ALIASES = {
    "Poblacion": "Biñan (Poblacion)",
    "Binan (Poblacion)": "Biñan (Poblacion)",
    "HOLIDAY Poblacion": "Biñan (Poblacion)",
    "Santo Domingo": "Sto. Domingo",
    "Santo Nino": "Sto. Niño",
    "Santo Niño": "Sto. Niño",
    "Santo Tomas (Calabuso)": "Sto. Tomas (Calabuso)",
    "Santo Tomas": "Sto. Tomas (Calabuso)",
    "Mamplasan": "Mampalasan",
}


def _detect_nearest_barangay(lat: float, lng: float) -> str:
    closest = "Biñan (Poblacion)"
    min_dist = float("inf")
    for name, (b_lat, b_lng, _) in BARANGAY_CENTROIDS.items():
        dist = (lat - b_lat) ** 2 + (lng - b_lng) ** 2
        if dist < min_dist:
            min_dist = dist
            closest = name
    return closest


def _normalize_barangay(
    raw_val: Optional[str],
    lat: Optional[float] = None,
    lng: Optional[float] = None,
) -> str:
    cleaned = (
        str(raw_val or "")
        .replace("CITY OF BINAN LAGUNA R4-A", "")
        .replace("CITY OF BINAN LAGUNA R4- A", "")
        .strip()
    )
    if cleaned and cleaned.lower() not in {"auto", "unknown", "detecting location..."}:
        mapped = BARANGAY_ALIASES.get(cleaned, cleaned)
        if mapped in BARANGAY_CENTROIDS:
            return mapped

    if lat is not None and lng is not None:
        return _detect_nearest_barangay(lat, lng)

    return "Biñan (Poblacion)"


def _normalize_incident_type(raw_val: str) -> str:
    val = str(raw_val or "MEDICAL ASSISTANCE").strip().upper()
    legacy_map = {
        "COLLISION": "VEHICULAR",
        "PEDESTRIAN": "VEHICULAR",
        "MOTORCYCLE": "VEHICULAR",
        "HIT_AND_RUN": "VEHICULAR",
        "OTHER": "MEDICAL ASSISTANCE",
    }
    mapped = legacy_map.get(val, val)
    return mapped if mapped in INCIDENT_TYPE_OPTIONS else "MEDICAL ASSISTANCE"


class ConnectionManager:
    def __init__(self):
        self.active_connections: List[WebSocket] = []

    async def connect(self, websocket: WebSocket):
        await websocket.accept()
        self.active_connections.append(websocket)

    def disconnect(self, websocket: WebSocket):
        if websocket in self.active_connections:
            self.active_connections.remove(websocket)

    async def broadcast(self, message: dict):
        for connection in list(self.active_connections):
            try:
                await connection.send_json(message)
            except Exception:
                self.disconnect(connection)


manager = ConnectionManager()


async def ensure_incident_indexes():
    """Ensure unique indexes and 2dsphere spatial indexes on both tickets and incidents."""
    await db["tickets"].create_index("ticket_number", unique=True)
    await db["tickets"].create_index("incident_id")
    await db["tickets"].create_index([("location", "2dsphere")])
    await db["incidents"].create_index("reference_no", unique=True)
    await db["incidents"].create_index("ticket_number")
    await db["incidents"].create_index([("location", "2dsphere")])


class IncidentCreate(BaseModel):
    user_id: Optional[str] = None
    email: Optional[str] = None
    contact_number: Optional[str] = None
    incident_type: str = Field(default="MEDICAL ASSISTANCE")
    priority: Optional[str] = Field(default=None, pattern="^(low|medium|high|critical)$")
    severity: Optional[str] = Field(default="severe", pattern="^(minor|moderate|severe|fatal)$")
    barangay: Optional[str] = None
    latitude: float
    longitude: float
    description: Optional[str] = None


class TicketDropdownClassificationUpdate(BaseModel):
    priority: str = Field(..., pattern="^(low|medium|high|critical)$")
    incident_type: str


class IncidentStatusUpdate(BaseModel):
    status: str = Field(..., pattern="^(verified|dispatched|rejected|resolved)$")


# --- 0. GET DROPDOWN OPTIONS FOR FRONTEND FORMS ---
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
            {"value": item, "label": item.title()} for item in INCIDENT_TYPE_OPTIONS
        ],
        "barangays": sorted(BARANGAY_CENTROIDS.keys()),
    }


# --- 1. GET ACTIVE USER TICKET & INCIDENT CHECK ---
@router.get("/active/{user_id_or_email}")
async def check_active_user_incident(user_id_or_email: str):
    ticket = await db["tickets"].find_one({
        "status": {"$nin": ["closed", "resolved", "rejected"]},
        "$or": [
            {"user_id": user_id_or_email},
            {"email": user_id_or_email},
        ],
    })

    if ticket:
        incident = None
        if ticket.get("incident_id") and ObjectId.is_valid(ticket["incident_id"]):
            incident = await db["incidents"].find_one({"_id": ObjectId(ticket["incident_id"])})

        coords = (ticket.get("location") or {}).get("coordinates") or [121.0803, 14.3396]
        return {
            "has_active": True,
            "incident": {
                "id": ticket.get("incident_id"),
                "ticket_id": str(ticket["_id"]),
                "ticket_number": ticket.get("ticket_number"),
                "reference_no": incident.get("reference_no") if incident else ticket.get("reference_no"),
                "barangay": ticket.get("barangay") or (incident or {}).get("barangay"),
                "incident_type": ticket.get("incident_type"),
                "priority": ticket.get("priority"),
                "status": incident.get("status") if incident else ticket.get("status"),
                "latitude": coords[1],
                "longitude": coords[0],
                "voicemail_file_id": ticket.get("voicemail_file_id"),
                "createdAt": ticket.get("created_at").isoformat() if ticket.get("created_at") else None,
            },
        }

    return {"has_active": False, "incident": None}


# --- 2. GET MAP INCIDENTS ENDPOINT (COORDINATES & VOICEMAIL FROM TICKETS FIRST) ---
@router.get("/map")
async def get_map_incidents():
    cursor = db["incidents"].find({"status": {"$nin": TERMINAL_STATUSES}}).sort("created_at", -1).limit(50)
    incidents = []
    async for doc in cursor:
        inc_id_str = str(doc["_id"])
        ticket = await db["tickets"].find_one({"incident_id": inc_id_str})

        ticket_coords = ((ticket or {}).get("location") or {}).get("coordinates")
        inc_coords = (doc.get("location") or {}).get("coordinates")
        coords = ticket_coords or inc_coords or [121.0803, 14.3396]

        voicemail_id = (ticket or {}).get("voicemail_file_id") or doc.get("voicemail_file_id")

        incidents.append({
            "id": inc_id_str,
            "reference_no": doc.get("reference_no"),
            "ticket_number": (ticket or {}).get("ticket_number") or doc.get("ticket_number"),
            "email": (ticket or {}).get("email") or doc.get("email"),
            "contact_number": (ticket or {}).get("contact_number") or doc.get("contact_number"),
            "incident_type": (ticket or {}).get("incident_type") or doc.get("incident_type"),
            "priority": (ticket or {}).get("priority") or doc.get("priority", "high"),
            "severity": doc.get("severity"),
            "status": doc.get("status"),
            "barangay": (ticket or {}).get("barangay") or doc.get("barangay"),
            "voicemail_file_id": voicemail_id,
            "latitude": coords[1],
            "longitude": coords[0],
            "createdAt": doc.get("created_at").isoformat() if doc.get("created_at") else None,
        })
    return incidents


# --- 2B. GET INCIDENT HOTSPOTS ---
@router.get("/hotspots")
async def get_incident_hotspots(
    year: Optional[int] = None,
    month: Optional[int] = None,
    incident_type: Optional[str] = None,
):
    match_stage: dict = {
        "$or": [
            {"status": {"$regex": "^resolved$", "$options": "i"}},
            {"status": {"$exists": False}},
        ]
    }
    if year:
        match_stage["year"] = year
    if month:
        match_stage["month"] = month
    if incident_type and incident_type.lower() != "all":
        match_stage["incident_type"] = incident_type.strip().upper()

    pipeline = [
        {"$match": match_stage},
        {
            "$group": {
                "_id": "$barangay",
                "count": {"$sum": 1},
                "latitude": {"$first": "$latitude"},
                "longitude": {"$first": "$longitude"},
                "high_risk_count": {
                    "$sum": {
                        "$cond": [
                            {"$eq": [{"$toLower": {"$ifNull": ["$ml_features.risk_level", "moderate"]}}, "high"]},
                            1,
                            0,
                        ]
                    }
                },
            }
        },
        {"$sort": {"count": -1}},
    ]

    hotspots = []
    async for doc in db["incidents"].aggregate(pipeline):
        brgy = doc["_id"] or "Biñan (Poblacion)"
        default_lat, default_lng, _ = BARANGAY_CENTROIDS.get(brgy, (14.3396, 121.0803, ""))
        count = doc["count"]
        high_cnt = doc["high_risk_count"]
        hotspots.append({
            "barangay": brgy,
            "latitude": doc.get("latitude") or default_lat,
            "longitude": doc.get("longitude") or default_lng,
            "count": count,
            "high_risk_count": high_cnt,
            "risk_level": "High" if (high_cnt >= 5 or count >= 15) else ("Moderate" if count >= 5 else "Low"),
        })

    return hotspots


# --- 3. WEBSOCKET ENDPOINT ---
@router.websocket("/ws")
async def websocket_endpoint(websocket: WebSocket):
    await manager.connect(websocket)
    try:
        while True:
            await websocket.receive_text()
    except WebSocketDisconnect:
        manager.disconnect(websocket)


# --- 4. POST CREATE SOS (INSERTS INTO `tickets` FIRST WITH AUTO-DETECTED BARANGAY & COORDINATES) ---
@router.post("")
async def create_sos_incident(payload: IncidentCreate):
    query_conditions = []
    if payload.user_id:
        query_conditions.append({"user_id": payload.user_id})
    if payload.email:
        query_conditions.append({"email": payload.email})

    if query_conditions:
        existing_ticket = await db["tickets"].find_one({
            "status": {"$nin": ["closed", "resolved", "rejected"]},
            "$or": query_conditions,
        })
        if existing_ticket:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="You already have an active SOS request in progress.",
            )

    ticket_no = f"TCK-{uuid.uuid4().hex[:7].upper()}"
    reference_no = f"INC-{uuid.uuid4().hex[:8].upper()}"
    now = datetime.now(timezone.utc)

    normalized_barangay = _normalize_barangay(payload.barangay, payload.latitude, payload.longitude)
    normalized_type = _normalize_incident_type(payload.incident_type)
    resolved_priority = payload.priority or (
        "critical" if payload.severity in ["severe", "fatal"] else "medium"
    )
    geo_location = {
        "type": "Point",
        "coordinates": [payload.longitude, payload.latitude],
    }

    try:
        incident_oid = ObjectId()
        incident_id = str(incident_oid)

        # 1. Insert into `tickets` FIRST with coordinates, auto-detected barangay, and string `incident_id`
        ticket_doc = {
            "ticket_number": ticket_no,
            "incident_id": incident_id,
            "reference_no": reference_no,
            "user_id": payload.user_id,
            "email": payload.email,
            "contact_number": payload.contact_number,
            "incident_type": normalized_type,
            "priority": resolved_priority,
            "barangay": normalized_barangay,
            "latitude": payload.latitude,
            "longitude": payload.longitude,
            "location": geo_location,
            "voicemail_file_id": None,
            "status": "open",
            "created_at": now,
            "updated_at": now,
        }
        ticket_result = await db["tickets"].insert_one(ticket_doc)
        ticket_id = str(ticket_result.inserted_id)

        # 2. Insert parent record into `incidents` using the pre-generated `_id`
        incident_doc = {
            "_id": incident_oid,
            "reference_no": reference_no,
            "ticket_number": ticket_no,
            "ticket_id": ticket_id,
            "user_id": payload.user_id,
            "email": payload.email,
            "contact_number": payload.contact_number,
            "incident_type": normalized_type,
            "priority": resolved_priority,
            "severity": payload.severity,
            "status": "pending",
            "barangay": normalized_barangay,
            "description": payload.description or f"SOS {normalized_type} reported in {normalized_barangay}",
            "landmark_reference": payload.description or f"SOS {normalized_type} reported in {normalized_barangay}",
            "voicemail_file_id": None,
            "location": geo_location,
            "created_at": now,
            "updated_at": now,
        }
        await db["incidents"].insert_one(incident_doc)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to record ticket/incident: {str(e)}")

    broadcast_payload = {
        "event": "NEW_INCIDENT",
        "data": {
            "id": incident_id,
            "ticket_id": ticket_id,
            "reference_no": reference_no,
            "ticket_number": ticket_no,
            "email": payload.email,
            "contact_number": payload.contact_number,
            "incident_type": normalized_type,
            "priority": resolved_priority,
            "severity": payload.severity,
            "status": "pending",
            "barangay": normalized_barangay,
            "latitude": payload.latitude,
            "longitude": payload.longitude,
            "voicemail_file_id": None,
            "createdAt": now.isoformat(),
        },
    }

    await manager.broadcast(broadcast_payload)

    return {
        "id": incident_id,
        "ticket_id": ticket_id,
        "reference_no": reference_no,
        "ticket_number": ticket_no,
        "user_id": payload.user_id,
        "email": payload.email,
        "contact_number": payload.contact_number,
        "incident_type": normalized_type,
        "priority": resolved_priority,
        "severity": payload.severity,
        "status": "pending",
        "barangay": normalized_barangay,
        "latitude": payload.latitude,
        "longitude": payload.longitude,
        "location": geo_location,
        "voicemail_file_id": None,
        "created_at": now.isoformat(),
    }


# --- 4B. PATCH UPDATE PRIORITY & INCIDENT_TYPE VIA DROPDOWN ---
@router.patch("/tickets/{ticket_or_ref}/classify")
async def update_ticket_dropdown_classification(
    ticket_or_ref: str,
    payload: TicketDropdownClassificationUpdate,
):
    if payload.incident_type.strip().upper() not in INCIDENT_TYPE_OPTIONS:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Invalid incident_type. Allowed values: {', '.join(INCIDENT_TYPE_OPTIONS)}",
        )
    normalized_type = _normalize_incident_type(payload.incident_type)

    ticket = await db["tickets"].find_one({
        "$or": [
            {"ticket_number": ticket_or_ref},
            {"reference_no": ticket_or_ref},
        ]
    })
    if not ticket:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Ticket not found.")

    now = datetime.now(timezone.utc)

    await db["tickets"].update_one(
        {"_id": ticket["_id"]},
        {
            "$set": {
                "priority": payload.priority,
                "incident_type": normalized_type,
                "updated_at": now,
            }
        },
    )

    if ticket.get("incident_id") and ObjectId.is_valid(ticket["incident_id"]):
        await db["incidents"].update_one(
            {"_id": ObjectId(ticket["incident_id"])},
            {
                "$set": {
                    "priority": payload.priority,
                    "incident_type": normalized_type,
                    "updated_at": now,
                }
            },
        )

    await manager.broadcast({
        "event": "TICKET_CLASSIFIED",
        "data": {
            "ticket_number": ticket.get("ticket_number"),
            "reference_no": ticket.get("reference_no"),
            "incident_id": ticket.get("incident_id"),
            "priority": payload.priority,
            "incident_type": normalized_type,
            "updatedAt": now.isoformat(),
        },
    })

    return {
        "ticket_number": ticket.get("ticket_number"),
        "reference_no": ticket.get("reference_no"),
        "priority": payload.priority,
        "incident_type": normalized_type,
        "updated_at": now.isoformat(),
    }


# --- 5. PATCH UPDATE INCIDENT STATUS ---
@router.patch("/{reference_no}/status")
async def update_incident_status(reference_no: str, payload: IncidentStatusUpdate):
    incident = await db["incidents"].find_one({"reference_no": reference_no})
    if not incident:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Incident not found.")

    current_status = incident.get("status", "pending")
    target_status = payload.status

    if current_status == target_status:
        return {"reference_no": reference_no, "status": current_status}

    allowed = ALLOWED_TRANSITIONS.get(current_status, set())
    if target_status not in allowed:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Invalid transition from '{current_status}' to '{target_status}'.",
        )

    now = datetime.now(timezone.utc)

    result = await db["incidents"].update_one(
        {"reference_no": reference_no, "status": current_status},
        {"$set": {"status": target_status, "updated_at": now}},
    )

    if result.matched_count == 0:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Incident status was already modified by another dispatcher.",
        )

    ticket_status_map = {
        "verified": "in_progress",
        "dispatched": "in_progress",
        "resolved": "resolved",
        "rejected": "rejected",
    }
    await db["tickets"].update_one(
        {"incident_id": str(incident["_id"])},
        {"$set": {"status": ticket_status_map[target_status], "updated_at": now}},
    )

    await manager.broadcast({
        "event": "INCIDENT_STATUS_UPDATED",
        "data": {
            "id": str(incident["_id"]),
            "reference_no": reference_no,
            "ticket_number": incident.get("ticket_number"),
            "status": target_status,
            "updatedAt": now.isoformat(),
        },
    })

    return {
        "reference_no": reference_no,
        "status": target_status,
        "updated_at": now.isoformat(),
    }


# --- 6. POST VOICEMAIL ENDPOINT (SAVES TO `tickets` FIRST, THEN MIRRORS TO `incidents`) ---
@router.post("/{ticket_or_ref}/voicemail")
async def upload_voicemail(ticket_or_ref: str, audio_file: UploadFile = File(...)):
    ticket = await db["tickets"].find_one({
        "$or": [
            {"ticket_number": ticket_or_ref},
            {"reference_no": ticket_or_ref},
        ]
    })
    incident = await db["incidents"].find_one({
        "$or": [
            {"reference_no": ticket_or_ref},
            {"ticket_number": ticket_or_ref},
        ]
    })

    if not ticket and not incident:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Ticket or incident not found.")

    if (ticket and ticket.get("voicemail_file_id")) or (incident and incident.get("voicemail_file_id")):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Voicemail has already been submitted for this ticket.",
        )

    file_bytes = await audio_file.read()
    now = datetime.now(timezone.utc)
    tck_num = (ticket or {}).get("ticket_number") or (incident or {}).get("ticket_number") or ticket_or_ref
    ref_num = (incident or {}).get("reference_no") or (ticket or {}).get("reference_no")

    fs = AsyncIOMotorGridFSBucket(db)
    grid_in = fs.open_upload_stream(
        filename=f"{tck_num}_voicemail.webm",
        metadata={
            "ticket_number": tck_num,
            "reference_no": ref_num,
            "content_type": audio_file.content_type or "audio/webm",
        },
    )
    await grid_in.write(file_bytes)
    await grid_in.close()

    file_id = str(grid_in._id)

    # 1. Attach voicemail to `tickets` collection FIRST
    if ticket:
        await db["tickets"].update_one(
            {"_id": ticket["_id"]},
            {"$set": {"voicemail_file_id": file_id, "updated_at": now}},
        )

    # 2. Mirror voicemail_file_id onto bound `incidents` document
    if incident:
        await db["incidents"].update_one(
            {"_id": incident["_id"]},
            {"$set": {"voicemail_file_id": file_id, "updated_at": now}},
        )

    await manager.broadcast({
        "event": "VOICEMAIL_ATTACHED",
        "data": {
            "ticket_number": tck_num,
            "reference_no": ref_num,
            "voicemail_file_id": file_id,
        },
    })

    return {
        "message": "Voicemail uploaded and attached to ticket successfully",
        "ticket_number": tck_num,
        "reference_no": ref_num,
        "file_id": file_id,
    }


# --- 7. GET STREAM VOICEMAIL AUDIO FROM GRIDFS ---
@router.get("/voicemail/{file_id}")
async def get_voicemail_audio(file_id: str):
    try:
        fs = AsyncIOMotorGridFSBucket(db)
        grid_out = await fs.open_download_stream(ObjectId(file_id))

        async def audio_stream():
            while chunk := await grid_out.readchunk():
                yield chunk

        content_type = grid_out.metadata.get("content_type", "audio/webm") if grid_out.metadata else "audio/webm"

        return StreamingResponse(
            audio_stream(),
            media_type=content_type,
            headers={
                "Content-Disposition": f"inline; filename={grid_out.filename}",
                "Accept-Ranges": "bytes",
            },
        )
    except Exception:
        raise HTTPException(status_code=404, detail="Voicemail audio file not found.")


# --- 8. POST IMPORT CSV INTO `tickets` & `incidents` (SUPPORTS Description OR landmark_reference) ---
@router.post("/import-csv")
async def import_incidents_csv(file: UploadFile = File(...)):
    if not file.filename.lower().endswith(".csv"):
        raise HTTPException(status_code=400, detail="Please upload a valid .csv file.")

    content = await file.read()
    try:
        text = content.decode("utf-8-sig")
    except UnicodeDecodeError:
        text = content.decode("latin-1")

    reader = csv.DictReader(io.StringIO(text))
    if not reader.fieldnames:
        raise HTTPException(status_code=400, detail="CSV file is empty or missing headers.")

    headers_lower = {h.strip().lower() for h in reader.fieldnames if h}
    has_incident = "incident_type" in headers_lower or "incident" in headers_lower
    has_barangay = "barangay" in headers_lower or "location" in headers_lower
    if not has_incident or not has_barangay:
        raise HTTPException(
            status_code=400,
            detail="Unsupported CSV columns: missing required incident_type/Incident or barangay/Location column.",
        )

    def get_col(row_map: dict, *keys: str) -> str:
        for k in keys:
            val = row_map.get(k.lower())
            if val is not None and str(val).strip() != "":
                return str(val).strip()
        return ""

    inc_operations = []
    parsed_records = []
    skipped = 0
    now = datetime.now(timezone.utc)

    priority_by_risk = {"High": "critical", "Moderate": "high", "Low": "medium"}

    for idx, raw_row in enumerate(reader, start=1):
        try:
            row = {k.strip().lower(): v for k, v in raw_row.items() if k}
            inc_type = get_col(row, "incident_type", "incident").upper()
            if inc_type in {"", "OTHERS", "NONE", "NO_INCIDENT", "ORGANIZED EVENT", "WATER BREAKDOWN"}:
                skipped += 1
                continue

            raw_lat = get_col(row, "latitude", "lat")
            raw_lng = get_col(row, "longitude", "lng")
            lat_val = float(raw_lat) if raw_lat else None
            lng_val = float(raw_lng) if raw_lng else None

            brgy = _normalize_barangay(get_col(row, "barangay", "location"), lat_val, lng_val)
            default_lat, default_lng, default_landmark = BARANGAY_CENTROIDS.get(
                brgy, (14.3396, 121.0803, f"{brgy}, City of Biñan, Laguna")
            )

            lat = lat_val if lat_val is not None else default_lat
            lng = lng_val if lng_val is not None else default_lng

            raw_date = get_col(row, "accident_date") or f"{get_col(row, 'date')} {get_col(row, 'time')}".strip()
            created_dt = now
            for fmt in ("%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M", "%Y-%m-%d"):
                try:
                    created_dt = datetime.strptime(raw_date, fmt).replace(tzinfo=timezone.utc)
                    break
                except ValueError:
                    continue

            year = int(float(get_col(row, "year") or created_dt.year))
            month = int(float(get_col(row, "month") or created_dt.month))
            ref_no = get_col(row, "source_record_id", "reference_no") or f"LEMS-{year}-{idx:04d}"
            ticket_no = get_col(row, "ticket_number") or f"TCK-{year % 100:02d}{idx:05d}"
            description = get_col(row, "description", "landmark_reference") or default_landmark
            risk_level = get_col(row, "risk_level") or "Moderate"
            geo_loc = {"type": "Point", "coordinates": [lng, lat]}
            resolved_prio = priority_by_risk.get(risk_level, "medium")

            doc = {
                "reference_no": ref_no,
                "source_record_id": ref_no,
                "ticket_number": ticket_no,
                "accident_date": raw_date or created_dt.strftime("%Y-%m-%d %H:%M"),
                "incident_type": _normalize_incident_type(inc_type),
                "priority": resolved_prio,
                "barangay": brgy,
                "latitude": lat,
                "longitude": lng,
                "description": description,
                "landmark_reference": description,
                "location": geo_loc,
                "year": year,
                "month": month,
                "status": "resolved",
                "source": "ml_csv_import",
                "created_at": created_dt,
                "updated_at": now,
                "ml_features": {
                    "season": get_col(row, "season") or ("Wet" if 6 <= month <= 11 else "Dry"),
                    "day_of_week": int(float(get_col(row, "dayofweek") or created_dt.weekday())),
                    "is_weekend": int(float(get_col(row, "isweekend") or int(created_dt.weekday() >= 5))),
                    "hour": int(float(get_col(row, "hour") or created_dt.hour)),
                    "shift": get_col(row, "shift") or "Morning",
                    "is_rush_hour": int(float(get_col(row, "isrushhour") or 0)),
                    "has_national_highway": int(float(get_col(row, "hasnationalhighway") or 0)),
                    "pop_density_tier": get_col(row, "popdensity_tier") or "Medium",
                    "land_use_type": get_col(row, "landuse_type") or "Residential",
                    "flood_prone_zone": int(float(get_col(row, "floodprone_zone") or 0)),
                    "target_incident": get_col(row, "target_incident") or inc_type,
                    "cell_incident_count": int(float(get_col(row, "cell_incident_count") or 1)),
                    "risk_level": risk_level,
                    "is_synthetic": int(float(get_col(row, "issynthetic") or 0)),
                },
            }

            inc_operations.append(
                UpdateOne({"reference_no": ref_no}, {"$set": doc}, upsert=True)
            )
            parsed_records.append({
                "reference_no": ref_no,
                "ticket_number": ticket_no,
                "incident_type": _normalize_incident_type(inc_type),
                "barangay": brgy,
                "latitude": lat,
                "longitude": lng,
                "location": geo_loc,
                "priority": resolved_prio,
                "created_dt": created_dt,
            })
        except (ValueError, KeyError):
            skipped += 1

    if not inc_operations:
        raise HTTPException(status_code=400, detail="No valid incident rows found in CSV.")

    result = await db["incidents"].bulk_write(inc_operations, ordered=False)

    ref_to_inc_id = {}
    async for inc_doc in db["incidents"].find(
        {"reference_no": {"$in": [r["reference_no"] for r in parsed_records]}},
        {"_id": 1, "reference_no": 1},
    ):
        ref_to_inc_id[inc_doc["reference_no"]] = str(inc_doc["_id"])

    ticket_operations = []
    for rec in parsed_records:
        inc_id = ref_to_inc_id.get(rec["reference_no"])
        ticket_doc = {
            "ticket_number": rec["ticket_number"],
            "incident_id": inc_id,
            "reference_no": rec["reference_no"],
            "user_id": "historical_lems_system",
            "email": "lems.archive@binan.gov.ph",
            "contact_number": "N/A",
            "incident_type": rec["incident_type"],
            "barangay": rec["barangay"],
            "latitude": rec["latitude"],
            "longitude": rec["longitude"],
            "location": rec["location"],
            "voicemail_file_id": None,
            "status": "resolved",
            "priority": rec["priority"],
            "created_at": rec["created_dt"],
            "updated_at": now,
        }
        ticket_operations.append(
            UpdateOne({"ticket_number": rec["ticket_number"]}, {"$set": ticket_doc}, upsert=True)
        )

    if ticket_operations:
        await db["tickets"].bulk_write(ticket_operations, ordered=False)

    return {
        "message": "CSV imported and bound across tickets and incidents collections.",
        "inserted": result.upserted_count,
        "updated": result.modified_count,
        "total_processed": len(inc_operations),
        "skipped": skipped,
    }


# --- 9. GET RESOLVED INCIDENTS FOR TABLE & ANALYTICS ---
@router.get("/resolved")
async def get_resolved_incidents():
    cursor = db["incidents"].find({
        "$or": [
            {"status": {"$regex": "^resolved$", "$options": "i"}},
            {"status": {"$exists": False}},
        ]
    }).sort("accident_date", -1)

    items = []
    idx = 0
    async for doc in cursor:
        idx += 1
        coords = (doc.get("location") or {}).get("coordinates") or []
        lat = coords[1] if len(coords) > 1 else doc.get("latitude", 14.3396)
        lng = coords[0] if len(coords) > 0 else doc.get("longitude", 121.0803)

        created_at = doc.get("created_at")
        if isinstance(created_at, datetime):
            date_str = doc.get("accident_date") or created_at.strftime("%Y-%m-%d %H:%M")
            year = doc.get("year") or created_at.year
            month = doc.get("month") or created_at.month
        else:
            date_str = doc.get("accident_date") or str(created_at or "")
            year = doc.get("year") or ""
            month = doc.get("month") or ""

        ml_features = doc.get("ml_features") or {}
        brgy = doc.get("barangay") or ""
        inc_type = doc.get("incident_type") or "MEDICAL ASSISTANCE"
        desc = doc.get("description") or doc.get("landmark_reference") or brgy

        items.append({
            "id": str(doc["_id"]),
            "source_record_id": doc.get("reference_no") or doc.get("source_record_id") or f"LEMS-{year or '2025'}-{idx:04d}",
            "ticket_number": doc.get("ticket_number") or "",
            "accident_date": date_str,
            "year": year,
            "month": month,
            "incident_type": inc_type,
            "barangay": brgy,
            "latitude": float(lat) if lat not in (None, "") else 0.0,
            "longitude": float(lng) if lng not in (None, "") else 0.0,
            "description": desc,
            "landmark_reference": desc,
            "risk_level": ml_features.get("risk_level") or doc.get("Risk_Level") or "Moderate",
            "status": str(doc.get("status") or "resolved").lower(),
        })

    return items