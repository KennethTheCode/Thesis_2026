import json
import secrets
from datetime import datetime, timezone
from typing import Literal, Optional

from bson import ObjectId
from fastapi import APIRouter, File, HTTPException, Query, UploadFile, WebSocket, WebSocketDisconnect
from fastapi.responses import StreamingResponse
from motor.motor_asyncio import AsyncIOMotorGridFSBucket
from pydantic import BaseModel, ConfigDict, Field

from database import db

router = APIRouter()
incidents_col = db["incidents"]
tickets_col = db["tickets"]
facilities_col = db["facilities"]
facility_incidents_col = db["facility_incidents"]
voicemail_bucket = AsyncIOMotorGridFSBucket(db, bucket_name="sos_voicemails")

ALLOWED_STATUSES = {"pending", "verified", "dispatched", "resolved", "rejected"}
TERMINAL_STATUSES = {"resolved", "rejected"}

PRIORITY_OPTIONS = [
    {"value": "low", "label": "Low"},
    {"value": "medium", "label": "Medium"},
    {"value": "high", "label": "High"},
    {"value": "critical", "label": "Critical"},
]

INCIDENT_TYPE_OPTIONS = [
    {"value": "MEDICAL ASSISTANCE", "label": "Medical Assistance"},
    {"value": "VEHICULAR", "label": "Vehicular"},
    {"value": "WEATHER", "label": "Weather"},
    {"value": "FIRE", "label": "Fire"},
    {"value": "FLOOD", "label": "Flood"},
    {"value": "AMBULANCE TRANSPORT", "label": "Ambulance Transport"},
    {"value": "SHOOTING", "label": "Shooting"},
    {"value": "EARTHQUAKE", "label": "Earthquake"},
    {"value": "DROWNING", "label": "Drowning"},
]


# ---------------------------------------------------------------- WebSocket Manager
class ConnectionManager:
    def __init__(self) -> None:
        self.active_connections: list[WebSocket] = []

    async def connect(self, websocket: WebSocket) -> None:
        await websocket.accept()
        self.active_connections.append(websocket)

    def disconnect(self, websocket: WebSocket) -> None:
        if websocket in self.active_connections:
            self.active_connections.remove(websocket)

    async def broadcast(self, message: dict) -> None:
        dead: list[WebSocket] = []
        payload = json.dumps(message, default=str)
        for conn in list(self.active_connections):
            try:
                await conn.send_text(payload)
            except Exception:
                dead.append(conn)
        for conn in dead:
            self.disconnect(conn)


manager = ConnectionManager()


# ---------------------------------------------------------------- Startup Indexes
async def ensure_incident_indexes() -> None:
    """Called once at startup (main.py lifespan) to enforce incident, ticket & facility_incidents indexes."""
    dup_pipeline = [
        {"$match": {"ticket_number": {"$type": "string"}}},
        {"$group": {"_id": "$ticket_number", "ids": {"$push": "$_id"}, "count": {"$sum": 1}}},
        {"$match": {"count": {"$gt": 1}}},
    ]
    async for group in incidents_col.aggregate(dup_pipeline):
        ids_sorted = sorted(group["ids"])
        for old_id in ids_sorted[:-1]:
            await incidents_col.update_one({"_id": old_id}, {"$unset": {"ticket_number": ""}})

    await incidents_col.create_index(
        [("reference_no", 1)],
        unique=True,
        partialFilterExpression={"reference_no": {"$type": "string"}},
        name="uniq_incident_reference_no",
    )
    await incidents_col.create_index(
        [("ticket_number", 1)],
        unique=True,
        partialFilterExpression={"ticket_number": {"$type": "string"}},
        name="uniq_incident_ticket_number",
    )
    await tickets_col.create_index(
        [("ticket_number", 1)],
        unique=True,
        partialFilterExpression={"ticket_number": {"$type": "string"}},
        name="uniq_ticket_number",
    )
    await incidents_col.create_index([("location", "2dsphere")])

    await facility_incidents_col.create_index(
        [("facility_id", 1), ("reference_no", 1)],
        unique=True,
        name="uniq_facility_incident_dispatch",
    )
    await facility_incidents_col.create_index([("facility_username", 1), ("status", 1)])


# ---------------------------------------------------------------- Schemas
class SOSCreateIn(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)

    user_id: Optional[str] = None
    email: Optional[str] = None
    contact_number: Optional[str] = None
    incident_type: str = Field(default="MEDICAL ASSISTANCE", min_length=2, max_length=60)
    priority: Literal["low", "medium", "high", "critical"] = "critical"
    severity: Optional[str] = "severe"
    description: Optional[str] = ""
    barangay: str = Field(default="Biñan (Poblacion)", min_length=2, max_length=80)
    latitude: float = Field(..., ge=-90, le=90)
    longitude: float = Field(..., ge=-180, le=180)


class TicketClassifyIn(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)

    priority: Optional[Literal["low", "medium", "high", "critical"]] = None
    incident_type: Optional[str] = Field(default=None, min_length=2, max_length=60)


class IncidentStatusUpdateIn(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)

    status: str
    assigned_facility: Optional[dict] = None


class FacilityIncidentCreateIn(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)

    incident_id: Optional[str] = None
    reference_no: str
    ticket_number: Optional[str] = None
    facility_id: str
    facility_username: Optional[str] = ""
    facility_name: str
    status: str = "dispatched"


class FacilityReturnTicketIn(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)

    facility_id: Optional[str] = None
    facility_username: Optional[str] = ""
    facility_name: Optional[str] = ""
    reason: Optional[str] = "Returned by facility for reassignment"


# ---------------------------------------------------------------- Helpers
def _generate_codes() -> tuple[str, str]:
    stamp = datetime.now(timezone.utc).strftime("%Y%m%d")
    token = secrets.token_hex(3).upper()
    return f"INC-{stamp}-{token}", f"TKT-{stamp}-{token}"


def _serialize_incident(doc: dict) -> dict:
    coords = (doc.get("location") or {}).get("coordinates") or [
        doc.get("longitude", 121.082),
        doc.get("latitude", 14.3323),
    ]
    created_at = doc.get("created_at")
    return {
        "id": str(doc["_id"]),
        "reference_no": doc.get("reference_no") or str(doc["_id"]),
        "ticket_number": doc.get("ticket_number"),
        "user_id": doc.get("user_id"),
        "email": doc.get("email") or "N/A",
        "contact_number": doc.get("contact_number") or "N/A",
        "barangay": doc.get("barangay") or "Biñan (Poblacion)",
        "incident_type": (doc.get("incident_type") or "MEDICAL ASSISTANCE").upper(),
        "priority": doc.get("priority") or "critical",
        "severity": doc.get("severity") or "severe",
        "description": doc.get("description") or "",
        "longitude": float(coords[0]) if coords[0] is not None else 121.082,
        "latitude": float(coords[1]) if coords[1] is not None else 14.3323,
        "status": (doc.get("status") or "pending").lower(),
        "assigned_facility": doc.get("assigned_facility"),
        "returned_by": doc.get("returned_by"),
        "return_reason": doc.get("return_reason"),
        "voicemail_file_id": doc.get("voicemail_file_id"),
        "created_at": created_at.isoformat() if isinstance(created_at, datetime) else created_at,
    }


def _serialize_facility_incident(doc: dict) -> dict:
    created_at = doc.get("created_at")
    assigned_at = doc.get("assigned_at")
    return {
        "id": str(doc["_id"]),
        "incident_id": doc.get("incident_id"),
        "reference_no": doc.get("reference_no"),
        "ticket_number": doc.get("ticket_number"),
        "facility_id": doc.get("facility_id"),
        "facility_username": doc.get("facility_username") or "",
        "facility_name": doc.get("facility_name") or "",
        "user_id": doc.get("user_id"),
        "email": doc.get("email") or "N/A",
        "contact_number": doc.get("contact_number") or "N/A",
        "barangay": doc.get("barangay") or "Biñan (Poblacion)",
        "incident_type": (doc.get("incident_type") or "MEDICAL ASSISTANCE").upper(),
        "priority": doc.get("priority") or "critical",
        "severity": doc.get("severity") or "severe",
        "description": doc.get("description") or "",
        "longitude": float(doc.get("longitude") or 121.082),
        "latitude": float(doc.get("latitude") or 14.3323),
        "status": (doc.get("status") or "dispatched").lower(),
        "assigned_facility": doc.get("assigned_facility") or {
            "id": doc.get("facility_id"),
            "username": doc.get("facility_username"),
            "name": doc.get("facility_name"),
        },
        "voicemail_file_id": doc.get("voicemail_file_id"),
        "created_at": created_at.isoformat() if isinstance(created_at, datetime) else created_at,
        "assigned_at": assigned_at.isoformat() if isinstance(assigned_at, datetime) else assigned_at,
    }


async def _sync_facility_incident_record(
    incident_doc: dict,
    facility_obj: dict,
    status: str,
    now: datetime,
) -> Optional[dict]:
    """Upserts an assigned incident into the 'facility_incidents' collection linked to the facility account."""
    fac_id = str(facility_obj.get("id") or facility_obj.get("_id") or "").strip()
    if not fac_id:
        return None

    db_fac = None
    if ObjectId.is_valid(fac_id):
        db_fac = await facilities_col.find_one({"_id": ObjectId(fac_id)})

    fac_username = (
        facility_obj.get("username")
        or (db_fac.get("username") if db_fac else "")
        or ""
    ).strip().lower()
    fac_name = (
        facility_obj.get("name")
        or (db_fac.get("name") if db_fac else "")
        or ""
    ).strip()

    coords = (incident_doc.get("location") or {}).get("coordinates") or [
        incident_doc.get("longitude", 121.082),
        incident_doc.get("latitude", 14.3323),
    ]
    ref_no = incident_doc.get("reference_no") or str(incident_doc["_id"])

    linked_facility_payload = {
        "id": fac_id,
        "_id": fac_id,
        "username": fac_username,
        "name": fac_name,
        "facility_type": facility_obj.get("facility_type") or (db_fac.get("facility_type") if db_fac else ""),
        "barangay": facility_obj.get("barangay") or (db_fac.get("barangay") if db_fac else ""),
        "contact_number": facility_obj.get("contact_number") or (db_fac.get("contact_number") if db_fac else ""),
    }

    doc_fields = {
        "incident_id": str(incident_doc["_id"]),
        "reference_no": ref_no,
        "ticket_number": incident_doc.get("ticket_number"),
        "facility_id": fac_id,
        "facility_username": fac_username,
        "facility_name": fac_name,
        "assigned_facility": linked_facility_payload,
        "user_id": incident_doc.get("user_id"),
        "email": incident_doc.get("email") or "N/A",
        "contact_number": incident_doc.get("contact_number") or "N/A",
        "barangay": incident_doc.get("barangay") or "Biñan (Poblacion)",
        "incident_type": (incident_doc.get("incident_type") or "MEDICAL ASSISTANCE").upper(),
        "priority": incident_doc.get("priority") or "critical",
        "severity": incident_doc.get("severity") or "severe",
        "description": incident_doc.get("description") or "",
        "longitude": float(coords[0]) if coords[0] is not None else 121.082,
        "latitude": float(coords[1]) if coords[1] is not None else 14.3323,
        "voicemail_file_id": incident_doc.get("voicemail_file_id"),
        "status": status,
        "created_at": incident_doc.get("created_at") or now,
        "updated_at": now,
    }

    await facility_incidents_col.update_one(
        {"facility_id": fac_id, "reference_no": ref_no},
        {
            "$set": doc_fields,
            "$setOnInsert": {"assigned_at": now},
        },
        upsert=True,
    )
    saved = await facility_incidents_col.find_one({"facility_id": fac_id, "reference_no": ref_no})
    return _serialize_facility_incident(saved) if saved else None


async def _find_incident_by_identifier(identifier: str) -> Optional[dict]:
    clean = (identifier or "").strip()
    if not clean:
        return None
    query_or: list[dict] = [
        {"reference_no": clean},
        {"ticket_number": clean},
    ]
    if ObjectId.is_valid(clean):
        query_or.append({"_id": ObjectId(clean)})
    return await incidents_col.find_one({"$or": query_or})


# ---------------------------------------------------------------- Endpoints
@router.websocket("/ws")
async def incidents_websocket(websocket: WebSocket):
    await manager.connect(websocket)
    try:
        while True:
            await websocket.receive_text()
    except WebSocketDisconnect:
        manager.disconnect(websocket)
    except Exception:
        manager.disconnect(websocket)


@router.get("/dropdown-options")
async def get_dropdown_options():
    return {
        "priorities": PRIORITY_OPTIONS,
        "incident_types": INCIDENT_TYPE_OPTIONS,
    }


@router.get("/facility-incidents")
async def list_facility_incidents(
    facility_id: Optional[str] = Query(default=None),
    facility_username: Optional[str] = Query(default=None),
    facility_name: Optional[str] = Query(default=None),
    status: Optional[str] = Query(default=None),
    limit: int = Query(default=200, ge=1, le=1000),
):
    """Fetch incidents stored in 'facility_incidents' linked to a specific facility account."""
    query: dict = {}

    or_filters: list[dict] = []
    if facility_id and facility_id.strip():
        or_filters.append({"facility_id": facility_id.strip()})
    if facility_username and facility_username.strip():
        or_filters.append({"facility_username": facility_username.strip().lower()})
    if facility_name and facility_name.strip():
        or_filters.append({"facility_name": facility_name.strip()})

    if or_filters:
        query["$or"] = or_filters

    if status and status.strip():
        statuses = [s.strip().lower() for s in status.split(",") if s.strip()]
        query["status"] = {"$in": statuses} if len(statuses) > 1 else statuses[0]

    docs = await facility_incidents_col.find(query).sort("assigned_at", -1).to_list(length=limit)
    return [_serialize_facility_incident(d) for d in docs]


@router.post("/facility-incidents", status_code=201)
async def create_facility_incident(payload: FacilityIncidentCreateIn):
    """Direct endpoint to post/link an incident into 'facility_incidents'."""
    existing = await _find_incident_by_identifier(payload.incident_id or payload.reference_no)
    if not existing:
        raise HTTPException(status_code=404, detail="Parent incident not found.")

    now = datetime.now(timezone.utc)
    facility_obj = {
        "id": payload.facility_id,
        "username": payload.facility_username or "",
        "name": payload.facility_name,
    }
    status_clean = (payload.status or "dispatched").strip().lower()

    await incidents_col.update_one(
        {"_id": existing["_id"]},
        {
            "$set": {
                "status": status_clean,
                "assigned_facility": facility_obj,
                "returned_by": None,
                "return_reason": None,
                "updated_at": now,
            }
        },
    )
    await tickets_col.update_one(
        {"$or": [{"incident_id": str(existing["_id"])}, {"incident_id": existing["_id"]}]},
        {"$set": {"status": status_clean, "updated_at": now}},
    )

    synced = await _sync_facility_incident_record(existing, facility_obj, status_clean, now)
    await manager.broadcast({
        "event": "FACILITY_INCIDENT_UPDATED",
        "data": synced,
    })
    return synced


@router.post("/{identifier}/return")
async def return_ticket_to_admin(identifier: str, payload: FacilityReturnTicketIn):
    """
    Allows an assigned facility to return a ticket back to Command Center (Admin)
    so the Admin can assign another facility.
    """
    existing = await _find_incident_by_identifier(identifier)
    if not existing:
        raise HTTPException(status_code=404, detail="Incident not found.")

    now = datetime.now(timezone.utc)
    ref_no = existing.get("reference_no") or str(existing["_id"])
    old_facility = existing.get("assigned_facility") or {}
    old_status = (existing.get("status") or "verified").lower()

    fac_id = str(payload.facility_id or old_facility.get("id") or old_facility.get("_id") or "").strip()
    fac_name = (payload.facility_name or old_facility.get("name") or "Assigned Facility").strip()
    fac_username = (payload.facility_username or old_facility.get("username") or "").strip().lower()
    reason_clean = (payload.reason or "Returned by facility for reassignment").strip()

    # Release workload & responder count on the returning facility
    if fac_id and ObjectId.is_valid(fac_id) and old_status not in TERMINAL_STATUSES:
        await facilities_col.update_one(
            {"_id": ObjectId(fac_id), "active_requests": {"$gt": 0}},
            {"$inc": {"active_requests": -1, "available_personnel": 1}},
        )

    # Remove the link from facility_incidents
    delete_filters: list[dict] = [{"reference_no": ref_no}]
    if fac_id:
        await facility_incidents_col.delete_many({"reference_no": ref_no, "facility_id": fac_id})
    else:
        await facility_incidents_col.delete_many({"$or": delete_filters})

    returned_meta = {
        "id": fac_id,
        "username": fac_username,
        "name": fac_name,
        "reason": reason_clean,
        "returned_at": now.isoformat(),
    }

    # Reset incident & ticket back to 'pending' with assigned_facility=None for Admin reassignment
    await incidents_col.update_one(
        {"_id": existing["_id"]},
        {
            "$set": {
                "status": "pending",
                "assigned_facility": None,
                "returned_by": returned_meta,
                "return_reason": reason_clean,
                "updated_at": now,
            }
        },
    )
    await tickets_col.update_one(
        {"$or": [{"incident_id": str(existing["_id"])}, {"incident_id": existing["_id"]}]},
        {
            "$set": {
                "status": "pending",
                "returned_by": returned_meta,
                "return_reason": reason_clean,
                "updated_at": now,
            }
        },
    )

    fresh = await incidents_col.find_one({"_id": existing["_id"]})
    serialized = _serialize_incident(fresh)

    await manager.broadcast({
        "event": "INCIDENT_RETURNED",
        "data": {
            "reference_no": ref_no,
            "status": "pending",
            "assigned_facility": None,
            "returned_by": returned_meta,
            "return_reason": reason_clean,
            "incident": serialized,
        },
    })
    await manager.broadcast({
        "event": "INCIDENT_STATUS_UPDATED",
        "data": {
            "reference_no": ref_no,
            "status": "pending",
            "assigned_facility": None,
            "returned_by": returned_meta,
            "return_reason": reason_clean,
        },
    })
    await manager.broadcast({
        "event": "FACILITY_INCIDENT_UPDATED",
        "data": {
            "reference_no": ref_no,
            "facility_id": fac_id,
            "status": "returned",
        },
    })

    return serialized


@router.get("/stats")
@router.get("/analytics")
async def get_incident_analytics():
    """Aggregated counts by status, incident_type, and barangay for ManageAnalytics."""
    query = {"reference_no": {"$exists": True}}
    total = await incidents_col.count_documents(query)

    status_pipeline = [
        {"$match": query},
        {"$group": {"_id": {"$toLower": "$status"}, "count": {"$sum": 1}}},
    ]
    type_pipeline = [
        {"$match": query},
        {"$group": {"_id": {"$toUpper": "$incident_type"}, "count": {"$sum": 1}}},
        {"$sort": {"count": -1}},
    ]
    barangay_pipeline = [
        {"$match": query},
        {"$group": {"_id": "$barangay", "count": {"$sum": 1}}},
        {"$sort": {"count": -1}},
    ]

    by_status = {
        row["_id"] or "pending": row["count"]
        async for row in incidents_col.aggregate(status_pipeline)
    }
    by_type = [
        {"incident_type": row["_id"] or "OTHER", "count": row["count"]}
        async for row in incidents_col.aggregate(type_pipeline)
    ]
    by_barangay = [
        {"barangay": row["_id"] or "Unknown", "count": row["count"]}
        async for row in incidents_col.aggregate(barangay_pipeline)
    ]

    return {
        "total": total,
        "by_status": by_status,
        "by_type": by_type,
        "by_barangay": by_barangay,
    }


@router.get("/heatmap")
@router.get("/historical")
async def get_historical_and_heatmap(limit: int = Query(default=1000, ge=1, le=5000)):
    """Returns coordinates and metadata from historical_accidents + live incidents for heatmaps."""
    points: list[dict] = []

    async for doc in db["historical_accidents"].find({}).limit(limit):
        coords = (doc.get("location") or {}).get("coordinates") or [
            doc.get("longitude"),
            doc.get("latitude"),
        ]
        if coords[0] is not None and coords[1] is not None:
            points.append({
                "id": str(doc["_id"]),
                "longitude": float(coords[0]),
                "latitude": float(coords[1]),
                "barangay": doc.get("barangay") or "Biñan (Poblacion)",
                "incident_type": (doc.get("incident_type") or doc.get("accident_type") or "VEHICULAR").upper(),
                "severity": doc.get("severity") or "moderate",
                "source": "historical",
            })

    async for doc in incidents_col.find({"reference_no": {"$exists": True}}).sort("_id", -1).limit(500):
        ser = _serialize_incident(doc)
        ser["source"] = "live"
        points.append(ser)

    return points


@router.get("/tickets")
async def list_tickets(
    status: Optional[str] = Query(default=None),
    facility_id: Optional[str] = Query(default=None),
    limit: int = Query(default=200, ge=1, le=1000),
):
    """Returns enriched tickets joined with parent incident details and assigned facility."""
    query: dict = {"reference_no": {"$exists": True}}
    if status:
        query["status"] = status.strip().lower()
    if facility_id:
        query["$or"] = [
            {"assigned_facility.id": facility_id},
            {"assigned_facility._id": facility_id},
        ]

    docs = await incidents_col.find(query).sort("_id", -1).to_list(length=limit)
    return [_serialize_incident(d) for d in docs]


@router.get("/")
@router.get("")
async def list_incidents(
    status: Optional[str] = Query(default=None),
    limit: int = Query(default=200, ge=1, le=1000),
):
    query: dict = {"reference_no": {"$exists": True}}
    if status:
        query["status"] = status.strip().lower()

    docs = await incidents_col.find(query).sort("_id", -1).to_list(length=limit)
    return [_serialize_incident(d) for d in docs]


@router.get("/active/{identifier}")
async def check_active_user_incident(identifier: str):
    clean = (identifier or "").strip()
    if not clean:
        return {"has_active": False, "incident": None}

    doc = await incidents_col.find_one(
        {
            "$or": [{"user_id": clean}, {"email": clean}],
            "status": {"$nin": list(TERMINAL_STATUSES)},
        },
        sort=[("_id", -1)],
    )
    if not doc:
        return {"has_active": False, "incident": None}

    serialized = _serialize_incident(doc)
    serialized["createdAt"] = serialized.get("created_at")
    return {"has_active": True, "incident": serialized}


@router.post("/")
@router.post("", status_code=201)
async def create_sos_incident(payload: SOSCreateIn):
    """
    Create a citizen SOS incident and linked ticket in 'pending' status.
    Leaves assigned_facility as None so facilities are only assigned by an Admin.
    """
    now = datetime.now(timezone.utc)
    reference_no, ticket_number = _generate_codes()
    normalized_type = (payload.incident_type or "MEDICAL ASSISTANCE").strip().upper()
    normalized_priority = (payload.priority or "critical").strip().lower()

    incident_doc = {
        "reference_no": reference_no,
        "ticket_number": ticket_number,
        "user_id": payload.user_id,
        "email": payload.email,
        "contact_number": payload.contact_number,
        "barangay": payload.barangay,
        "incident_type": normalized_type,
        "priority": normalized_priority,
        "severity": payload.severity or ("severe" if normalized_priority == "critical" else "moderate"),
        "description": payload.description or "",
        "location": {
            "type": "Point",
            "coordinates": [payload.longitude, payload.latitude],
        },
        "latitude": payload.latitude,
        "longitude": payload.longitude,
        "status": "pending",
        "assigned_facility": None,
        "created_at": now,
        "updated_at": now,
    }

    inc_res = await incidents_col.insert_one(incident_doc)
    incident_doc["_id"] = inc_res.inserted_id

    ticket_doc = {
        "ticket_number": ticket_number,
        "incident_id": str(inc_res.inserted_id),
        "reference_no": reference_no,
        "status": "pending",
        "priority": normalized_priority,
        "created_at": now,
        "updated_at": now,
    }
    await tickets_col.insert_one(ticket_doc)

    serialized = _serialize_incident(incident_doc)
    await manager.broadcast({
        "event": "NEW_INCIDENT",
        "data": serialized,
    })
    return serialized


@router.patch("/{identifier}/classify")
async def classify_ticket_dropdown(identifier: str, payload: TicketClassifyIn):
    existing = await _find_incident_by_identifier(identifier)
    if not existing:
        raise HTTPException(status_code=404, detail="Incident or ticket not found.")

    now = datetime.now(timezone.utc)
    inc_updates: dict = {"updated_at": now}
    tkt_updates: dict = {"updated_at": now}

    if payload.priority:
        inc_updates["priority"] = payload.priority
        tkt_updates["priority"] = payload.priority
    if payload.incident_type:
        inc_updates["incident_type"] = payload.incident_type.strip().upper()

    await incidents_col.update_one({"_id": existing["_id"]}, {"$set": inc_updates})
    await tickets_col.update_one(
        {"$or": [{"incident_id": str(existing["_id"])}, {"incident_id": existing["_id"]}]},
        {"$set": tkt_updates},
    )

    fresh = await incidents_col.find_one({"_id": existing["_id"]})
    if fresh and fresh.get("assigned_facility"):
        await _sync_facility_incident_record(
            fresh,
            fresh["assigned_facility"],
            (fresh.get("status") or "verified").lower(),
            now,
        )

    serialized = _serialize_incident(fresh)
    await manager.broadcast({
        "event": "INCIDENT_STATUS_UPDATED",
        "data": {
            "reference_no": serialized["reference_no"],
            "status": serialized["status"],
            "assigned_facility": serialized.get("assigned_facility"),
        },
    })
    return serialized


@router.patch("/{identifier}/status")
async def update_incident_status(identifier: str, payload: IncidentStatusUpdateIn):
    existing = await _find_incident_by_identifier(identifier)
    if not existing:
        raise HTTPException(status_code=404, detail="Incident not found.")

    new_status = (payload.status or "").strip().lower()
    if new_status not in ALLOWED_STATUSES:
        raise HTTPException(
            status_code=400,
            detail=f"Invalid status '{new_status}'. Allowed: {sorted(ALLOWED_STATUSES)}",
        )

    old_status = (existing.get("status") or "pending").lower()
    old_facility = existing.get("assigned_facility")
    new_facility = payload.assigned_facility if payload.assigned_facility is not None else old_facility
    now = datetime.now(timezone.utc)

    inc_updates: dict = {
        "status": new_status,
        "updated_at": now,
    }
    if payload.assigned_facility is not None:
        inc_updates["assigned_facility"] = payload.assigned_facility
        inc_updates["returned_by"] = None
        inc_updates["return_reason"] = None

    await incidents_col.update_one({"_id": existing["_id"]}, {"$set": inc_updates})
    await tickets_col.update_one(
        {"$or": [{"incident_id": str(existing["_id"])}, {"incident_id": existing["_id"]}]},
        {"$set": {"status": new_status, "updated_at": now}},
    )

    ref_no = existing.get("reference_no") or str(existing["_id"])

    if not old_facility and new_facility and new_status not in TERMINAL_STATUSES:
        fac_id = new_facility.get("id") or new_facility.get("_id")
        if fac_id and ObjectId.is_valid(str(fac_id)):
            await facilities_col.update_one(
                {"_id": ObjectId(str(fac_id))},
                {"$inc": {"active_requests": 1, "available_personnel": -1}},
            )

    elif (
        old_facility
        and new_facility
        and str(old_facility.get("id")) != str(new_facility.get("id"))
        and new_status not in TERMINAL_STATUSES
    ):
        old_id = str(old_facility.get("id") or "")
        new_id = str(new_facility.get("id") or "")
        if old_id and ObjectId.is_valid(old_id):
            await facilities_col.update_one(
                {"_id": ObjectId(old_id), "active_requests": {"$gt": 0}},
                {"$inc": {"active_requests": -1, "available_personnel": 1}},
            )
            await facility_incidents_col.delete_one({"facility_id": old_id, "reference_no": ref_no})
        if new_id and ObjectId.is_valid(new_id):
            await facilities_col.update_one(
                {"_id": ObjectId(new_id)},
                {"$inc": {"active_requests": 1, "available_personnel": -1}},
            )

    elif old_facility and old_status not in TERMINAL_STATUSES and new_status in TERMINAL_STATUSES:
        old_id = str(old_facility.get("id") or "")
        if old_id and ObjectId.is_valid(old_id):
            await facilities_col.update_one(
                {"_id": ObjectId(old_id), "active_requests": {"$gt": 0}},
                {"$inc": {"active_requests": -1, "available_personnel": 1}},
            )

    synced_facility_incident = None
    if new_facility:
        fresh_incident = await incidents_col.find_one({"_id": existing["_id"]}) or existing
        synced_facility_incident = await _sync_facility_incident_record(
            fresh_incident,
            new_facility,
            new_status,
            now,
        )

    await manager.broadcast({
        "event": "INCIDENT_STATUS_UPDATED",
        "data": {
            "reference_no": ref_no,
            "status": new_status,
            "assigned_facility": new_facility,
        },
    })
    if synced_facility_incident:
        await manager.broadcast({
            "event": "FACILITY_INCIDENT_UPDATED",
            "data": synced_facility_incident,
        })

    return {
        "reference_no": ref_no,
        "status": new_status,
        "assigned_facility": new_facility,
        "facility_incident": synced_facility_incident,
    }


@router.post("/{identifier}/voicemail")
async def upload_voicemail(identifier: str, file: UploadFile = File(...)):
    existing = await _find_incident_by_identifier(identifier)
    if not existing:
        raise HTTPException(status_code=404, detail="Incident not found.")

    audio_bytes = await file.read()
    if not audio_bytes:
        raise HTTPException(status_code=400, detail="Empty audio recording.")

    file_id = await voicemail_bucket.upload_from_stream(
        file.filename or "sos_voicemail.webm",
        audio_bytes,
        metadata={
            "content_type": file.content_type or "audio/webm",
            "reference_no": existing.get("reference_no"),
        },
    )

    file_id_str = str(file_id)
    now = datetime.now(timezone.utc)
    await incidents_col.update_one(
        {"_id": existing["_id"]},
        {"$set": {"voicemail_file_id": file_id_str, "updated_at": now}},
    )

    ref_no = existing.get("reference_no") or str(existing["_id"])
    await facility_incidents_col.update_many(
        {"reference_no": ref_no},
        {"$set": {"voicemail_file_id": file_id_str, "updated_at": now}},
    )

    await manager.broadcast({
        "event": "VOICEMAIL_ATTACHED",
        "data": {
            "reference_no": ref_no,
            "voicemail_file_id": file_id_str,
        },
    })

    return {"reference_no": ref_no, "voicemail_file_id": file_id_str}


@router.get("/voicemail/{file_id}")
async def stream_voicemail(file_id: str):
    if not ObjectId.is_valid(file_id):
        raise HTTPException(status_code=400, detail="Invalid voicemail file ID.")

    try:
        grid_out = await voicemail_bucket.open_download_stream(ObjectId(file_id))
    except Exception:
        raise HTTPException(status_code=404, detail="Voicemail recording not found.")

    content_type = (grid_out.metadata or {}).get("content_type", "audio/webm")

    async def file_iterator():
        while True:
            chunk = await grid_out.readchunk()
            if not chunk:
                break
            yield chunk

    return StreamingResponse(file_iterator(), media_type=content_type)


@router.get("/{identifier}")
async def get_single_incident(identifier: str):
    """Fetch a single incident/ticket by reference_no, ticket_number, or ObjectId."""
    doc = await _find_incident_by_identifier(identifier)
    if not doc:
        raise HTTPException(status_code=404, detail="Incident not found.")
    return _serialize_incident(doc)