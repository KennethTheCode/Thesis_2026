import base64
import hashlib
import hmac
import html
import json
import os
import re
from datetime import datetime, timedelta, timezone

import bcrypt
from bson import ObjectId
from fastapi import APIRouter, File, Form, HTTPException, Request, Response, UploadFile, status
from motor.motor_asyncio import AsyncIOMotorGridFSBucket
from pydantic import BaseModel, field_validator
from pymongo.errors import DuplicateKeyError

from database import db
from schemas.user import UserOut

router = APIRouter()

MAX_FAILED_ATTEMPTS = 5
LOCKOUT_DURATION_MINUTES = 15

# 90-day persistent HttpOnly cookie settings
COOKIE_NAME = "resq_session"
NINETY_DAYS_SECONDS = 90 * 24 * 60 * 60       # 7,776,000 seconds for citizens
ADMIN_SESSION_SECONDS = 12 * 60 * 60         # 12 hours for admin/responder/facility accounts
SESSION_SECRET = os.getenv("SESSION_SECRET", "resq-binan-2026-change-this-secret-key").encode("utf-8")
IS_PROD = os.getenv("ENV", "dev").lower() == "prod"


# ---------------------------------------------------------------------------
# Signed Stateless Session Token Helpers (HMAC-SHA256, zero extra packages)
# ---------------------------------------------------------------------------
def _create_session_token(user_id: str, role: str, max_age_seconds: int) -> str:
    payload = {
        "sub": user_id,
        "role": role,
        "exp": int((datetime.now(timezone.utc) + timedelta(seconds=max_age_seconds)).timestamp()),
    }
    raw = json.dumps(payload, separators=(",", ":")).encode("utf-8")
    b64_payload = base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")
    sig = hmac.new(SESSION_SECRET, b64_payload.encode("ascii"), hashlib.sha256).hexdigest()
    return f"{b64_payload}.{sig}"


def _verify_session_token(token: str) -> dict | None:
    try:
        b64_payload, sig = token.split(".", 1)
        expected_sig = hmac.new(SESSION_SECRET, b64_payload.encode("ascii"), hashlib.sha256).hexdigest()
        if not hmac.compare_digest(sig, expected_sig):
            return None

        padded = b64_payload + "=" * (-len(b64_payload) % 4)
        payload = json.loads(base64.urlsafe_b64decode(padded).decode("utf-8"))
        if payload.get("exp", 0) < int(datetime.now(timezone.utc).timestamp()):
            return None
        return payload
    except Exception:
        return None


def _set_session_cookie(response: Response, user_id: str, role: str) -> None:
    is_privileged = (role or "").lower() in {"admin", "responder", "barangay_official", "facility"}
    max_age = ADMIN_SESSION_SECONDS if is_privileged else NINETY_DAYS_SECONDS
    token = _create_session_token(user_id=user_id, role=role, max_age_seconds=max_age)

    response.set_cookie(
        key=COOKIE_NAME,
        value=token,
        max_age=max_age,
        expires=max_age,
        httponly=True,
        samesite="lax",
        secure=IS_PROD,
        path="/",
    )


def _clear_session_cookie(response: Response) -> None:
    response.delete_cookie(
        key=COOKIE_NAME,
        path="/",
        httponly=True,
        samesite="lax",
        secure=IS_PROD,
    )


def _format_user_profile(user: dict) -> dict:
    return {
        "id": str(user["_id"]),
        "username": user["username"],
        "email": user.get("email", ""),
        "contact_number": user.get("contact_number", ""),
        "address": user.get("address", ""),
        "role": user.get("role", "citizen"),
    }


def _format_facility_profile(facility: dict) -> dict:
    facility_id = str(facility["_id"])
    return {
        "id": facility_id,
        "_id": facility_id,
        "username": facility.get("username") or facility["barangay"],
        "name": facility["name"],
        "display_name": facility["name"],
        "facility_id": facility_id,
        "facility_type": facility.get("facility_type", ""),
        "barangay": facility.get("barangay", ""),
        "address": facility.get("address", ""),
        "contact_number": facility.get("contact_number", ""),
        "role": "facility",
    }


# Schema for login payload with input sanitization
class LoginSchema(BaseModel):
    username: str
    password: str

    @field_validator("username")
    @classmethod
    def sanitize_username(cls, v: str) -> str:
        return html.escape(v.strip())

    @field_validator("password")
    @classmethod
    def sanitize_password(cls, v: str) -> str:
        return v.strip()


# 1. Read all users: GET /users/
@router.get("/", response_model=list[UserOut])
async def get_users():
    users = []
    async for user in db.users.find({}, {"password_hash": 0}).sort("created_at", -1):
        user["id"] = str(user.pop("_id"))
        users.append(UserOut(**user))
    return users


# 2. Restore active HttpOnly cookie session: GET /users/me
@router.get("/me")
async def get_current_user_session(request: Request, response: Response):
    token = request.cookies.get(COOKIE_NAME)
    if not token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="No active session cookie.",
        )

    payload = _verify_session_token(token)
    if not payload or not ObjectId.is_valid(payload.get("sub", "")):
        _clear_session_cookie(response)
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Session expired or invalid.",
        )

    role = (payload.get("role") or "citizen").lower()

    # Restore facility session if role == "facility"
    if role == "facility":
        facility = await db.facilities.find_one({
            "_id": ObjectId(payload["sub"]),
            "status": "active",
        })
        if not facility:
            _clear_session_cookie(response)
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Facility not found or archived.",
            )
        _set_session_cookie(response, str(facility["_id"]), "facility")
        return _format_facility_profile(facility)

    # Restore citizen / admin session
    user = await db.users.find_one({"_id": ObjectId(payload["sub"])})
    if not user or user.get("status") != "active":
        _clear_session_cookie(response)
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Account not found or suspended.",
        )

    _set_session_cookie(response, str(user["_id"]), user.get("role", "citizen"))
    return _format_user_profile(user)


# 3. Create a new user: POST /users/ (also signs citizen in immediately with 90-day cookie)
@router.post("/", response_model=UserOut, status_code=201)
async def create_user(
    response: Response,
    username: str = Form(...),
    email: str = Form(...),
    password: str = Form(...),
    birthday: str = Form(...),
    gender: str = Form(...),
    valid_id_type: str = Form(...),
    address: str = Form(...),
    contact_number: str = Form(...),
    terms_accepted: bool = Form(...),
    valid_id_picture: UploadFile = File(...),
):
    allowed_types = {"image/jpeg", "image/png", "image/jpg", "image/webp"}
    if valid_id_picture.content_type not in allowed_types:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid image format. Only JPEG, PNG, and WebP are allowed.",
        )

    file_bytes = await valid_id_picture.read()
    if len(file_bytes) > 5 * 1024 * 1024:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Image size exceeds the 5MB limit.",
        )

    fs = AsyncIOMotorGridFSBucket(db)
    grid_in = fs.open_upload_stream(
        filename=valid_id_picture.filename,
        metadata={
            "content_type": valid_id_picture.content_type,
            "uploaded_by": username.lower(),
        },
    )
    await grid_in.write(file_bytes)
    await grid_in.close()

    password_hash = bcrypt.hashpw(password.encode("utf-8"), bcrypt.gensalt()).decode("utf-8")

    doc = {
        "username": username.lower(),
        "email": email.strip().lower(),
        "password_hash": password_hash,
        "birthday": birthday,
        "gender": gender,
        "valid_id_type": valid_id_type,
        "valid_id_file_id": str(grid_in._id),
        "address": address,
        "contact_number": contact_number,
        "terms_accepted": terms_accepted,
        "role": "citizen",
        "status": "active",
        "failed_attempts": 0,
        "lockout_until": None,
        "created_at": datetime.now(timezone.utc),
    }

    try:
        result = await db.users.insert_one(doc)
    except DuplicateKeyError:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Username or contact number already exists.",
        )

    user_id_str = str(result.inserted_id)
    doc["id"] = user_id_str
    doc.pop("password_hash", None)

    _set_session_cookie(response, user_id_str, "citizen")
    return doc


# 4. Authenticate user or facility: POST /users/login/
@router.post("/login/")
async def login_user(data: LoginSchema, response: Response):
    raw_username = html.unescape(data.username).strip()
    username_clean = raw_username.lower()

    user = await db.users.find_one({"username": username_clean})

    # Fallback: check active registered facilities by unique username or barangay + passkey
    if not user:
        facility = await db.facilities.find_one({
            "status": "active",
            "$or": [
                {"username": username_clean},
                {"barangay": {"$regex": f"^{re.escape(raw_username)}$", "$options": "i"}},
            ],
        })

        if facility:
            stored_passkey_hash = facility.get("passkey_hash")
            is_passkey_valid = (
                bcrypt.checkpw(data.password.encode("utf-8"), stored_passkey_hash.encode("utf-8"))
                if stored_passkey_hash
                else data.password == "Facility123"
            )

            if is_passkey_valid:
                profile = _format_facility_profile(facility)
                _set_session_cookie(response, profile["id"], "facility")
                return {
                    "message": "Facility login successful",
                    "user": profile,
                }

        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid username or password.",
        )

    now_utc = datetime.now(timezone.utc)
    failed_attempts = user.get("failed_attempts", 0)
    lockout_until = user.get("lockout_until")

    if lockout_until:
        if lockout_until.tzinfo is None:
            lockout_until = lockout_until.replace(tzinfo=timezone.utc)

        if now_utc < lockout_until:
            remaining_seconds = int((lockout_until - now_utc).total_seconds())
            remaining_minutes = max(1, remaining_seconds // 60)
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail=f"Account locked due to 5 failed attempts. Please try again in {remaining_minutes} minute(s).",
            )
        else:
            await db.users.update_one(
                {"_id": user["_id"]},
                {"$set": {"failed_attempts": 0, "lockout_until": None}},
            )
            failed_attempts = 0

    if user.get("status") != "active":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Account is inactive or pending approval.",
        )

    stored_hash = user.get("password_hash")
    is_password_valid = stored_hash and bcrypt.checkpw(
        data.password.encode("utf-8"),
        stored_hash.encode("utf-8"),
    )

    if not is_password_valid:
        new_failed_attempts = failed_attempts + 1
        update_payload = {"failed_attempts": new_failed_attempts}

        if new_failed_attempts >= MAX_FAILED_ATTEMPTS:
            update_payload["lockout_until"] = now_utc + timedelta(minutes=LOCKOUT_DURATION_MINUTES)
            await db.users.update_one({"_id": user["_id"]}, {"$set": update_payload})
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail=f"Account locked due to 5 consecutive failed attempts. Try again in {LOCKOUT_DURATION_MINUTES} minutes.",
            )

        await db.users.update_one({"_id": user["_id"]}, {"$set": update_payload})
        remaining_tries = MAX_FAILED_ATTEMPTS - new_failed_attempts
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail=f"Invalid username or password. {remaining_tries} attempt(s) remaining before account lockout.",
        )

    await db.users.update_one(
        {"_id": user["_id"]},
        {"$set": {"failed_attempts": 0, "lockout_until": None, "last_login": now_utc}},
    )

    profile = _format_user_profile(user)
    _set_session_cookie(response, profile["id"], profile["role"])

    return {
        "message": "Login successful",
        "user": profile,
    }


# 5. Logout user & clear HttpOnly cookie: POST /users/logout/
@router.post("/logout")
@router.post("/logout/")
async def logout_user(response: Response):
    _clear_session_cookie(response)
    return {"message": "Logged out successfully"}